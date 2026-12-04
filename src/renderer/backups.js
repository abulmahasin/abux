'use strict';

/* Tab "Cadangan DB": jadwal ekspor database otomatis ke folder lokal (berjalan selama Abux terbuka). */
(() => {
  const { h, icon, toast, field, modal, confirmDialog, fmtSize } = window.UI;
  const api = window.api;
  const errMsg = (e) => (e && e.message ? e.message : String(e));
  const DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const when = (t) => (t ? new Date(t).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '–');
  let reload = null; // pengisi ulang tampilan yang sedang terbuka

  if (api.dbBackup && api.dbBackup.onEvent) api.dbBackup.onEvent((ev) => { if (reload && (ev.type === 'start' || ev.type === 'end')) reload(); });

  /** Pulihkan satu berkas cadangan: periksa isi, pilih tujuan (default database BARU), jalankan di server. */
  async function restoreDialog(j, f) {
    const D = window.DbDump;
    const jobId = D.newJob();
    const pm = D.progressModal('Memeriksa berkas…', jobId, () => {});
    let scan;
    try { scan = await api.dbBackup.restoreScan({ id: j.id, name: f.name, jobId }); } catch (e) { pm.close(); return toast(errMsg(e), 'err'); }
    pm.close();
    const d = new Date(); const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const mode = h('select', { 'aria-label': 'Tujuan pemulihan' }, h('option', { value: 'new' }, 'Database BARU (aman, disarankan)'), h('option', { value: 'orig' }, `Timpa database asli: ${j.database}`));
    const newName = h('input', { type: 'text', class: 'mono', value: `${j.database}_pulih_${ymd}`.replace(/[^\w]+/g, '_').slice(0, 60) });
    const confirmBox = h('input', { type: 'text', class: 'mono', placeholder: 'ketik nama database asli untuk konfirmasi', autocomplete: 'off', hidden: true });
    const stop = h('input', { type: 'checkbox', checked: true });
    const target = () => (mode.value === 'new' ? newName.value.trim() : j.database);
    const warn = h('div', { class: 'db-note err', hidden: true }, `Tabel di "${j.database}" yang namanya sama dengan isi cadangan akan DIHAPUS beserta datanya lalu diganti isi cadangan. Perubahan setelah waktu cadangan hilang. Pertimbangkan memulihkan ke database baru lalu membandingkan.`);
    const sync = () => {
      newName.hidden = mode.value !== 'new'; confirmBox.hidden = warn.hidden = mode.value !== 'orig';
      const b = [...m.el.querySelectorAll('button')].find((x) => x.textContent === 'Pulihkan');
      if (b) b.disabled = !(target() && /^\w+$/.test(target()) && (mode.value === 'new' || confirmBox.value.trim() === j.database));
    };
    mode.addEventListener('change', sync); newName.addEventListener('input', sync); confirmBox.addEventListener('input', sync);
    const m = modal({
      title: 'Pulihkan cadangan', subtitle: f.name, width: 580,
      body: h('div', {},
        h('table', { class: 'srv-table' }, h('tbody', {}, [['Ukuran', D.fmtBytes(scan.size) + (scan.gzip ? ' (terkompres)' : '')], ['Tabel', scan.tablesCreated.length], ['Perintah SQL', D.fmtNum(scan.statements)], ['Baris INSERT (perintah)', D.fmtNum(scan.inserts)]].map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', { class: 'mono' }, String(v)))))),
        scan.blocked.length ? h('div', { class: 'db-note err' }, 'Berkas berisi perintah yang diblokir sehingga tidak bisa dipulihkan:\n' + scan.blocked.map((b) => `• ${b.reason}: ${b.sample}`).join('\n')) : '',
        h('div', { style: { marginTop: '8px' } }), field('Tujuan', mode), newName, warn, confirmBox,
        h('label', { class: 'check', style: { margin: '8px 0' } }, stop, 'Berhenti di galat pertama (disarankan)'),
        h('div', { class: 'sub' }, 'Butuh koneksi database dengan "Hanya baca" dimatikan. Berjalan lewat SSH latar belakang; server harus sudah dikenal (host key tersimpan).')),
      buttons: [{ label: 'Batal' }, { label: 'Pulihkan', kind: 'primary', onClick: async () => { go(); } }],
    });
    queueMicrotask(() => { sync(); const b = [...m.el.querySelectorAll('button')].find((x) => x.textContent === 'Pulihkan'); if (b && scan.blocked.length) b.disabled = true; });
    async function go() {
      const db = target(); const rid = D.newJob(); const orig = mode.value === 'orig';
      m.close();
      const p2 = D.progressModal('Memulihkan…', rid, () => api.db.cancelJob(rid).catch(() => {}));
      try {
        const r = await api.dbBackup.restoreRun({ token: scan.token, database: db, createDb: !orig, stopOnError: stop.checked, jobId: rid });
        p2.close();
        D.resultModal(r.errors.length ? 'Pemulihan selesai dengan galat' : 'Pemulihan selesai', [['Database', r.database], ['Perintah berhasil', D.fmtNum(r.executed)], ['Dilewati', r.skipped], ['Galat', r.errors.length]], r.errors.slice(0, 5).map((x) => `#${x.index}: ${x.message}\n${x.sample}`), !!r.errors.length);
      } catch (e) {
        p2.close();
        D.resultModal('Pemulihan gagal', [['Penyebab', errMsg(e)]], ['Perintah sebelumnya mungkin sudah dijalankan (DDL tidak bisa di-rollback). Pulihkan ke database baru untuk mengulang dengan bersih.'], true);
      }
    }
  }

  async function editDialog(P, conns, existing) {
    const j = existing || { name: '', connId: conns[0] && conns[0].id, database: conns[0] ? conns[0].database : '', folder: '', freq: 'daily', time: '02:00', weekday: 1, keep: 7, gzip: true, includeData: true, enabled: true };
    const name = h('input', { type: 'text', value: j.name, placeholder: 'mis. Toko harian', maxlength: '60' });
    const conn = h('select', {}, conns.map((c) => h('option', { value: c.id, selected: c.id === j.connId }, c.name + (c.database ? ` (${c.database})` : ''))));
    const db = h('input', { type: 'text', value: j.database, placeholder: 'nama database' });
    conn.addEventListener('change', () => { const c = conns.find((x) => x.id === conn.value); if (c && c.database && !existing) db.value = c.database; });
    const folder = h('input', { type: 'text', value: j.folder, placeholder: 'Pilih folder di komputer ini', style: { flex: 1 } });
    const pick = h('button', { class: 'btn small', type: 'button', onclick: async () => { try { const f = await api.dbBackup.pickFolder(); if (f) folder.value = f; } catch (e) { toast(errMsg(e), 'err'); } } }, icon('folder'), 'Pilih…');
    const freq = h('select', {}, [['daily', 'Setiap hari'], ['weekly', 'Setiap minggu'], ['hourly', 'Setiap jam']].map(([v, l]) => h('option', { value: v, selected: v === j.freq }, l)));
    const time = h('input', { type: 'time', value: j.time });
    const wd = h('select', {}, DAYS.map((d, i) => h('option', { value: String(i), selected: i === j.weekday }, d)));
    const keep = h('input', { type: 'number', min: '1', max: '365', value: String(j.keep), style: { width: '80px' } });
    const gz = h('input', { type: 'checkbox', checked: j.gzip });
    const data = h('input', { type: 'checkbox', checked: j.includeData });
    const timeLabel = h('span', { class: 'sub' }, '');
    const sync = () => { wd.hidden = freq.value !== 'weekly'; timeLabel.textContent = freq.value === 'hourly' ? 'pada menit (jam diabaikan):' : 'pukul'; };
    freq.addEventListener('change', sync); sync();
    const body = h('div', {},
      field('Nama jadwal', name),
      field('Koneksi database', conn, conns.length ? 'Koneksi harus menyimpan password agar bisa berjalan otomatis.' : 'Belum ada koneksi database untuk host ini. Buat di panel Database.'),
      field('Database', db),
      field('Folder tujuan (di komputer ini)', h('div', { style: { display: 'flex', gap: '6px' } }, folder, pick)),
      field('Kapan', h('div', { class: 'db-bar', style: { padding: 0 } }, freq, wd, timeLabel, time)),
      h('div', { class: 'db-bar', style: { padding: 0, gap: '14px' } }, h('label', { class: 'check' }, 'Simpan', keep, 'cadangan terakhir'), h('label', { class: 'check' }, gz, 'Kompres (.gz)'), h('label', { class: 'check' }, data, 'Sertakan data')),
      h('div', { class: 'hint' }, 'Berjalan selama Abux terbuka. Jadwal yang terlewat karena Abux tertutup dijalankan satu kali saat Abux dibuka lagi.'));
    return new Promise((resolve) => {
      modal({
        title: existing ? 'Ubah jadwal cadangan' : 'Jadwal cadangan baru', body, width: '560px', onClose: (r) => resolve(!!r),
        buttons: [{ label: 'Batal' }, {
          label: 'Simpan', kind: 'primary', value: true,
          onClick: async () => {
            await api.dbBackup.save({ id: existing && existing.id, name: name.value, connId: conn.value, database: db.value, folder: folder.value, freq: freq.value, time: time.value, weekday: Number(wd.value), keep: Number(keep.value), gzip: gz.checked, includeData: data.checked, enabled: j.enabled });
          },
        }],
      });
    });
  }

  function paint(body, P) {
    const list = h('div', { class: 'bk-list' });
    let conns = [];
    async function load() {
      try {
        conns = (await api.db.conns()).filter((c) => c.hostId === P.host.id);
        const jobs = (await api.dbBackup.list()).filter((j) => j.hostId === P.host.id || conns.some((c) => c.id === j.connId));
        render(jobs);
      } catch (e) { list.replaceChildren(h('div', { class: 'db-note err' }, errMsg(e))); }
    }
    reload = () => { if (body.isConnected) load(); else reload = null; };

    function render(jobs) {
      if (!jobs.length) { list.replaceChildren(h('div', { class: 'empty' }, h('b', {}, 'Belum ada jadwal cadangan'), 'Buat jadwal agar database dicadangkan otomatis ke komputer ini, lengkap dengan verifikasi dan pembersihan cadangan lama.')); return; }
      list.replaceChildren(...jobs.map((j) => {
        const r = j.lastResult;
        const status = j.running ? h('span', { class: 'badge' }, 'berjalan…')
          : !r ? h('span', { class: 'sub' }, 'Belum pernah dijalankan')
            : r.ok ? h('span', { class: 'bk-ok' }, `✓ ${when(r.at)} · ${fmtSize(r.size)} · ${(r.ms / 1000).toFixed(1)} dtk`)
              : h('span', { class: 'bk-bad' }, `✕ ${when(r.at)} · ${r.error}`);
        const files = h('div', { class: 'bk-files', hidden: true });
        const toggle = h('input', { type: 'checkbox', checked: j.enabled, title: 'Aktif/nonaktif', onchange: async (e) => { try { await api.dbBackup.save({ ...j, enabled: e.target.checked }); load(); } catch (er) { toast(errMsg(er), 'err'); e.target.checked = !e.target.checked; } } });
        return h('div', { class: 'bk-card' + (j.enabled ? '' : ' off') },
          h('div', { class: 'bk-top' }, toggle, h('b', {}, j.name), h('span', { class: 'badge' }, j.database), h('span', { class: 'grow' }),
            h('button', { class: 'btn small', disabled: j.running, onclick: async () => { try { await api.dbBackup.run(j.id); toast('Cadangan dimulai…'); load(); } catch (e) { toast(errMsg(e), 'err'); } } }, icon('play'), 'Jalankan sekarang'),
            h('button', { class: 'btn small', onclick: async () => { if (await editDialog(P, conns, j)) load(); } }, icon('edit'), 'Ubah'),
            h('button', { class: 'btn small danger', disabled: j.running, onclick: async () => { if (!(await confirmDialog({ title: 'Hapus jadwal?', message: `Jadwal "${j.name}" dihapus. Berkas cadangan yang sudah ada di komputer ini TIDAK dihapus.`, confirmLabel: 'Hapus', danger: true }))) return; try { await api.dbBackup.remove(j.id); load(); } catch (e) { toast(errMsg(e), 'err'); } } }, icon('trash'))),
          h('div', { class: 'sub' }, `${j.schedule} · simpan ${j.keep} terakhir${j.gzip ? ' · .gz' : ''}${j.includeData ? '' : ' · tanpa data'} · koneksi: ${j.connName || '(dihapus)'}`),
          h('div', { class: 'sub mono', style: { wordBreak: 'break-all' } }, j.folder),
          h('div', { class: 'bk-row' }, status, h('span', { class: 'grow' }), j.enabled && j.next ? h('span', { class: 'sub' }, 'Berikutnya: ' + when(j.next)) : h('span', { class: 'sub' }, 'Nonaktif')),
          h('div', {}, h('button', { class: 'btn small', onclick: async () => { files.hidden = !files.hidden; if (files.hidden) return; try { const fl = await api.dbBackup.files(j.id); files.replaceChildren(...(fl.length ? fl.map((f) => h('div', { class: 'bk-file' }, h('span', { class: 'mono grow' }, f.name), h('span', { class: 'sub' }, fmtSize(f.size)), h('button', { class: 'btn small', onclick: () => api.dbBackup.reveal({ id: j.id, name: f.name }).catch((e) => toast(errMsg(e), 'err')) }, icon('folder'), 'Tampilkan'), h('button', { class: 'btn small', disabled: j.running, onclick: () => restoreDialog(j, f) }, icon('refresh'), 'Pulihkan…'))) : [h('div', { class: 'sub' }, 'Belum ada berkas.')])); } catch (e) { files.replaceChildren(h('div', { class: 'db-note err' }, errMsg(e))); } } }, icon('files'), `Berkas (${j.fileCount})`)),
          files);
      }));
    }

    body.append(
      h('div', { class: 'srv-bar' }, h('b', {}, 'Cadangan database terjadwal'), h('span', { class: 'grow' }),
        h('button', { class: 'btn primary', onclick: async () => { if (!conns.length) { toast('Buat koneksi database untuk host ini dulu (panel Database).', 'err'); return; } if (await editDialog(P, conns, null)) load(); } }, icon('plus'), 'Jadwal baru')),
      h('div', { class: 'db-note' }, 'Abux mengekspor database lewat terowongan SSH ke folder di komputer ini, memverifikasi berkasnya (gzip utuh dan penanda akhir), lalu menghapus cadangan terlama melebihi jumlah yang disimpan. Syarat: Abux terbuka, host key server sudah dikenal (pernah tersambung sekali), serta password host dan database tersimpan. Gagal atau berhasil, Anda mendapat notifikasi desktop (kategori "Ekspor/impor database").'),
      list);
    load();
  }

  window.SrvTabs = window.SrvTabs || {};
  window.SrvTabs.backup = { label: 'Cadangan DB', paint };
})();
