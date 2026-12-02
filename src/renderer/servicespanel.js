'use strict';

/* Tab "Layanan": daftar service systemd, start/stop/restart/enable/disable, status dan log. */
(() => {
  const { h, icon, toast, modal, confirmDialog } = window.UI;
  const api = window.api;
  const errMsg = (e) => (e && e.message ? e.message : String(e));
  const PROTECTED = /^(ssh|sshd|dbus|dbus-broker|networking|network|NetworkManager|systemd-.*|getty@.*|serial-getty@.*|user@.*)\.service$/;

  async function logDialog(P, unit) {
    const out = h('pre', { class: 'log-out mono', style: { maxHeight: '55vh', minHeight: '200px', overflow: 'auto', whiteSpace: 'pre-wrap' } }, 'Memuat…');
    const lines = h('select', {}, [100, 200, 500, 1000].map((n) => h('option', { value: n, selected: n === 200 }, `${n} baris`)));
    async function load() {
      out.textContent = 'Memuat…';
      try {
        const [st, lg] = await Promise.all([api.services.status({ sessionId: P.sess.id, unit, sudo: P.sudo }), api.services.logs({ sessionId: P.sess.id, unit, lines: Number(lines.value), sudo: P.sudo })]);
        out.textContent = st.text.trim() + '\n\n── Log (journalctl) ──\n' + (lg.text.trim() || '(kosong)');
        out.scrollTop = out.scrollHeight;
      } catch (e) { out.textContent = errMsg(e); }
    }
    lines.addEventListener('change', load);
    modal({ title: unit, subtitle: 'Status dan log terbaru', width: '820px', body: h('div', {}, h('div', { class: 'db-bar', style: { padding: '0 0 8px' } }, lines, h('button', { class: 'btn small', onclick: load }, icon('refresh'), 'Muat ulang')), out), buttons: [{ label: 'Tutup' }] });
    load();
  }

  function paint(body, P) {
    const S = { items: [], q: '', only: 'all', busy: new Set() };
    const list = h('div', { class: 'svc-list' });
    const q = h('input', { type: 'search', placeholder: 'Cari service…', style: { flex: 1, maxWidth: '260px' }, oninput: (e) => { S.q = e.target.value.toLowerCase(); render(); } });
    const only = h('select', { onchange: (e) => { S.only = e.target.value; render(); } }, [['all', 'Semua'], ['active', 'Berjalan'], ['failed', 'Gagal'], ['inactive', 'Mati']].map(([v, l]) => h('option', { value: v }, l)));
    const info = h('span', { class: 'sub' });

    async function load() {
      try { S.items = await api.services.list({ sessionId: P.sess.id }); render(); }
      catch (e) { list.replaceChildren(h('div', { class: 'db-note err' }, errMsg(e))); }
    }

    async function act(u, action, label, confirm) {
      if (S.busy.has(u.unit)) return;
      if (confirm && !(await confirmDialog({ title: `${label} ${u.unit}?`, message: confirm, confirmLabel: label, danger: /stop|disable/.test(action) }))) return;
      S.busy.add(u.unit); render();
      try {
        const r = await api.services.action({ sessionId: P.sess.id, unit: u.unit, action, sudo: P.sudo });
        if (r.ok) toast(`${label} ${u.unit}: ${r.active || 'selesai'}`, 'ok');
        else toast(`${label} gagal: ${r.message || 'periksa log'}${!P.sudo && /permission|authentication|interactive/i.test(r.message) ? ' (coba centang "sudo" di kanan atas)' : ''}`, 'err');
      } catch (e) { toast(errMsg(e), 'err'); }
      S.busy.delete(u.unit); await load();
    }

    function render() {
      const items = S.items.filter((u) => (!S.q || u.unit.toLowerCase().includes(S.q) || u.description.toLowerCase().includes(S.q)) && (S.only === 'all' || u.active === S.only));
      const failed = S.items.filter((u) => u.active === 'failed').length;
      info.textContent = `${S.items.length} service · ${S.items.filter((u) => u.active === 'active').length} berjalan` + (failed ? ` · ${failed} gagal` : '');
      list.replaceChildren(...(items.length ? items.map((u) => {
        const on = u.active === 'active'; const prot = PROTECTED.test(u.unit); const busy = S.busy.has(u.unit);
        return h('div', { class: 'svc-row' + (u.active === 'failed' ? ' failed' : '') },
          h('i', { class: 'dot ' + (on ? 'connected' : u.active === 'failed' ? 'closed' : 'idle'), title: u.active + '/' + u.sub }),
          h('div', { class: 'grow' }, h('div', {}, h('b', { class: 'mono' }, u.unit), ' ', h('span', { class: 'badge' }, u.sub), u.enabled ? h('span', { class: 'badge' + (u.enabled === 'enabled' ? ' priv' : '') }, u.enabled === 'enabled' ? 'aktif saat boot' : u.enabled) : null), h('div', { class: 'sub' }, u.description)),
          h('button', { class: 'btn small', disabled: busy, onclick: () => logDialog(P, u.unit) }, icon('file'), 'Log'),
          on ? h('button', { class: 'btn small', disabled: busy, onclick: () => act(u, 'restart', 'Restart', `Layanan akan dimatikan sebentar lalu dinyalakan lagi.${prot ? '\n\nPERHATIAN: ini layanan sistem penting.' : ''}`) }, icon('refresh'), 'Restart') : h('button', { class: 'btn small', disabled: busy, onclick: () => act(u, 'start', 'Start') }, icon('play'), 'Start'),
          on && !prot ? h('button', { class: 'btn small danger', disabled: busy, onclick: () => act(u, 'stop', 'Stop', 'Layanan dihentikan sampai dinyalakan lagi.') }, icon('stop'), 'Stop') : null,
          u.enabled === 'enabled' && !prot ? h('button', { class: 'btn small', disabled: busy, title: 'Jangan jalankan otomatis saat server boot', onclick: () => act(u, 'disable', 'Nonaktifkan', 'Layanan tidak akan menyala otomatis saat server boot. Layanan yang sedang berjalan tidak dihentikan.') }, 'Nonaktifkan') : u.enabled === 'disabled' ? h('button', { class: 'btn small', disabled: busy, onclick: () => act(u, 'enable', 'Aktifkan') }, 'Aktifkan saat boot') : null);
      }) : [h('div', { class: 'empty' }, h('b', {}, 'Tidak ada service yang cocok'))]));
    }

    body.append(
      h('div', { class: 'srv-bar' }, h('b', {}, 'Layanan (systemd)'), info, h('span', { class: 'grow' }), q, only, h('button', { class: 'btn small', onclick: load }, icon('refresh'), 'Muat ulang')),
      h('div', { class: 'db-note' }, 'Untuk start/stop/restart/enable/disable pada server non-root, centang "sudo" di kanan atas (butuh sudo tanpa password). Layanan penting (SSH, jaringan, systemd-*) tidak bisa dihentikan atau dinonaktifkan dari sini supaya Anda tidak terkunci keluar.'),
      list);
    load();
  }

  window.SrvTabs = window.SrvTabs || {};
  window.SrvTabs.services = { label: 'Layanan', paint };
})();
