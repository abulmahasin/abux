'use strict';

/* Tab ".env": edit variabel dengan nilai disamarkan, cadangan otomatis tiap simpan, pulihkan, cek .env.example. */
(() => {
  const { h, icon, toast, confirmDialog, promptDialog } = window.UI;
  const api = window.api;
  const U = window.EnvUtil;
  const errMsg = (e) => (e && e.message ? e.message : String(e));
  const lsGet = (k, d) => { try { return localStorage.getItem(k) || d; } catch (_) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (_) { /* abaikan */ } };

  function paint(body, P) {
    const dirKey = 'abux.env.dir.' + P.host.id; const cmdKey = 'abux.env.cmd.' + P.host.id;
    const E = { path: null, mtime: null, entries: [], baseline: '', raw: false, reveal: false, info: null, create: false, saving: false, shown: new Set() };
    const dir = h('input', { type: 'text', class: 'mono', placeholder: '/var/www/app', value: lsGet(dirKey, ''), style: { flex: '1', minWidth: '220px' } });
    const found = h('div', { class: 'dock-compose' });
    const editor = h('div', { class: 'env-editor' });
    const after = h('input', { type: 'text', class: 'mono', placeholder: 'mis. php artisan config:cache', value: lsGet(cmdKey, ''), style: { flex: '1', minWidth: '220px' } });
    const runAfter = h('input', { type: 'checkbox', checked: lsGet(cmdKey + '.on', '0') === '1' });

    const text = () => U.serialize(E.entries);
    const dirty = () => !!E.path && text() !== E.baseline;

    async function find() {
      const d = dir.value.trim().replace(/\/+$/, ''); if (!d.startsWith('/')) return toast('Isi folder absolut dulu (mis. /var/www).', 'err');
      lsSet(dirKey, d);
      try {
        const list = await api.env.find({ sessionId: P.sess.id, dir: d });
        found.replaceChildren(...(list.length ? list.map((f) => h('div', { class: 'dock-row' }, icon('file'), h('div', { class: 'grow mono' }, f), h('button', { class: 'btn small primary', onclick: () => open(f) }, 'Buka'))) : [h('div', { class: 'sub' }, 'Tidak ada berkas .env (kedalaman maks 4, tanpa node_modules/vendor).')]));
      } catch (e) { toast(errMsg(e), 'err'); }
    }
    async function guardDirty() { return !dirty() || confirmDialog({ title: 'Buang perubahan?', message: 'Perubahan di berkas yang terbuka belum disimpan.', confirmLabel: 'Buang', danger: true }); }

    async function open(path) {
      if (!(await guardDirty())) return;
      try {
        const f = await api.env.read({ sessionId: P.sess.id, path });
        Object.assign(E, { path, mtime: f.mtime, entries: U.parse(f.content), info: f, create: false, shown: new Set() });
        E.baseline = U.serialize(E.entries); E.raw = false; render();
      } catch (e) { toast(errMsg(e), 'err'); }
    }
    async function createNew() {
      if (!(await guardDirty())) return;
      const p = await promptDialog({ title: 'Berkas .env baru', label: 'Path lengkap di server', value: (dir.value.trim().replace(/\/+$/, '') || '/var/www/app') + '/.env', confirmLabel: 'Buat' });
      if (!p || !p.startsWith('/')) return;
      Object.assign(E, { path: p, mtime: null, entries: [], info: { duplicates: [], missing: [], worldReadable: false }, create: true, shown: new Set() });
      E.baseline = ''; E.raw = false; render(); toast('Berkas dibuat saat Anda menyimpan (izin 600).', '');
    }

    function valueInput(e) {
      const secret = U.isSecretKey(e.key);
      const input = h('input', { type: secret && !E.reveal && !E.shown.has(e.key) ? 'password' : 'text', class: 'mono', value: e.value, autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Nilai ' + e.key, style: { flex: '1', minWidth: '0' } });
      input.addEventListener('input', () => { e.value = input.value; e.dirty = true; updateBar(); });
      const eye = secret ? h('button', { class: 'icon-btn', type: 'button', title: 'Tampilkan/sembunyikan', 'aria-label': 'Tampilkan atau sembunyikan nilai', onclick: () => { input.type = input.type === 'password' ? 'text' : 'password'; if (input.type === 'text') E.shown.add(e.key); else E.shown.delete(e.key); } }, icon('search')) : null;
      return h('div', { class: 'env-val' }, input, eye);
    }
    function table() {
      const kvs = E.entries.filter((e) => e.type === 'kv');
      if (!kvs.length) return h('div', { class: 'sub', style: { padding: '8px' } }, 'Belum ada variabel.');
      return h('table', { class: 'srv-table env-table' }, h('thead', {}, h('tr', {}, h('th', {}, 'Variabel'), h('th', {}, 'Nilai'), h('th', {}, ''))),
        h('tbody', {}, kvs.map((e) => h('tr', {}, h('td', { class: 'mono', style: { whiteSpace: 'nowrap' } }, e.key, U.isSecretKey(e.key) ? h('span', { class: 'badge', style: { marginLeft: '6px' } }, 'rahasia') : null),
          h('td', {}, valueInput(e)),
          h('td', {}, h('button', { class: 'icon-btn danger', type: 'button', title: 'Hapus variabel', 'aria-label': 'Hapus ' + e.key, onclick: () => { E.entries = E.entries.filter((x) => x !== e); render(); } }, icon('trash')))))));
    }
    async function addVar(k, v) {
      const key = k || await promptDialog({ title: 'Variabel baru', label: 'Nama (mis. APP_DEBUG)', confirmLabel: 'Tambah' });
      if (!key) return;
      try { U.validateKey(key.trim()); } catch (e) { return toast(errMsg(e), 'err'); }
      if (E.entries.some((x) => x.type === 'kv' && x.key === key.trim())) return toast('Variabel itu sudah ada.', 'err');
      E.entries.push({ type: 'kv', key: key.trim(), value: v || '', quote: '', exported: false, comment: '', dirty: true });
      render();
    }

    let bar; let saveBtn; let dirtyBadge;
    function updateBar() { if (saveBtn) saveBtn.disabled = !(dirty() || E.create) || E.saving; if (dirtyBadge) dirtyBadge.hidden = !dirty(); }

    function render() {
      if (!E.path) { editor.replaceChildren(); return; }
      const i = E.info || {};
      const warns = [];
      if (i.worldReadable) warns.push('Berkas ini dapat DIBACA SEMUA USER di server (izin world-readable).');
      if (i.duplicates && i.duplicates.length) warns.push('Kunci ganda (yang terakhir menang): ' + i.duplicates.join(', '));
      saveBtn = h('button', { class: 'btn primary small', disabled: true, onclick: () => save(false) }, 'Simpan');
      dirtyBadge = h('span', { class: 'badge priv', hidden: true }, 'belum disimpan');
      const ta = h('textarea', { class: 'ed-area mono', spellcheck: 'false', wrap: 'off', style: { minHeight: '260px' }, 'aria-label': 'Isi mentah ' + E.path });
      ta.value = text();
      ta.addEventListener('input', () => { E.entries = U.parse(ta.value); updateBar(); });
      ta.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (!saveBtn.disabled) save(false); } });
      const missing = (i.missing || []).filter((k) => !E.entries.some((x) => x.type === 'kv' && x.key === k));
      editor.replaceChildren(
        h('div', { class: 'srv-bar' }, h('b', { class: 'mono' }, E.path), dirtyBadge, h('span', { class: 'grow' }),
          h('button', { class: 'btn small', onclick: () => { E.raw = !E.raw; render(); } }, E.raw ? 'Tampilan tabel' : 'Teks mentah'),
          E.raw ? null : h('label', { class: 'check', title: 'Tampilkan semua nilai rahasia' }, h('input', { type: 'checkbox', checked: E.reveal, onchange: (e) => { E.reveal = e.target.checked; render(); } }), 'Tampilkan semua'),
          saveBtn),
        warns.length ? h('div', { class: 'warn' }, warns.join('\n'), i.worldReadable && !E.create ? h('div', { style: { marginTop: '6px' } }, h('button', { class: 'btn small', onclick: fixPerm }, 'Perbaiki izin (chmod 600)')) : null) : null,
        missing.length ? h('div', { class: 'db-note' }, `Ada di ${i.exampleName} tetapi belum di berkas ini: `, missing.map((k) => h('button', { class: 'btn small', style: { margin: '2px' }, title: 'Tambahkan variabel kosong', onclick: () => addVar(k, '') }, '+ ' + k))) : null,
        E.raw ? ta : h('div', { class: 'env-table-wrap' }, table(), h('div', { style: { padding: '8px' } }, h('button', { class: 'btn small', onclick: () => addVar() }, icon('plus'), 'Tambah variabel'))),
        h('div', { class: 'db-bar' }, h('label', { class: 'check' }, runAfter, 'Jalankan setelah simpan:'), after, h('button', { class: 'btn small', onclick: () => runCmd() }, 'Jalankan sekarang')),
        h('div', { class: 'srv-bar' }, h('b', {}, 'Riwayat cadangan'), h('span', { class: 'sub' }, 'Disalin otomatis (izin 600) sebelum tiap simpan; 10 terakhir disimpan.')),
        h('div', { class: 'env-backups' }),
        h('div', { class: 'env-out' }));
      updateBar();
      loadBackups();
    }

    async function fixPerm() {
      const name = E.path.split('/').pop();
      if (!/^[\w.-]+$/.test(name)) return toast('Nama berkas tidak biasa; ubah izin lewat terminal.', 'err');
      try { const r = await api.env.runAfter({ sessionId: P.sess.id, path: E.path, command: `chmod 600 ${name}` }); if (r.code === 0) { toast('Izin diubah ke 600.', 'ok'); E.info.worldReadable = false; render(); } else toast(r.output || 'Gagal mengubah izin (butuh pemilik berkas).', 'err'); } catch (e) { toast(errMsg(e), 'err'); }
    }

    async function save(overwrite) {
      if (E.saving || !E.path) return;
      if (E.entries.some((x) => x.type === 'other') && !(await confirmDialog({ title: 'Ada baris yang tidak dikenali', message: 'Baris tersebut dipertahankan apa adanya. Lanjut simpan?', confirmLabel: 'Simpan' }))) return;
      E.saving = true; updateBar();
      try {
        const r = await api.env.save({ sessionId: P.sess.id, path: E.path, content: text(), expectedMtime: E.mtime, overwrite, create: E.create });
        E.mtime = r.mtime; E.baseline = text(); E.create = false;
        toast(r.backup ? `Tersimpan. Cadangan: ${r.backup}` : 'Berkas dibuat.', 'ok');
        lsSet(cmdKey, after.value.trim()); lsSet(cmdKey + '.on', runAfter.checked ? '1' : '0');
        E.saving = false; updateBar(); loadBackups();
        if (runAfter.checked && after.value.trim()) await runCmd();
      } catch (e) {
        E.saving = false; updateBar();
        if (e.code === 'CONFLICT') { if (await confirmDialog({ title: 'Berkas berubah di server', message: 'Berkas ini diubah setelah Anda membukanya. Timpa dengan versi Anda? (Versi di server tetap tersimpan sebagai cadangan.)', confirmLabel: 'Timpa', danger: true })) return save(true); }
        else toast(errMsg(e), 'err');
      }
    }

    async function runCmd() {
      const c = after.value.trim(); if (!c) return toast('Isi perintahnya dulu.', 'err');
      const out = editor.querySelector('.env-out'); if (out) out.replaceChildren(h('div', { class: 'sub' }, 'Menjalankan…'));
      try { const r = await api.env.runAfter({ sessionId: P.sess.id, path: E.path, command: c }); lsSet(cmdKey, c); if (out) out.replaceChildren(h('div', { class: r.code === 0 ? 'db-note' : 'warn' }, `Kode keluar ${r.code}`), h('div', { class: 'log-out mono', style: { minHeight: '0', maxHeight: '180px' } }, r.output || '(tanpa output)')); } catch (e) { if (out) out.replaceChildren(h('div', { class: 'db-note err' }, errMsg(e))); }
    }

    async function loadBackups() {
      const box = editor.querySelector('.env-backups'); if (!box || !E.path || E.create) return;
      try {
        const list = await api.env.backups({ sessionId: P.sess.id, path: E.path });
        box.replaceChildren(...(list.length ? list.map((b) => h('div', { class: 'dock-row' }, icon('history'), h('div', { class: 'grow' }, h('div', { class: 'title' }, b.at), h('div', { class: 'sub mono' }, b.name)),
          h('button', { class: 'btn small', onclick: () => compare(b) }, 'Bandingkan'), h('button', { class: 'btn small primary', onclick: () => restore(b) }, 'Muat ke editor'), h('button', { class: 'btn small danger', onclick: () => dropBackup(b) }, 'Hapus'))) : [h('div', { class: 'sub' }, 'Belum ada cadangan.')]));
      } catch (e) { box.replaceChildren(h('div', { class: 'sub' }, errMsg(e))); }
    }
    async function compare(b) {
      try {
        const old = (await api.env.readBackup({ sessionId: P.sess.id, path: E.path, backup: b.path })).content; const d = U.diff(old, text());
        const li = (t, arr) => arr.length ? h('div', {}, h('b', {}, t + ' '), arr.map((k) => h('span', { class: 'badge', style: { margin: '2px' } }, k))) : null;
        const none = !d.added.length && !d.removed.length && !d.changed.length;
        const m = window.UI.modal({ title: 'Beda dengan cadangan ' + b.at, subtitle: 'Hanya nama variabel yang ditampilkan, nilai tidak.', body: h('div', {}, none ? 'Tidak ada perbedaan nilai atau kunci.' : null, li('Ditambah sejak itu:', d.added), li('Dihapus sejak itu:', d.removed), li('Nilai berubah:', d.changed)), buttons: [{ label: 'Tutup', kind: 'primary' }] }); void m;
      } catch (e) { toast(errMsg(e), 'err'); }
    }
    async function restore(b) {
      if (!(await confirmDialog({ title: 'Muat cadangan ke editor?', message: 'Isi editor diganti dengan cadangan ini. Belum tersimpan sampai Anda menekan Simpan.', confirmLabel: 'Muat' }))) return;
      try { const r = await api.env.readBackup({ sessionId: P.sess.id, path: E.path, backup: b.path }); E.entries = U.parse(r.content); render(); toast('Dimuat. Tekan Simpan untuk menerapkan.', ''); } catch (e) { toast(errMsg(e), 'err'); }
    }
    async function dropBackup(b) { try { await api.env.removeBackup({ sessionId: P.sess.id, path: E.path, backup: b.path }); loadBackups(); } catch (e) { toast(errMsg(e), 'err'); } }

    body.append(
      h('div', { class: 'srv-bar' }, h('b', {}, 'Pengelola .env'), h('span', { class: 'grow' }), h('button', { class: 'btn small', onclick: createNew }, icon('plus'), 'Berkas baru')),
      h('div', { class: 'db-note' }, 'Nilai rahasia (PASSWORD, KEY, TOKEN, SECRET…) disamarkan. Setiap simpan membuat cadangan di server lebih dulu, dan menolak menimpa perubahan orang lain tanpa izin Anda. Nilai tidak pernah dicatat oleh Abux.'),
      h('div', { class: 'db-bar' }, dir, h('button', { class: 'btn small primary', onclick: find }, icon('search'), 'Cari .env')),
      found, editor);
    if (dir.value) find();
  }

  window.SrvTabs = window.SrvTabs || {};
  window.SrvTabs.env = { label: '.env', paint };
})();
