'use strict';

/* Dashboard semua server: status ringkas tiap host (CPU, RAM, disk, beban, pembaruan) dalam satu layar. */
(() => {
  const { h, icon, toast } = window.UI;
  const api = window.api;
  const App = window.AbuxApp;
  const errMsg = (e) => (e && e.message ? e.message : String(e));
  const S = { pane: null, data: [], loading: false, timer: null, listed: false };
  const LABEL = { ok: 'Sehat', warn: 'Perhatian', crit: 'Kritis', offline: 'Tidak terjangkau', nocred: 'Butuh kredensial', unverified: 'Host key belum dikenal', error: 'Galat' };
  const DOT = { ok: 'connected', warn: 'amber', crit: 'closed', offline: 'closed', error: 'closed', nocred: 'idle', unverified: 'idle' };
  const RANK = { crit: 0, error: 1, offline: 2, warn: 3, nocred: 4, unverified: 5, ok: 6 };
  const hostOf = (id) => App.state.hosts.find((x) => x.id === id);

  function fmtBytes(n) { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let v = n; while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; } return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${u[i]}`; }
  function fmtUptime(sec) { const d = Math.floor(sec / 86400); const hh = Math.floor((sec % 86400) / 3600); const m = Math.floor((sec % 3600) / 60); return d ? `${d} hari ${hh} jam` : hh ? `${hh} jam ${m} mnt` : `${m} mnt`; }
  const ago = (t) => { const s = Math.max(0, Math.round((Date.now() - t) / 1000)); return s < 60 ? 'baru saja' : s < 3600 ? `${Math.floor(s / 60)} mnt lalu` : `${Math.floor(s / 3600)} jam lalu`; };

  function meter(label, pct, text) {
    const cls = pct >= 95 ? ' m-crit' : pct >= 85 ? ' m-warn' : '';
    return h('div', { class: 'fl-meter' + cls }, h('div', { class: 'fl-meter-top' }, h('span', {}, label), h('span', { class: 'sub' }, text)), h('div', { class: 'bar' }, h('i', { style: { width: Math.min(100, Math.max(0, pct)) + '%' } })));
  }

  function card(item) {
    const { host, result: r } = item;
    const st = r ? r.status : null;
    const s = r && r.snapshot;
    const open = () => { const x = hostOf(host.id); if (x) { App.setView('server'); window.Srv.openHost(x); } };
    const head = h('div', { class: 'fl-head' }, h('i', { class: 'dot ' + (DOT[st] || 'idle') }), h('b', { class: 'grow' }, host.name),
      h('span', { class: 'badge st-' + (st || 'none') }, st ? LABEL[st] : 'Belum diperiksa'));
    const sub = h('div', { class: 'sub mono' }, host.hostname + (s && s.os ? ' · ' + s.os : ''));
    const parts = [head, sub];
    if (s) {
      if (s.cpu != null) parts.push(meter('CPU', s.cpu, s.cpu + '%' + (s.cores ? ` · ${s.cores} core` : '')));
      if (s.mem) { const used = Math.round((1 - s.mem.available / s.mem.total) * 100); parts.push(meter('RAM', used, `${fmtBytes(s.mem.total - s.mem.available)} / ${fmtBytes(s.mem.total)}`)); }
      if (s.disk) parts.push(meter('Disk /', s.disk.pct, `${fmtBytes(s.disk.used)} / ${fmtBytes(s.disk.total)}`));
      parts.push(h('div', { class: 'fl-facts sub' }, [s.load ? `Beban ${s.load[0].toFixed(2)}` : null, s.uptime != null ? 'Aktif ' + fmtUptime(s.uptime) : null].filter(Boolean).join(' · ')));
      const chips = r.reasons.map((x) => h('span', { class: 'fl-chip c-' + x.level }, x.text));
      if (chips.length) parts.push(h('div', { class: 'chips' }, chips));
    } else if (r && r.error) {
      parts.push(h('div', { class: 'db-note' + (st === 'nocred' || st === 'unverified' ? '' : ' err'), style: { margin: 0 } }, r.error));
      if (st === 'unverified') parts.push(h('button', { class: 'btn small', onclick: async (e) => { e.stopPropagation(); try { await window.Deploy.ensureSession(hostOf(host.id)); toast('Tersambung. Host key tersimpan; periksa ulang.', 'ok'); refresh([host.id]); } catch (er) { toast(errMsg(er), 'err'); } } }, icon('terminal'), 'Sambungkan untuk memverifikasi'));
    }
    if (r) parts.push(h('div', { class: 'sub fl-time' }, 'Diperiksa ' + ago(r.at)));
    return h('div', { class: 'fl-card st-' + (st || 'none'), tabindex: '0', role: 'button', title: 'Buka panel server', onclick: open, onkeydown: (e) => { if (e.key === 'Enter') open(); } }, ...parts);
  }

  function render() {
    const P = S.pane; if (!P) return;
    const sorted = [...S.data].sort((a, b) => (RANK[a.result ? a.result.status : 'unverified'] ?? 9) - (RANK[b.result ? b.result.status : 'unverified'] ?? 9) || a.host.name.localeCompare(b.host.name));
    const count = (f) => S.data.filter((x) => x.result && f(x.result.status)).length;
    const bad = count((s) => s === 'crit' || s === 'error' || s === 'offline'); const warn = count((s) => s === 'warn'); const ok = count((s) => s === 'ok'); const other = count((s) => s === 'nocred' || s === 'unverified');
    P.sum.replaceChildren(...[
      h('span', { class: 'fl-sum s-ok' }, `${ok} sehat`), h('span', { class: 'fl-sum s-warn' }, `${warn} perhatian`), h('span', { class: 'fl-sum s-crit' }, `${bad} bermasalah`), other ? h('span', { class: 'fl-sum' }, `${other} belum bisa dipantau`) : null].filter(Boolean));
    P.grid.replaceChildren(...(sorted.length ? sorted.map(card) : [h('div', { class: 'empty' }, h('b', {}, 'Belum ada host'), 'Tambahkan host di panel Host.')]));
    P.btn.disabled = S.loading; P.btn.lastChild.textContent = S.loading ? 'Memeriksa…' : 'Periksa semua';
  }

  async function refresh(ids) {
    if (S.loading) return;
    S.loading = true; render();
    try { S.data = await api.fleet.refresh({ ids }); } catch (e) { toast(errMsg(e), 'err'); }
    S.loading = false; render();
    refreshSidebarDots();
  }

  if (api.fleet && api.fleet.onEvent) api.fleet.onEvent(({ hostId, result }) => {
    const it = S.data.find((x) => x.host.id === hostId); if (it) { it.result = result; render(); }
  });

  function unmount() { if (S.timer) clearInterval(S.timer); S.timer = null; if (S.pane) { S.pane.el.remove(); S.pane = null; } }

  async function open() {
    unmount();
    const sum = h('div', { class: 'fl-sumbar' });
    const grid = h('div', { class: 'fl-grid' });
    const btn = h('button', { class: 'btn primary', onclick: () => refresh() }, icon('refresh'), h('span', {}, 'Periksa semua'));
    const el = h('section', { id: 'fleet-pane', class: 'db-pane', 'aria-label': 'Dashboard semua server' },
      h('header', { class: 'db-head' }, h('button', { class: 'btn small', onclick: unmount }, '← Terminal'), h('div', { class: 'db-title' }, icon('grid'), h('b', {}, 'Dashboard semua server')), h('div', { class: 'grow' }), btn),
      h('div', { class: 'srv-body' }, h('div', { class: 'db-note' }, 'Abux menyambung ke tiap host di latar belakang (hanya yang host key-nya sudah dikenal dan kredensialnya tersimpan), menjalankan pemeriksaan hanya-baca, lalu menutup sambungan. Klik kartu untuk membuka panel server. Diperbarui otomatis tiap 5 menit selama dashboard terbuka.'), sum, grid));
    document.getElementById('main').append(el);
    S.pane = { el, sum, grid, btn };
    try { S.data = await api.fleet.list(); } catch (e) { toast(errMsg(e), 'err'); }
    render();
    const stale = S.data.some((x) => !x.result || Date.now() - x.result.at > 120000);
    if (stale) refresh();
    S.timer = setInterval(() => { if (S.pane && S.pane.el.isConnected) refresh(); else unmount(); }, 300000);
  }

  function refreshSidebarDots() { const b = document.getElementById('side-body'); if (b && App.state.view === 'fleet') { b.replaceChildren(); renderSidebar(b); } }

  function renderSidebar(body) {
    body.append(h('div', { class: 'db-note', style: { margin: '8px 10px' } }, 'Lihat kesehatan semua server sekaligus: CPU, RAM, disk, beban, pembaruan tertunda, dan service yang gagal.'),
      h('div', { style: { padding: '0 10px 8px' } }, h('button', { class: 'btn primary', onclick: open }, icon('grid'), 'Buka dashboard')));
    const q = App.state.filter.toLowerCase();
    for (const x of S.data.filter((y) => !q || y.host.name.toLowerCase().includes(q))) {
      const st = x.result ? x.result.status : null;
      body.append(h('div', { class: 'item', tabindex: '0', role: 'button', onclick: open, onkeydown: (e) => { if (e.key === 'Enter') open(); } },
        h('i', { class: 'dot ' + (DOT[st] || 'idle'), style: { marginRight: '8px' } }), h('div', { class: 'grow' }, h('div', { class: 'title' }, x.host.name), h('div', { class: 'sub' }, st ? LABEL[st] : 'Belum diperiksa'))));
    }
    if (!S.listed) { S.listed = true; api.fleet.list().then((d) => { S.data = d; if (App.state.view === 'fleet') refreshSidebarDots(); }).catch(() => {}); }
  }

  window.Fleet = { renderSidebar, open, unmount };
})();
