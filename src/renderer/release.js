'use strict';

/* Tab "Rilis": deploy ke folder rilis berversi + rollback instan (ganti symlink "current"). */
(() => {
  const { h, icon, toast, confirmDialog, fmtSize } = window.UI;
  const api = window.api;
  const errMsg = (e) => (e && e.message ? e.message : String(e));
  const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (_) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* abaikan */ } };
  const PRESETS = {
    laravel: { label: 'Laravel', shared: ['.env', 'storage'], build: ['composer install --no-dev --optimize-autoloader --no-interaction', 'php artisan migrate --force', 'php artisan config:cache && php artisan route:cache && php artisan view:cache'], post: 'php artisan queue:restart' },
    node: { label: 'Node + PM2', shared: ['.env'], build: ['npm ci', 'npm run build --if-present'], post: 'pm2 reload all' },
    static: { label: 'Statis / PHP biasa', shared: [], build: [], post: '' },
  };
  let cur = null;
  api.release.onEvent((ev) => { if (cur) cur.onEvent(ev); });

  const fmtRel = (n) => { const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(n); return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}:${m[6]}` : n; };

  function paint(body, P) {
    const key = 'abux.rel.' + P.host.id;
    const c = Object.assign({ base: '', repo: '', branch: 'main', keep: 5, shared: ['.env', 'storage'], build: [], post: '' }, lsGet(key, {}));
    const R = { info: null, run: null, busy: false };
    const lines = (t) => t.split('\n').map((x) => x.trim()).filter(Boolean);
    const base = h('input', { type: 'text', class: 'mono', placeholder: '/var/www/app', value: c.base, style: { flex: '1', minWidth: '240px' } });
    const repo = h('input', { type: 'text', class: 'mono', placeholder: 'https://github.com/akun/repo.git atau git@github.com:akun/repo.git', value: c.repo, style: { flex: '1', minWidth: '260px' } });
    const branch = h('input', { type: 'text', class: 'mono', value: c.branch, style: { width: '120px', minWidth: '0' } });
    const keep = h('input', { type: 'number', min: '2', max: '20', value: c.keep, style: { width: '70px' } });
    const taStyle = { width: '100%', boxSizing: 'border-box', background: 'var(--bg-2)', color: 'var(--text)', border: '1px solid var(--line)', borderRadius: '6px', padding: '6px 8px' };
    const shared = h('textarea', { class: 'mono', rows: '3', spellcheck: 'false', style: taStyle }); shared.value = c.shared.join('\n');
    const build = h('textarea', { class: 'mono', rows: '4', spellcheck: 'false', style: taStyle }); build.value = c.build.join('\n');
    const post = h('input', { type: 'text', class: 'mono', value: c.post, placeholder: 'mis. php artisan queue:restart', style: { flex: '1', minWidth: '240px' } });
    const cfg = () => ({ base: base.value.trim(), repo: repo.value.trim(), branch: branch.value.trim() || 'main', keep: Number(keep.value) || 5, shared: lines(shared.value), build: lines(build.value), post: post.value.trim() });
    const persist = () => lsSet(key, cfg());
    const preset = (k) => { const p = PRESETS[k]; shared.value = p.shared.join('\n'); build.value = p.build.join('\n'); post.value = p.post; };

    const list = h('div', { class: 'rel-list' });
    const note = h('div', { class: 'db-note' }, 'Isi folder dasar lalu klik "Muat ulang".');
    const runBox = h('div', { class: 'rel-run' });
    const deployBtn = h('button', { class: 'btn primary', onclick: deploy }, icon('rocket'), 'Deploy rilis baru');
    const setupBtn = h('button', { class: 'btn', hidden: true, onclick: setup }, 'Siapkan struktur');

    async function refresh() {
      const cf = cfg(); if (!cf.base) { note.textContent = 'Isi folder dasar dulu (mis. /var/www/app).'; return; }
      persist();
      try {
        const i = await api.release.info({ sessionId: P.sess.id, config: cf }); R.info = i;
        setupBtn.hidden = i.exists;
        if (!i.exists) { note.textContent = 'Struktur rilis belum ada di folder ini. Klik "Siapkan struktur" (membuat releases/ dan shared/, tidak menyentuh berkas lain).'; note.className = 'db-note'; list.replaceChildren(); return; }
        note.className = 'db-note';
        note.textContent = i.releases.length ? `${i.releases.length} rilis · aktif: ${i.current ? fmtRel(i.current) : '(belum ada symlink current)'}` : 'Belum ada rilis. Klik "Deploy rilis baru".';
        list.replaceChildren(...i.releases.map((r) => h('div', { class: 'dock-row' + (r.isCurrent ? ' rel-cur' : '') },
          h('span', { class: 'dot ' + (r.isCurrent ? 'on' : '') }),
          h('div', { class: 'grow' }, h('div', { class: 'title' }, fmtRel(r.name), ' ', r.isCurrent ? h('span', { class: 'badge priv' }, 'AKTIF') : null, r.auto ? null : h('span', { class: 'badge' }, 'dari luar Abux')),
            h('div', { class: 'sub mono' }, [r.rev, r.subject, r.sizeKb ? fmtSize(r.sizeKb * 1024) : ''].filter(Boolean).join(' · ') || r.name)),
          r.isCurrent ? null : h('button', { class: 'btn small primary', onclick: () => rollback(r) }, icon('history'), 'Aktifkan (rollback)'),
          r.isCurrent ? null : h('button', { class: 'btn small danger', onclick: () => remove(r) }, 'Hapus'))));
      } catch (e) { note.textContent = errMsg(e); note.className = 'db-note err'; list.replaceChildren(); }
    }
    async function setup() { try { persist(); await api.release.setup({ sessionId: P.sess.id, config: cfg() }); toast('Struktur dibuat.', 'ok'); refresh(); } catch (e) { toast(errMsg(e), 'err'); } }

    function showRun(title) {
      const steps = h('div', { class: 'rel-steps' }); const out = h('div', { class: 'log-out mono', style: { maxHeight: '260px', minHeight: '120px' } });
      const cancel = h('button', { class: 'btn small danger' }, 'Batalkan'); const banner = h('div');
      runBox.replaceChildren(h('div', { class: 'srv-bar' }, h('b', {}, title), h('span', { class: 'grow' }), cancel), banner, steps, out);
      const stepEls = [];
      R.run = {
        cancel, banner,
        onEvent: (ev) => {
          if (ev.type === 'start') { R.run.id = ev.run.id; cancel.onclick = () => api.release.cancel(R.run.id).catch((e) => toast(errMsg(e), 'err')); }
          if (!R.run.id || (ev.runId || (ev.run && ev.run.id)) !== R.run.id) return;
          if (ev.type === 'step-start') { const el = h('div', { class: 'run-step running' }, h('span', { class: 'sub' }, '…'), ' ', ev.name); stepEls[ev.index] = el; steps.append(el); out.append(h('div', { class: 'log-e', style: { color: 'var(--accent)' } }, '▶ ' + ev.name)); }
          else if (ev.type === 'output') { out.append(h('div', { class: 'log-e' }, ev.data)); out.scrollTop = out.scrollHeight; }
          else if (ev.type === 'step-end') { const el = stepEls[ev.index]; if (el) { el.className = 'run-step ' + ev.status; el.firstChild.textContent = ev.status === 'success' ? '✓' : ev.status === 'canceled' ? '■' : '✕'; if (ev.error) el.append(h('span', { class: 'sub' }, ' — ' + ev.error)); } }
          else if (ev.type === 'end') {
            cancel.hidden = true; R.busy = false; deployBtn.disabled = false;
            const r = ev.run; const ok = r.status === 'success';
            banner.replaceChildren(h('div', { class: ok ? 'db-note' : 'warn' }, ok ? (r.kind === 'rollback' ? `Rollback selesai. Aktif: ${fmtRel(r.release)}.` : `Rilis ${fmtRel(r.release)} aktif.`) : r.status === 'canceled' ? 'Dibatalkan.' : (r.note || 'Gagal.') + (r.autoRolledBack ? '' : '')));
            refresh();
          }
        },
      };
    }

    async function deploy() {
      if (R.busy) return; const cf = cfg();
      if (!cf.base || !cf.repo) return toast('Isi folder dasar dan URL repo.', 'err');
      if (R.info && !R.info.exists) return toast('Klik "Siapkan struktur" dulu.', 'err');
      if (!(await confirmDialog({ title: 'Deploy rilis baru?', message: `Clone ${cf.repo} (${cf.branch}) ke rilis baru, jalankan build, lalu aktifkan.\nBila build gagal, rilis aktif TIDAK berubah.\n${cf.post ? 'Bila perintah setelah pengaktifan gagal, Abux otomatis kembali ke rilis sebelumnya.' : ''}`, confirmLabel: 'Deploy' }))) return;
      persist(); R.busy = true; deployBtn.disabled = true; showRun('Deploy rilis baru'); cur = R.run;
      try { await api.release.deploy({ sessionId: P.sess.id, config: cf }); } catch (e) { R.busy = false; deployBtn.disabled = false; runBox.replaceChildren(h('div', { class: 'db-note err' }, errMsg(e))); }
    }
    async function rollback(r) {
      if (R.busy) return;
      if (!(await confirmDialog({ title: 'Aktifkan rilis ini?', message: `${fmtRel(r.name)}${r.rev ? ' (' + r.rev + ')' : ''}\n\nSymlink "current" dipindah ke rilis ini (hitungan detik, tanpa build ulang).\nPERHATIAN: migrasi database TIDAK ikut dibatalkan. Jika rilis yang diganti punya migrasi, pastikan skemanya masih cocok.`, confirmLabel: 'Aktifkan' }))) return;
      R.busy = true; deployBtn.disabled = true; showRun('Rollback ke ' + fmtRel(r.name)); cur = R.run;
      try { await api.release.rollback({ sessionId: P.sess.id, config: cfg(), name: r.name }); } catch (e) { R.busy = false; deployBtn.disabled = false; runBox.replaceChildren(h('div', { class: 'db-note err' }, errMsg(e))); }
    }
    async function remove(r) {
      if (!(await confirmDialog({ title: 'Hapus rilis?', message: `${fmtRel(r.name)} dihapus permanen dari server.`, confirmLabel: 'Hapus', danger: true }))) return;
      try { await api.release.remove({ sessionId: P.sess.id, config: cfg(), name: r.name }); toast('Rilis dihapus.', 'ok'); refresh(); } catch (e) { toast(errMsg(e), 'err'); }
    }

    cur = { onEvent: () => {} };
    const row = (label, ...ctl) => h('div', { class: 'db-bar' }, h('span', { class: 'sub', style: { width: '110px' } }, label), ...ctl);
    const cfgBox = h('details', { class: 'rel-cfg', open: !c.base || !c.repo },
      h('summary', {}, 'Pengaturan rilis'),
      row('Folder dasar', base),
      row('Repo Git', repo, branch),
      row('Simpan rilis', keep, h('span', { class: 'sub' }, 'terakhir (rilis aktif tidak pernah dihapus otomatis)')),
      h('div', { class: 'db-bar' }, h('span', { class: 'sub', style: { width: '110px' } }, 'Preset'), Object.entries(PRESETS).map(([k, p]) => h('button', { class: 'btn small', onclick: () => preset(k) }, p.label))),
      h('div', { class: 'field' }, h('label', {}, 'Berkas bersama (satu per baris, relatif terhadap rilis)'), shared, h('div', { class: 'hint' }, 'Disimpan di shared/ dan di-symlink ke tiap rilis (mis. .env, storage). Pada deploy pertama, isi dari rilis dipindah ke shared/ bila belum ada.')),
      h('div', { class: 'field' }, h('label', {}, 'Langkah build (satu perintah per baris, dijalankan di folder rilis baru)'), build),
      row('Setelah aktif', post),
      h('div', { class: 'hint' }, 'Arahkan root web server (Nginx/Apache) ke <folder dasar>/current (Laravel: …/current/public). Repo privat butuh deploy key di server (lihat tab Deploy/GitHub).'));
    body.append(
      h('div', { class: 'srv-bar' }, h('b', {}, 'Rilis & rollback'), h('span', { class: 'grow' }), setupBtn, h('button', { class: 'btn small', onclick: refresh }, icon('refresh'), 'Muat ulang'), deployBtn),
      cfgBox, note, list, runBox);
    if (c.base) refresh();
  }

  window.SrvTabs = window.SrvTabs || {};
  window.SrvTabs.release = { label: 'Rilis', paint };
})();
