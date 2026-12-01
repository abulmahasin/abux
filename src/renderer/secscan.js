'use strict';

/* Tab "Keamanan": pemindaian hanya-baca (SSH, port, firewall, pembaruan, akun, log, izin berkas). */
(() => {
  const { h, icon, toast } = window.UI;
  const api = window.api;
  const errMsg = (e) => (e && e.message ? e.message : String(e));
  const last = new Map(); // hostId -> hasil terakhir (selama aplikasi terbuka)
  const SEV = { critical: ['KRITIS', 'sev-critical'], high: ['TINGGI', 'sev-high'], medium: ['SEDANG', 'sev-medium'], low: ['RENDAH', 'sev-low'], info: ['INFO', 'sev-info'], ok: ['OK', 'sev-ok'] };

  function paint(body, P) {
    const out = h('div', { class: 'scan-out' });
    const btn = h('button', { class: 'btn primary', onclick: scan }, icon('search'), 'Pindai sekarang');
    const exp = h('button', { class: 'btn', hidden: true, onclick: exportReport }, icon('download'), 'Simpan laporan (.md)');
    let res = null;

    function show(r) {
      res = r; exp.hidden = false;
      const color = r.score >= 90 ? 'var(--ok)' : r.score >= 70 ? '#facc15' : r.score >= 50 ? '#f59e0b' : '#ef4444';
      const chips = ['critical', 'high', 'medium', 'low', 'info', 'ok'].filter((k) => r.counts[k]).map((k) => h('span', { class: 'scan-chip ' + SEV[k][1] }, `${r.counts[k]} ${SEV[k][0].toLowerCase()}`));
      const items = r.findings.map((f) => h('details', { class: 'scan-f ' + SEV[f.severity][1], open: f.severity === 'critical' || f.severity === 'high' },
        h('summary', {}, h('span', { class: 'scan-sev' }, SEV[f.severity][0]), ' ', f.title),
        f.detail ? h('pre', { class: 'scan-d mono' }, f.detail) : null,
        f.fix ? h('div', { class: 'scan-fix' }, h('b', {}, 'Saran: '), f.fix) : null));
      out.replaceChildren(
        h('div', { class: 'scan-head' }, h('div', { class: 'scan-score', style: { borderColor: color, color } }, h('div', { class: 'big' }, String(r.score)), h('div', { class: 'sub' }, r.label)),
          h('div', { class: 'grow' }, h('div', { class: 'chips' }, chips), h('div', { class: 'sub', style: { marginTop: '6px' } }, [r.facts.os, r.facts.kernel && 'kernel ' + r.facts.kernel, 'dipindai sebagai ' + (r.facts.user || '?'), r.sudo ? 'dengan sudo' : 'tanpa sudo', 'SSH: ' + r.facts.sshSource].filter(Boolean).join(' · ')),
            h('div', { class: 'sub' }, 'Port publik: ' + ((r.facts.publicPorts || []).join(', ') || '(tidak ada)') + ' · ' + new Date(r.checkedAt).toLocaleString('id-ID')))),
        ...items);
    }
    async function scan() {
      btn.disabled = true; out.replaceChildren(h('div', { class: 'db-note' }, 'Memindai… (sekitar 5–20 detik; hanya membaca, tidak mengubah apa pun)'));
      try { const r = await api.scan.run({ sessionId: P.sess.id, sudo: P.sudo }); last.set(P.host.id, r); show(r); }
      catch (e) { out.replaceChildren(h('div', { class: 'db-note err' }, errMsg(e))); }
      btn.disabled = false;
    }
    async function exportReport() {
      if (!res) return;
      try { const p = await api.scan.exportReport({ result: res, hostName: P.host.name }); if (p) toast('Laporan disimpan.', 'ok'); } catch (e) { toast(errMsg(e), 'err'); }
    }
    body.append(
      h('div', { class: 'srv-bar' }, h('b', {}, 'Pemindai keamanan'), h('span', { class: 'grow' }), exp, btn),
      h('div', { class: 'db-note' }, 'Pemindaian HANYA MEMBACA: konfigurasi SSH, port yang terbuka, firewall, pembaruan tertunda, akun, log login gagal, dan izin berkas .env/folder web. Tidak memasang atau mengubah apa pun. Centang "sudo" di kanan atas agar sshd, ufw, dan /etc/shadow bisa dibaca (butuh sudo tanpa password). Skor adalah panduan, bukan jaminan keamanan.'),
      out);
    if (last.has(P.host.id)) show(last.get(P.host.id));
  }

  window.SrvTabs = window.SrvTabs || {};
  window.SrvTabs.scan = { label: 'Keamanan', paint };
})();
