'use strict';

/**
 * Notifikasi desktop. Elektron Notification diinjeksi supaya bisa dites tanpa GUI.
 * Aturan: saklar utama, saklar per kategori, dan (bawaan) hanya saat jendela Abux tidak sedang aktif,
 * ditambah peredam agar kejadian beruntun yang sama tidak membanjiri.
 */
const CATEGORIES = {
  deploy: { setting: 'notifyDeploy', label: 'Deploy' },
  release: { setting: 'notifyRelease', label: 'Rilis & rollback' },
  sync: { setting: 'notifySync', label: 'Sinkronisasi folder' },
  scan: { setting: 'notifyScan', label: 'Pemindaian keamanan' },
  db: { setting: 'notifyDb', label: 'Ekspor, impor, dan cadangan database' },
  disconnect: { setting: 'notifyDisconnect', label: 'Koneksi server terputus' },
};

const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

class Notifier {
  /**
   * @param {{Notification:any, getSettings:()=>object, isFocused:()=>boolean, onClick?:()=>void, throttleMs?:number, now?:()=>number}} o
   */
  constructor({ Notification, getSettings, isFocused, onClick, throttleMs = 3000, now = Date.now }) {
    this.N = Notification; this.getSettings = getSettings; this.isFocused = isFocused; this.onClick = onClick; this.throttleMs = throttleMs; this.now = now;
    this.last = new Map(); this.live = new Set();
  }

  supported() { try { return !!this.N && (typeof this.N.isSupported !== 'function' || this.N.isSupported()); } catch (_) { return false; } }

  /** @returns {boolean} true bila notifikasi ditampilkan */
  notify(category, title, body, { key, force = false } = {}) {
    const cat = CATEGORIES[category];
    if (!cat) return false;
    const s = this.getSettings() || {};
    if (!force) {
      if (!s.notifyEnabled || !s[cat.setting]) return false;
      if (s.notifyOnlyUnfocused && this.isFocused()) return false;
    }
    if (!this.supported()) return false;
    const k = key || category + ':' + title;
    const t = this.now();
    const prev = this.last.get(k);
    if (!force && prev != null && t - prev < this.throttleMs) return false;
    this.last.set(k, t);
    if (this.last.size > 200) for (const [kk, v] of this.last) if (t - v > this.throttleMs) this.last.delete(kk);
    try {
      const n = new this.N({ title: clip(title, 80), body: clip(body, 240), silent: false });
      this.live.add(n); // cegah GC sebelum pengguna sempat mengklik
      const done = () => this.live.delete(n);
      if (typeof n.on === 'function') { n.on('click', () => { done(); if (this.onClick) this.onClick(); }); n.on('close', done); }
      n.show();
      return true;
    } catch (_) { return false; }
  }

  test() { return this.notify('deploy', 'Abux', 'Notifikasi berfungsi.', { force: true, key: 'test:' + this.now() }); }
}

/** Ubah peristiwa dari manajer menjadi notifikasi. Murni: mengembalikan null bila tidak perlu notifikasi. */
function fromEvent(channel, p) {
  if (!p) return null;
  if (channel === 'deploy:event' && p.type === 'run-end' && p.run) {
    const r = p.run;
    if (r.status === 'canceled') return null;
    const label = r.kind === 'rollback' ? 'Rollback' : 'Deploy';
    if (r.status === 'success') return { category: 'deploy', title: `${label} berhasil`, body: `${r.pipelineName} di ${r.hostName}${r.warnings ? ` (${r.warnings} peringatan)` : ''}`, key: 'deploy:' + r.id };
    const bad = (r.steps || []).find((s) => s.status === 'failed');
    return { category: 'deploy', title: `${label} GAGAL`, body: `${r.pipelineName} di ${r.hostName}${bad ? ` · langkah "${bad.name}"` : ''}`, key: 'deploy:' + r.id };
  }
  if (channel === 'release:event' && p.type === 'end' && p.run) {
    const r = p.run;
    if (r.status === 'canceled') return null;
    const what = r.kind === 'rollback' ? `Rollback ke ${r.release}` : `Rilis ${r.release}`;
    if (r.status === 'success') return { category: 'release', title: `${what} berhasil`, body: r.base, key: 'release:' + r.id };
    return { category: 'release', title: `${what} GAGAL`, body: r.autoRolledBack ? 'Rollback otomatis dijalankan; versi lama aktif.' : (r.note || r.base), key: 'release:' + r.id };
  }
  if (channel === 'sync:event' && p.type === 'end') {
    const r = p.result || {};
    if (r.canceled) return null;
    const n = (r.uploaded || 0) + (r.downloaded || 0) + (r.deletedRemote || 0) + (r.deletedLocal || 0);
    if (r.failed) return { category: 'sync', title: 'Sinkronisasi selesai dengan galat', body: `${n} berhasil, ${r.failed} gagal${p.name ? ' · ' + p.name : ''}`, key: 'sync:' + p.jobId };
    return { category: 'sync', title: 'Sinkronisasi selesai', body: `${n} berkas diproses${p.name ? ' · ' + p.name : ''}`, key: 'sync:' + p.jobId };
  }
  if (channel === 'scan:event' && p.type === 'end') {
    const c = p.counts || {};
    const bad = (c.critical || 0) + (c.high || 0);
    return { category: 'scan', title: bad ? `Pemindaian: ${bad} temuan serius` : 'Pemindaian keamanan selesai', body: `${p.hostName || 'Server'} · skor ${p.score}/100 (${p.label})`, key: 'scan:' + p.id };
  }
  if (channel === 'db:event' && (p.type === 'dump-end' || p.type === 'import-end')) {
    const kind = p.type === 'dump-end' ? 'Ekspor' : 'Impor';
    if (p.canceled) return null;
    if (p.error) return { category: 'db', title: `${kind} database GAGAL`, body: p.database || '', key: 'db:' + p.jobId };
    return { category: 'db', title: `${kind} database selesai`, body: p.database || '', key: 'db:' + p.jobId };
  }
  if (channel === 'backup:event' && p.type === 'end' && p.result) {
    const r = p.result;
    if (!r.ok) return { category: 'db', title: 'Cadangan database GAGAL', body: `${p.name}: ${r.error}`, key: 'bkp:' + p.jobId + ':' + r.at };
    const mb = r.size >= 1048576 ? (r.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(r.size / 1024)) + ' KB';
    return { category: 'db', title: 'Cadangan database selesai', body: `${p.name} · ${mb}`, key: 'bkp:' + p.jobId + ':' + r.at };
  }
  if (channel === 'ssh:closed' && p.hostName && /terputus|ditutup oleh server/i.test(p.reason || '')) {
    return { category: 'disconnect', title: 'Koneksi server terputus', body: `${p.hostName}: ${p.reason}`, key: 'disc:' + p.sessionId };
  }
  return null;
}

module.exports = { Notifier, fromEvent, CATEGORIES };
