'use strict';

/* Tab "Jadwal": kelola crontab pengguna di server dengan editor jadwal yang dijelaskan dalam bahasa biasa. */
(() => {
  const { h, icon, toast, field, modal, confirmDialog } = window.UI;
  const api = window.api;
  const C = window.CronUtil;
  const errMsg = (e) => (e && e.message ? e.message : String(e));
  const PRESETS = [
    ['Setiap menit', '* * * * *'], ['Setiap 5 menit', '*/5 * * * *'], ['Setiap jam', '0 * * * *'], ['Setiap hari pukul 02:00', '0 2 * * *'],
    ['Senin–Jumat pukul 08:00', '0 8 * * 1-5'], ['Setiap Minggu pukul 03:00', '0 3 * * 0'], ['Tanggal 1 tiap bulan', '0 0 1 * *'], ['Saat server menyala', '@reboot'],
  ];
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const DAY = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
  const pad = (n) => String(n).padStart(2, '0');
  const fmt = (d) => `${DAY[d.getUTCDay()]}, ${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;

  function nextText(expr, serverNow, tz) {
    try {
      const from = serverNow ? new Date(serverNow + 'Z') : new Date();
      const n = C.nextRuns(expr, from, 1)[0];
      return n ? `${fmt(n)}${tz ? ' ' + tz : ''}` : (expr.trim() === '@reboot' ? 'saat server menyala' : '–');
    } catch (_) { return '–'; }
  }

  function jobDialog(S, existing) {
    const expr = h('input', { type: 'text', class: 'mono', value: existing ? existing.expr : '0 2 * * *', spellcheck: 'false', style: { width: '100%' } });
    const cmd = h('textarea', { rows: '3', class: 'mono', spellcheck: 'false', placeholder: 'mis. /usr/bin/php /var/www/app/artisan schedule:run >> /dev/null 2>&1' }, existing ? existing.command : '');
    const preset = h('select', {}, h('option', { value: '' }, 'Contoh jadwal…'), PRESETS.map(([l, v]) => h('option', { value: v }, l)));
    const desc = h('div', { class: 'cron-desc' });
    const nexts = h('div', { class: 'sub' });
    const upd = () => {
      const e = expr.value.trim(); const err = C.validateExpr(e);
      desc.className = 'cron-desc' + (err ? ' bad' : '');
      desc.textContent = err ? err : C.describe(e);
      nexts.textContent = err ? '' : (e === '@reboot' ? '' : 'Berikutnya (waktu server): ' + C.nextRuns(e, S.serverNow ? new Date(S.serverNow + 'Z') : new Date(), 3).map(fmt).join(' · '));
    };
    expr.addEventListener('input', upd); preset.addEventListener('change', () => { if (preset.value) { expr.value = preset.value; upd(); } }); upd();
    const body = h('div', {},
      field('Jadwal (menit jam tanggal bulan hari)', h('div', {}, expr, h('div', { class: 'db-bar', style: { padding: '6px 0 0' } }, preset)), 'Contoh: */5 * * * * = setiap 5 menit. Angka hari: 0/7 = Minggu.'),
      desc, nexts,
      field('Perintah', cmd, 'Dijalankan oleh cron dengan shell sederhana: pakai path lengkap dan arahkan keluaran (>> log 2>&1) agar tidak dikirim lewat email.'));
    return new Promise((resolve) => {
      modal({
        title: existing ? 'Ubah pekerjaan cron' : 'Pekerjaan cron baru', body, width: '580px', onClose: (r) => resolve(r || null),
        buttons: [{ label: 'Batal' }, {
          label: 'Terapkan', kind: 'primary',
          onClick: async (m) => {
            const j = { type: 'job', enabled: existing ? existing.enabled : true, expr: expr.value.trim(), command: cmd.value.replace(/\r?\n/g, ' ').trim() };
            const err = C.validateJob(j);
            if (err) { m.setError(err); return false; }
            m.close(j); return false;
          },
        }],
      });
    });
  }

  function paint(body, P) {
    const S = { entries: [], hash: '', serverNow: '', tz: '', dirty: false, saving: false };
    const list = h('div', { class: 'cron-list' });
    const saveBtn = h('button', { class: 'btn primary', hidden: true }, icon('upload'), 'Simpan ke server');
    const undoBtn = h('button', { class: 'btn', hidden: true }, 'Batalkan perubahan');
    const note = h('div');
    const raw = h('pre', { class: 'mono cron-raw', hidden: true });

    function mark() { S.dirty = true; saveBtn.hidden = undoBtn.hidden = false; render(); }

    async function load() {
      try {
        const r = await api.cron.read({ sessionId: P.sess.id });
        Object.assign(S, { entries: r.entries, hash: r.hash, serverNow: r.serverNow, tz: r.tz, dirty: false });
        saveBtn.hidden = undoBtn.hidden = true; note.replaceChildren(); render();
      } catch (e) { list.replaceChildren(h('div', { class: 'db-note err' }, errMsg(e))); }
    }

    function render() {
      const jobs = S.entries.map((e, i) => [e, i]).filter(([e]) => e.type === 'job');
      const bad = S.entries.map((e, i) => [e, i]).filter(([e]) => e.type === 'invalid');
      const others = S.entries.filter((e) => e.type === 'raw' && e.raw.trim());
      const rows = jobs.map(([e, i]) => h('div', { class: 'cron-row' + (e.enabled ? '' : ' off') },
        h('input', { type: 'checkbox', checked: e.enabled, title: e.enabled ? 'Nonaktifkan (disimpan sebagai komentar)' : 'Aktifkan', onchange: (ev) => { e.enabled = ev.target.checked; mark(); } }),
        h('div', { class: 'grow' },
          h('div', {}, h('b', {}, C.describe(e.expr)), ' ', h('span', { class: 'mono sub' }, e.expr)),
          h('div', { class: 'mono cron-cmd' }, e.command),
          e.enabled ? h('div', { class: 'sub' }, 'Berikutnya: ' + nextText(e.expr, S.serverNow, S.tz)) : h('div', { class: 'sub' }, 'Nonaktif')),
        h('button', { class: 'btn small', onclick: async () => { const r = await jobDialog(S, e); if (r) { S.entries[i] = r; mark(); } } }, icon('edit'), 'Ubah'),
        h('button', { class: 'btn small danger', onclick: async () => { if (!(await confirmDialog({ title: 'Hapus pekerjaan?', message: e.command, confirmLabel: 'Hapus', danger: true }))) return; S.entries.splice(i, 1); mark(); } }, icon('trash'))));
      const warn = bad.map(([e, i]) => h('div', { class: 'cron-row bad' }, h('div', { class: 'grow' }, h('div', { class: 'mono cron-cmd' }, e.raw), h('div', { class: 'sub' }, 'Baris tidak valid: ' + e.error + ' (tidak bisa disimpan sampai diperbaiki atau dihapus)')), h('button', { class: 'btn small danger', onclick: () => { S.entries.splice(i, 1); mark(); } }, icon('trash'))));
      list.replaceChildren(...[...(rows.length || warn.length ? [...rows, ...warn] : [h('div', { class: 'empty' }, h('b', {}, 'Belum ada pekerjaan cron'), 'Tambahkan pekerjaan terjadwal, misalnya Laravel schedule:run tiap menit atau skrip cadangan tiap malam.')]),
        others.length ? h('details', { class: 'cron-others' }, h('summary', {}, `Baris lain (${others.length}): variabel dan komentar, dipertahankan apa adanya`), h('pre', { class: 'mono' }, others.map((o) => o.raw).join('\n'))) : null].filter(Boolean));
      raw.textContent = C.serialize(S.entries);
    }

    saveBtn.onclick = async () => {
      if (S.saving) return;
      const text = C.serialize(S.entries);
      if (!(await confirmDialog({ title: 'Simpan crontab ke server?', message: 'Crontab saat ini dicadangkan lebih dulu ke ~/.abux-crontab-bak/ di server (10 terakhir disimpan). Perubahan berlaku segera.', confirmLabel: 'Simpan' }))) return;
      S.saving = true; saveBtn.disabled = true;
      let saved = false;
      try { await api.cron.save({ sessionId: P.sess.id, text, expectedHash: S.hash }); saved = true; }
      catch (e) { note.replaceChildren(h('div', { class: 'db-note err' }, errMsg(e), e.code === 'CONFLICT' ? [' ', h('button', { class: 'btn small', onclick: load }, 'Muat ulang (buang perubahan saya)')] : null)); }
      S.saving = false; saveBtn.disabled = false;
      if (saved) { await load(); toast('Crontab disimpan.', 'ok'); }
    };
    undoBtn.onclick = load;

    body.append(
      h('div', { class: 'srv-bar' }, h('b', {}, 'Jadwal (cron)'), h('span', { class: 'sub' }, 'crontab pengguna ' + P.host.username), h('span', { class: 'grow' }),
        h('button', { class: 'btn small', onclick: () => { raw.hidden = !raw.hidden; } }, 'Teks mentah'),
        h('button', { class: 'btn small', onclick: load }, icon('refresh'), 'Muat ulang'),
        h('button', { class: 'btn', onclick: async () => { const r = await jobDialog(S, null); if (r) { S.entries.push(r); mark(); } } }, icon('plus'), 'Pekerjaan baru'), undoBtn, saveBtn),
      h('div', { class: 'db-note' }, 'Mengelola crontab milik pengguna yang dipakai untuk login (bukan /etc/cron.d atau crontab root). Waktu mengikuti jam server. Pekerjaan yang dinonaktifkan disimpan sebagai komentar "#abux-off" sehingga bisa dihidupkan lagi. Perubahan baru dikirim saat Anda menekan "Simpan ke server".'),
      note, list, raw);
    load();
  }

  window.SrvTabs = window.SrvTabs || {};
  window.SrvTabs.cron = { label: 'Jadwal', paint };
})();
