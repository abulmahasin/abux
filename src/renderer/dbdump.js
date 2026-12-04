'use strict';

/* Ekspor seluruh database ke berkas .sql dan impor berkas .sql ke server mana pun (pindah/ganti server). */
(() => {
  const { h, icon, toast, field, modal } = window.UI;
  const api = window.api;
  const errMsg = (e) => (e && e.message ? e.message : String(e));
  const fmtBytes = (n) => { const u = ['B', 'KB', 'MB', 'GB']; let i = 0; let v = Number(n) || 0; while (v >= 1024 && i < 3) { v /= 1024; i++; } return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${u[i]}`; };
  const fmtNum = (n) => Number(n).toLocaleString('id-ID');
  const newJob = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));

  /** Modal progres dengan bilah dan tombol batal. */
  function progressModal(title, jobId, onCancel) {
    const bar = h('i'); const label = h('div', { class: 'sub' }, 'Memulai…'); const detail = h('div', { class: 'mono sub' });
    const wrap = h('div', {}, h('div', { class: 'run-progress running' }, bar), label, detail);
    const track = wrap.firstChild;
    const m = modal({ title, width: 480, body: wrap, buttons: [{ label: 'Batalkan', kind: 'danger', onClick: async () => { onCancel(); return false; } }] });
    const off = api.db.onProgress((p) => {
      if (p.jobId !== jobId) return;
      if (p.phase === 'dump') {
        const pct = p.tableCount ? Math.min(99, Math.round(((p.tableIndex - 1 + (p.est && p.tableRows ? Math.min(1, p.tableRows / Math.max(p.est, 1)) : 0)) / p.tableCount) * 100)) : 0;
        bar.style.width = pct + '%';
        label.textContent = p.table ? `Tabel ${p.tableIndex} dari ${p.tableCount}: ${p.table}` : 'Menyelesaikan…';
        detail.textContent = `${fmtNum(p.rows)} baris · ${fmtBytes(p.bytes)} ditulis`;
      } else if (p.phase === 'import' || p.phase === 'scan') {
        const pct = p.total ? Math.min(99, Math.round((p.bytes / p.total) * 100)) : 0;
        bar.style.width = pct + '%';
        label.textContent = p.phase === 'scan' ? 'Memeriksa berkas…' : `Menjalankan perintah… ${pct}%`;
        detail.textContent = p.phase === 'import' ? `${fmtNum(p.statements)} perintah selesai${p.errors ? ` · ${p.errors} galat` : ''} · ${fmtBytes(p.bytes)} / ${fmtBytes(p.total)}` : `${fmtBytes(p.bytes)} / ${fmtBytes(p.total)}`;
      }
    });
    return { m, close: () => { try { off && off(); } catch (_) { /* abaikan */ } track.classList.remove('running'); m.close(); } };
  }

  function resultModal(title, rows, notes, danger) {
    modal({ title, width: 520, body: h('div', {}, h('table', { class: 'srv-table' }, h('tbody', {}, rows.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', { class: 'mono' }, String(v)))))), ...notes.map((n) => h('div', { class: 'db-note' + (danger ? ' err' : ''), style: { marginTop: '8px' } }, n))), buttons: [{ label: 'Tutup', kind: 'primary' }] });
  }

  // ---------- ekspor ----------
  async function exportDb(W) {
    if (!W.db) return toast('Pilih database dulu.', 'err');
    let tables = [];
    try { tables = await api.db.tables(W.sess.id, W.db); } catch (e) { return toast(errMsg(e), 'err'); }
    if (!tables.length) return toast('Database ini tidak punya tabel.', 'err');
    const checks = tables.map((t) => ({ t, el: h('input', { type: 'checkbox', checked: true }) }));
    const data = h('input', { type: 'checkbox', checked: true });
    const gz = h('input', { type: 'checkbox' });
    const all = h('input', { type: 'checkbox', checked: true, onchange: (e) => checks.forEach((c) => { c.el.checked = e.target.checked; }) });
    const total = tables.reduce((a, t) => a + (t.size || 0), 0);
    modal({
      title: 'Ekspor database', subtitle: `${W.db} · ${tables.length} tabel/view · ±${fmtBytes(total)} di server`, width: 560,
      body: h('div', {},
        h('div', { class: 'db-note' }, 'Hasilnya berkas .sql yang bisa diimpor di server mana pun lewat Abux (Impor SQL), `mysql`, atau phpMyAdmin. Aman dipakai pada koneksi hanya-baca; tidak mengubah apa pun di server.'),
        h('label', { class: 'check', style: { margin: '10px 0 4px' } }, all, h('b', {}, 'Pilih semua')),
        h('div', { style: { maxHeight: '180px', overflow: 'auto', border: '1px solid var(--line)', borderRadius: 'var(--radius)', padding: '6px 10px' } }, checks.map((c) => h('label', { class: 'check' }, c.el, h('span', { class: 'mono' }, c.t.name), c.t.type === 'view' ? h('span', { class: 'badge', style: { marginLeft: '6px' } }, 'view') : null))),
        h('label', { class: 'check', style: { marginTop: '10px' } }, data, 'Sertakan data (hilangkan centang untuk struktur saja)'),
        h('label', { class: 'check' }, gz, 'Kompres (.sql.gz, jauh lebih kecil untuk dipindahkan)'),
        h('div', { class: 'sub', style: { marginTop: '8px' } }, 'Tidak ikut diekspor: trigger, prosedur, dan event.')),
      buttons: [{ label: 'Batal' }, { label: 'Ekspor…', kind: 'primary', onClick: async () => {
        const sel = checks.filter((c) => c.el.checked).map((c) => c.t.name);
        if (!sel.length) throw new Error('Pilih minimal satu tabel.');
        run(W, { tables: sel.length === tables.length ? undefined : sel, includeData: data.checked, gzip: gz.checked });
      } }],
    });
  }

  async function run(W, o) {
    const jobId = newJob();
    const pm = progressModal('Mengekspor database…', jobId, () => api.db.cancelJob(jobId).catch(() => {}));
    try {
      const r = await api.db.dump({ id: W.sess.id, jobId, database: W.db, ...o });
      pm.close();
      if (!r) return;
      resultModal('Ekspor selesai', [['Berkas', r.path], ['Tabel', r.tables], ['View', r.views], ['Baris', fmtNum(r.rows)], ['Ukuran', fmtBytes(r.bytes)]], [...r.warnings, 'Untuk pindah server: di server baru buka panel Database, buat koneksi, lalu klik Impor SQL.'], false);
    } catch (e) {
      pm.close();
      if (e.code === 'CANCELED') toast('Ekspor dibatalkan. Koneksi diputus; sambungkan ulang untuk melanjutkan.', 'err'); else toast(errMsg(e), 'err');
    }
  }

  // ---------- impor ----------
  function importDb(W) {
    if (W.sess.readOnly) return toast('Koneksi ini hanya-baca. Ubah koneksi dan matikan "Hanya baca" untuk mengimpor.', 'err');
    const S = { scan: null };
    const out = h('div', {});
    const mode = h('select', { 'aria-label': 'Database tujuan' }, h('option', { value: 'current' }, `Database terpilih: ${W.db || '(belum ada)'}`), h('option', { value: 'new' }, 'Buat database baru…'));
    const newName = h('input', { type: 'text', class: 'mono', placeholder: 'nama_database_baru', hidden: true });
    const stop = h('input', { type: 'checkbox', checked: true });
    const confirmBox = h('input', { type: 'text', class: 'mono', placeholder: 'ketik nama database untuk konfirmasi', autocomplete: 'off' });
    const pickBtn = { label: 'Pilih berkas SQL…', onClick: async () => { await pick(); return false; } };
    const target = () => (mode.value === 'new' ? newName.value.trim() : W.db);
    const sync = () => {
      newName.hidden = mode.value !== 'new';
      const btn = [...m.el.querySelectorAll('button')].find((b) => b.textContent === 'Impor');
      if (btn) btn.disabled = !(S.scan && !S.scan.blocked.length && target() && confirmBox.value.trim() === target());
    };
    mode.addEventListener('change', sync); newName.addEventListener('input', sync); confirmBox.addEventListener('input', sync);

    async function pick() {
      const jobId = newJob();
      const pm = progressModal('Memeriksa berkas…', jobId, () => {});
      try {
        const r = await api.db.importPick({ jobId });
        pm.close();
        if (!r) return;
        S.scan = r;
        if (!W.db || mode.value === 'new') { /* tetap */ }
        if (!newName.value) newName.value = r.name.replace(/\.(sql|gz)$/gi, '').replace(/\.sql$/i, '').replace(/[^\w]+/g, '_').slice(0, 60);
        out.replaceChildren(
          h('table', { class: 'srv-table' }, h('tbody', {},
            [['Berkas', r.name], ['Ukuran', fmtBytes(r.size) + (r.gzip ? ' (terkompres)' : '')], ['Perintah SQL', fmtNum(r.statements)], ['Tabel dibuat', r.tablesCreated.length], ['Baris INSERT (perintah)', fmtNum(r.inserts)], ['Tabel/view yang DIHAPUS lalu dibuat ulang', r.drops]].map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', { class: 'mono' }, String(v)))))),
          r.tablesCreated.length ? h('div', { class: 'sub mono', style: { margin: '6px 0' } }, r.tablesCreated.slice(0, 12).join(', ') + (r.tablesCreated.length > 12 ? ` … (+${r.tablesCreated.length - 12})` : '')) : '',
          r.drops ? h('div', { class: 'db-note err' }, 'Bila database tujuan sudah punya tabel dengan nama yang sama, tabel itu akan DIHAPUS beserta datanya lalu diganti isi berkas ini. Database baru yang kosong aman.') : '',
          r.skipped ? h('div', { class: 'db-note' }, `${r.skipped} perintah USE / CREATE DATABASE di berkas dilewati; semuanya masuk ke database tujuan di bawah.`) : '',
          r.triggers ? h('div', { class: 'db-note' }, `${r.triggers} trigger ada di berkas dan ikut dibuat.`) : '',
          r.blocked.length ? h('div', { class: 'db-note err' }, 'Berkas berisi perintah yang diblokir Abux demi keamanan, jadi tidak bisa diimpor:\n' + r.blocked.map((b) => `• ${b.reason}: ${b.sample}`).join('\n')) : '');
        sync();
      } catch (e) { pm.close(); out.replaceChildren(h('div', { class: 'db-note err' }, errMsg(e))); S.scan = null; sync(); }
    }

    const m = modal({
      title: 'Impor SQL', subtitle: 'Pulihkan berkas .sql / .sql.gz ke server ini (mis. setelah pindah server)', width: 600,
      body: h('div', {},
        h('div', { class: 'db-note' }, 'Cocok untuk berkas hasil Ekspor Abux maupun mysqldump. Database tujuan dipilih di sini; perintah USE/CREATE DATABASE dalam berkas diabaikan. Perintah GRANT, user, dan DROP DATABASE diblokir.'),
        out, field('Database tujuan', mode), newName,
        h('label', { class: 'check', style: { margin: '8px 0' } }, stop, 'Berhenti di galat pertama (disarankan)'),
        field('Konfirmasi', confirmBox, 'Ketik persis nama database tujuan agar tombol Impor aktif.')),
      buttons: [{ label: 'Tutup' }, pickBtn, { label: 'Impor', kind: 'primary', onClick: async () => { start(); } }],
    });
    queueMicrotask(sync);

    async function start() {
      const db = target();
      const jobId = newJob();
      m.close();
      const pm = progressModal('Mengimpor…', jobId, () => api.db.cancelJob(jobId).catch(() => {}));
      try {
        const r = await api.db.importRun({ id: W.sess.id, jobId, token: S.scan.token, database: db, createDb: mode.value === 'new', stopOnError: stop.checked });
        pm.close();
        resultModal(r.errors.length ? 'Impor selesai dengan galat' : 'Impor selesai', [['Database', r.database], ['Perintah berhasil', fmtNum(r.executed)], ['Dilewati', r.skipped], ['Galat', r.errors.length]],
          r.errors.slice(0, 5).map((x) => `#${x.index}: ${x.message}\n${x.sample}`), !!r.errors.length);
        if (window.Db && window.Db.afterImport) window.Db.afterImport(W, db);
      } catch (e) {
        pm.close();
        if (e.code === 'CANCELED') { toast('Impor dibatalkan; sebagian data mungkin sudah masuk. Koneksi diputus, sambungkan ulang.', 'err'); return; }
        resultModal('Impor gagal', [['Penyebab', e.message]], ['Impor berhenti. Perintah sebelumnya sudah dijalankan (DDL tidak bisa di-rollback). Perbaiki berkas atau database tujuan, lalu ulangi; tabel yang sama akan dibuat ulang.'], true);
        if (window.Db && window.Db.afterImport) window.Db.afterImport(W, db);
      }
    }
  }

  window.DbDump = { exportDb, importDb, progressModal, resultModal, fmtBytes, fmtNum, newJob };
})();
