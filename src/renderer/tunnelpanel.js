'use strict';

/* Tab "Terowongan": port-forward lokal (127.0.0.1:port → alamat:port di sisi server) yang tersimpan per server. */
(() => {
  const { h, icon, toast, field, modal, confirmDialog, fmtSize } = window.UI;
  const api = window.api;
  const errMsg = (e) => (e && e.message ? e.message : String(e));
  const PRESETS = [['MySQL / MariaDB', 3306], ['PostgreSQL', 5432], ['Redis', 6379], ['MongoDB', 27017], ['Web (HTTP)', 80], ['Kustom', 0]];
  let reload = null;
  if (api.tunnels && api.tunnels.onEvent) api.tunnels.onEvent(() => { if (reload) reload(); });

  function editDialog(P, existing, done) {
    const t = existing || { name: '', localPort: 13306, remoteHost: '127.0.0.1', remotePort: 3306 };
    const name = h('input', { type: 'text', value: t.name, placeholder: 'mis. MySQL produksi', maxlength: '60' });
    const preset = h('select', {}, PRESETS.map(([l, p]) => h('option', { value: p, selected: p === t.remotePort }, p ? `${l} (${p})` : l)));
    const lp = h('input', { type: 'number', class: 'mono', min: '1024', max: '65535', value: String(t.localPort) });
    const rh = h('input', { type: 'text', class: 'mono', value: t.remoteHost });
    const rp = h('input', { type: 'number', class: 'mono', min: '1', max: '65535', value: String(t.remotePort) });
    preset.addEventListener('change', () => { const v = Number(preset.value); if (v) { rp.value = String(v); if (!existing) lp.value = String(10000 + v); } });
    modal({
      title: existing ? 'Ubah terowongan' : 'Terowongan baru', subtitle: P.host.name, width: 520,
      body: h('div', {}, h('div', { class: 'db-note' }, 'Program di komputer ini (mis. DBeaver, browser) menyambung ke 127.0.0.1:port lokal, lalu Abux meneruskannya lewat SSH ke alamat tujuan seperti dilihat dari server. Port hanya dibuka di komputer ini.'),
        field('Nama', name), field('Layanan tujuan', preset), field('Port lokal (127.0.0.1)', lp), field('Alamat tujuan (dari sisi server)', rh), field('Port tujuan', rp)),
      buttons: [{ label: 'Batal' }, { label: 'Simpan', kind: 'primary', onClick: async () => {
        await api.tunnels.save({ id: existing && existing.id, hostId: P.host.id, name: name.value, localPort: Number(lp.value), remoteHost: rh.value, remotePort: Number(rp.value) });
        done();
      } }],
    });
  }

  function paint(body, P) {
    const list = h('div', { class: 'tn-list' });
    async function load() {
      try {
        const items = await api.tunnels.list({ hostId: P.host.id });
        list.replaceChildren(...(items.length ? items.map(row) : [h('div', { class: 'db-note' }, 'Belum ada terowongan. Klik "Tambah" untuk membuat, mis. agar DBeaver di komputer ini bisa mengakses MySQL server.')]));
      } catch (e) { list.replaceChildren(h('div', { class: 'db-note err' }, errMsg(e))); }
    }
    function row(t) {
      const toggle = h('button', { class: 'btn small' + (t.running ? ' danger' : ' primary'), onclick: async () => {
        try { if (t.running) await api.tunnels.stop({ id: t.id }); else await api.tunnels.start({ id: t.id, sessionId: P.sess.id }); } catch (e) { toast(errMsg(e), 'err'); }
        load();
      } }, t.running ? 'Hentikan' : 'Mulai');
      return h('div', { class: 'tn-row' },
        h('i', { class: 'dot ' + (t.running ? 'connected' : 'idle') }),
        h('div', { class: 'grow' }, h('b', {}, t.name),
          h('div', { class: 'sub mono' }, `127.0.0.1:${t.localPort}  →  ${t.remoteHost}:${t.remotePort}`),
          t.running ? h('div', { class: 'sub' }, `${t.open} koneksi terbuka · ${t.conns} total · ${fmtSize ? fmtSize(t.bytes) : t.bytes + ' B'}`) : null),
        t.running ? h('button', { class: 'btn small', title: 'Salin alamat lokal', onclick: () => { navigator.clipboard.writeText(`127.0.0.1:${t.localPort}`).then(() => toast('Alamat disalin.')).catch(() => {}); } }, icon('copy'), 'Salin') : null,
        toggle,
        h('button', { class: 'btn small', disabled: t.running, title: t.running ? 'Hentikan dulu' : 'Ubah', onclick: () => editDialog(P, t, load) }, icon('edit')),
        h('button', { class: 'btn small danger', onclick: async () => { if (!(await confirmDialog({ title: 'Hapus terowongan?', message: `"${t.name}" dihapus${t.running ? ' dan dihentikan' : ''}.`, confirmLabel: 'Hapus', danger: true }))) return; try { await api.tunnels.remove({ id: t.id }); } catch (e) { toast(errMsg(e), 'err'); } load(); } }, icon('trash')));
    }
    reload = load;
    body.append(
      h('div', { class: 'srv-bar' }, h('b', {}, 'Terowongan port'), h('span', { class: 'grow' }), h('button', { class: 'btn small primary', onclick: () => editDialog(P, null, load) }, icon('plus'), 'Tambah')),
      h('div', { class: 'db-note' }, 'Terowongan berjalan selama sesi SSH server ini terbuka dan otomatis berhenti saat sesi putus atau Abux ditutup.'),
      list);
    load();
  }

  window.SrvTabs = window.SrvTabs || {};
  window.SrvTabs.tunnel = { label: 'Terowongan', paint };
})();
