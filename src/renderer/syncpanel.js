'use strict';

/* Tab "Sinkron": bandingkan lalu sinkronkan folder lokal <-> server (pratinjau dulu, baru jalan). */
(() => {
  const { h, icon, toast, confirmDialog, fmtSize, field } = window.UI;
  const api = window.api;
  const errMsg = (e) => (e && e.message ? e.message : String(e));
  const newJob = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));
  const lsGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (_) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { /* abaikan */ } };
  const MODES = [['up', 'Lokal → Server (cermin ke server)'], ['down', 'Server → Lokal (unduh)'], ['both', 'Dua arah (yang lebih baru menang)']];
  const OP = { upload: ['↑', 'Unggah'], download: ['↓', 'Unduh'], 'delete-remote': ['✕', 'Hapus di server'], 'delete-local': ['✕', 'Hapus di lokal'], conflict: ['!', 'Konflik'] };
  let live = null; // {jobId, onProgress}
  api.sync.onProgress((p) => { if (live && live.jobId === p.jobId) live.onProgress(p); });

  function paint(body, P) {
    const key = 'abux.sync.' + P.host.id;
    const saved = lsGet(key, { profiles: [], last: null });
    const S = { plan: null, busy: false };
    const st = Object.assign({ name: '', local: '', remote: '', mode: 'up', del: false, excludes: null }, saved.last || {});

    const local = h('input', { type: 'text', class: 'mono', readonly: true, placeholder: 'Pilih folder di komputer ini…', value: st.local, style: { flex: '1', minWidth: '220px' } });
    const remote = h('input', { type: 'text', class: 'mono', placeholder: '/var/www/app', value: st.remote, style: { flex: '1', minWidth: '220px' }, oninput: invalidate });
    const mode = h('select', { 'aria-label': 'Mode sinkron', onchange: () => { sync(); invalidate(); } }, MODES.map(([v, t]) => h('option', { value: v, selected: v === st.mode }, t)));
    const del = h('input', { type: 'checkbox', checked: st.del, onchange: invalidate });
    const delLabel = h('label', { class: 'check', title: 'Hanya untuk mode satu arah. Selalu ada konfirmasi.' }, del, 'Hapus berkas di tujuan yang tidak ada di sumber');
    const ex = h('textarea', { class: 'mono', rows: '4', spellcheck: 'false', style: { width: '100%', boxSizing: 'border-box', background: 'var(--bg-2)', color: 'var(--text)', border: '1px solid var(--line)', borderRadius: '6px', padding: '6px 8px' }, onchange: invalidate });
    const profSel = h('select', { 'aria-label': 'Profil tersimpan', onchange: loadProfile });
    const result = h('div', { class: 'sync-result' });
    const cmp = h('button', { class: 'btn primary', onclick: compare }, icon('refresh'), 'Bandingkan');
    const go = h('button', { class: 'btn primary', disabled: true, onclick: run }, icon('play'), 'Sinkronkan');
    const cancelBtn = h('button', { class: 'btn danger', hidden: true }, 'Batalkan');

    api.sync.defaults().then((d) => { if (!ex.value) ex.value = (st.excludes || d.excludes).join('\n'); }).catch(() => {});
    if (st.excludes) ex.value = st.excludes.join('\n');

    function sync() { del.disabled = mode.value === 'both'; if (del.disabled) del.checked = false; delLabel.style.opacity = del.disabled ? '0.5' : ''; }
    function invalidate() { S.plan = null; go.disabled = true; }
    const cfg = () => ({ name: st.name, local: local.value, remote: remote.value.trim(), mode: mode.value, del: del.checked, excludes: ex.value.split('\n').map((x) => x.trim()).filter(Boolean) });
    const persist = () => { saved.last = cfg(); lsSet(key, saved); };
    function fillProfiles() {
      profSel.replaceChildren(h('option', { value: '' }, saved.profiles.length ? 'Profil tersimpan…' : 'Belum ada profil'), ...saved.profiles.map((p, i) => h('option', { value: String(i) }, p.name)));
    }
    function loadProfile() {
      const p = saved.profiles[Number(profSel.value)]; if (!p) return;
      st.name = p.name; local.value = p.local; remote.value = p.remote; mode.value = p.mode; del.checked = !!p.del; ex.value = (p.excludes || []).join('\n'); sync(); invalidate(); result.replaceChildren();
    }
    async function saveProfile() {
      const c = cfg(); if (!c.local || !c.remote) return toast('Isi folder lokal dan folder server dulu.', 'err');
      const name = await window.UI.promptDialog({ title: 'Simpan profil', label: 'Nama profil', value: st.name || (c.remote.split('/').filter(Boolean).pop() || 'profil'), confirmLabel: 'Simpan' });
      if (!name || !name.trim()) return;
      const p = { ...c, name: name.trim().slice(0, 60) }; const i = saved.profiles.findIndex((x) => x.name === p.name);
      if (i >= 0) saved.profiles[i] = p; else saved.profiles.push(p);
      st.name = p.name; persist(); fillProfiles(); profSel.value = String(saved.profiles.findIndex((x) => x.name === p.name)); toast('Profil tersimpan.', 'ok');
    }
    async function delProfile() {
      const i = Number(profSel.value); const p = saved.profiles[i]; if (!p) return;
      if (!(await confirmDialog({ title: 'Hapus profil?', message: p.name, confirmLabel: 'Hapus', danger: true }))) return;
      saved.profiles.splice(i, 1); persist(); fillProfiles();
    }
    async function pick() { try { const d = await api.sync.pickLocal(); if (d) { local.value = d; invalidate(); } } catch (e) { toast(errMsg(e), 'err'); } }

    async function compare() {
      if (S.busy) return;
      const c = cfg(); if (!c.local) return toast('Pilih folder lokal dulu.', 'err'); if (!c.remote) return toast('Isi folder server dulu.', 'err');
      persist(); S.busy = true; cmp.disabled = true; go.disabled = true;
      result.replaceChildren(h('div', { class: 'db-note' }, 'Membandingkan… (daftar berkas lokal dan server)'));
      try { S.plan = await api.sync.plan({ sessionId: P.sess.id, localRoot: c.local, remoteRoot: c.remote, mode: c.mode, deleteExtra: c.del, excludes: c.excludes }); showPlan(S.plan); }
      catch (e) { S.plan = null; result.replaceChildren(h('div', { class: 'db-note err' }, errMsg(e))); }
      S.busy = false; cmp.disabled = false;
    }

    function showPlan(pl) {
      const s = pl.stats; const total = s.upload + s.download + s.deleteRemote + s.deleteLocal;
      const card = (t, v, sub, cls) => h('div', { class: 'mon-card ' + (cls || '') }, h('div', { class: 'mon-t' }, t), h('div', { class: 'mon-v' }, String(v)), h('div', { class: 'sub' }, sub || ''));
      const warns = [];
      const newer = pl.actions.filter((a) => a.remoteNewer).length; const lnewer = pl.actions.filter((a) => a.localNewer).length;
      if (newer) warns.push(`${newer} berkas di server LEBIH BARU dari lokal dan akan ditimpa.`);
      if (lnewer) warns.push(`${lnewer} berkas lokal LEBIH BARU dari server dan akan ditimpa.`);
      if (s.deleteRemote) warns.push(`${s.deleteRemote} berkas akan DIHAPUS dari server.`);
      if (s.deleteLocal) warns.push(`${s.deleteLocal} berkas akan DIHAPUS dari komputer ini.`);
      if (s.conflict) warns.push(`${s.conflict} berkas konflik dilewati (ukuran beda, waktu sama).`);
      if (pl.skippedLinks) warns.push(`${pl.skippedLinks} symlink lokal diabaikan.`);
      if (!pl.remoteExists && pl.mode !== 'down') warns.push('Folder di server belum ada; akan dibuat saat sinkron.');
      const filter = h('select', { 'aria-label': 'Filter aksi', onchange: renderRows }, [['', 'Semua aksi'], ['upload', 'Unggah'], ['download', 'Unduh'], ['delete-remote', 'Hapus di server'], ['delete-local', 'Hapus di lokal'], ['conflict', 'Konflik']].map(([v, t]) => h('option', { value: v }, t)));
      const tbody = h('tbody');
      function renderRows() {
        const f = filter.value; const rows = pl.actions.filter((a) => !f || a.op === f).slice(0, 500);
        tbody.replaceChildren(...rows.map((a) => h('tr', { class: a.op.startsWith('delete') ? 'row-del' : '' }, h('td', { title: OP[a.op][1] }, OP[a.op][0] + ' ' + OP[a.op][1]), h('td', { class: 'mono' }, a.path), h('td', {}, fmtSize(a.size)), h('td', { class: 'sub' }, a.reason))));
      }
      renderRows();
      result.replaceChildren(
        h('div', { class: 'mon-cards' }, card('Unggah', s.upload, fmtSize(s.bytesUp)), card('Unduh', s.download, fmtSize(s.bytesDown)), card('Hapus', s.deleteRemote + s.deleteLocal, s.deleteRemote ? 'di server' : s.deleteLocal ? 'di lokal' : '', s.deleteRemote + s.deleteLocal ? 'warn-card' : ''), card('Sama', s.same, `${pl.localFiles} lokal · ${pl.remoteFiles} server`)),
        warns.length ? h('div', { class: 'warn', style: { marginTop: '8px' } }, warns.join('\n')) : null,
        total === 0 && !s.conflict ? h('div', { class: 'db-note', style: { marginTop: '8px' } }, 'Sudah sinkron. Tidak ada yang perlu dikerjakan.') : h('div', { class: 'db-bar', style: { marginTop: '8px' } }, filter, h('span', { class: 'sub' }, pl.truncated ? `Menampilkan ${pl.actions.length} aksi pertama (+${pl.truncated} lagi tidak ditampilkan, tetap dijalankan).` : `${pl.actions.length} aksi`)),
        total === 0 && !s.conflict ? null : h('div', { class: 'sync-table' }, h('table', { class: 'srv-table' }, h('thead', {}, h('tr', {}, h('th', {}, 'Aksi'), h('th', {}, 'Berkas'), h('th', {}, 'Ukuran'), h('th', {}, 'Alasan'))), tbody)));
      go.disabled = total === 0;
    }

    async function run() {
      const pl = S.plan; if (!pl || S.busy) return;
      const s = pl.stats; const total = s.upload + s.download + s.deleteRemote + s.deleteLocal;
      const lines = [`${s.upload} unggah (${fmtSize(s.bytesUp)}), ${s.download} unduh (${fmtSize(s.bytesDown)})`];
      if (s.deleteRemote) lines.push(`${s.deleteRemote} berkas AKAN DIHAPUS dari server.`);
      if (s.deleteLocal) lines.push(`${s.deleteLocal} berkas AKAN DIHAPUS dari komputer ini.`);
      if (!(await confirmDialog({ title: `Jalankan ${total} aksi?`, message: lines.join('\n') + '\n\nRencana ini dibuat dari perbandingan barusan.', confirmLabel: s.deleteRemote || s.deleteLocal ? 'Sinkronkan & hapus' : 'Sinkronkan', danger: !!(s.deleteRemote || s.deleteLocal) }))) return;
      const jobId = newJob(); S.busy = true; cmp.disabled = true; go.disabled = true; cancelBtn.hidden = false;
      const bar = h('i'); const label = h('div', { class: 'sub' }, 'Memulai…');
      result.replaceChildren(h('div', { class: 'run-progress running' }, bar), label);
      live = { jobId, onProgress: (p) => { bar.style.width = Math.round((p.done / Math.max(p.total, 1)) * 100) + '%'; label.textContent = `${p.done} / ${p.total} · ${p.path}`; } };
      cancelBtn.onclick = () => { api.sync.cancel(jobId).catch(() => {}); cancelBtn.disabled = true; };
      try {
        const r = await api.sync.run({ sessionId: P.sess.id, planId: pl.planId, jobId, name: cfg().remote.split('/').filter(Boolean).pop() });
        const done = r.uploaded + r.downloaded + r.deletedRemote + r.deletedLocal;
        result.replaceChildren(
          h('div', { class: 'run-progress ' + (r.failed ? 'failed' : r.canceled ? 'canceled' : 'success') }, h('i', { style: { width: '100%' } })),
          h('div', { class: r.failed ? 'warn' : 'db-note' }, `${r.canceled ? 'Dibatalkan. ' : 'Selesai. '}${r.uploaded} diunggah, ${r.downloaded} diunduh, ${r.deletedRemote + r.deletedLocal} dihapus${r.failed ? `, ${r.failed} GAGAL` : ''}.`),
          r.errors.length ? h('div', { class: 'log-out mono', style: { maxHeight: '180px', minHeight: '0' } }, r.errors.map((e) => h('div', { class: 'log-e error' }, `${e.path}: ${e.error}`))) : null);
        if (!done && !r.failed && !r.canceled) toast('Tidak ada yang berubah.', '');
        else if (!r.failed && !r.canceled) toast('Sinkronisasi selesai', 'ok');
      } catch (e) { result.replaceChildren(h('div', { class: 'db-note err' }, errMsg(e))); }
      live = null; S.busy = false; S.plan = null; cmp.disabled = false; cancelBtn.hidden = true; cancelBtn.disabled = false;
    }

    fillProfiles(); sync();
    body.append(
      h('div', { class: 'srv-bar' }, h('b', {}, 'Sinkronisasi folder'), h('span', { class: 'grow' }), profSel, h('button', { class: 'btn small', onclick: saveProfile }, 'Simpan profil'), h('button', { class: 'btn small', onclick: delProfile }, 'Hapus profil')),
      h('div', { class: 'db-note' }, 'Selalu ada pratinjau: klik Bandingkan, periksa daftar aksi, baru Sinkronkan. Berkas dikirim ke nama sementara lalu di-rename, jadi berkas setengah jadi tidak pernah menggantikan berkas asli.'),
      h('div', { class: 'db-bar' }, h('span', { class: 'sub', style: { width: '90px' } }, 'Folder lokal'), local, h('button', { class: 'btn small', onclick: pick }, icon('folder'), 'Pilih…')),
      h('div', { class: 'db-bar' }, h('span', { class: 'sub', style: { width: '90px' } }, 'Folder server'), remote),
      h('div', { class: 'db-bar' }, h('span', { class: 'sub', style: { width: '90px' } }, 'Mode'), mode, delLabel),
      field('Dikecualikan (satu pola per baris: nama, *.ext, folder/)', ex, 'Pola tanpa "/" di tengah cocok di kedalaman mana pun. Bawaan menyingkirkan .git, node_modules, *.log, dan .env supaya rahasia server tidak tertimpa.'),
      h('div', { class: 'db-bar' }, cmp, go, cancelBtn),
      result);
  }

  window.SrvTabs = window.SrvTabs || {};
  window.SrvTabs.sync = { label: 'Sinkron', paint };
})();
