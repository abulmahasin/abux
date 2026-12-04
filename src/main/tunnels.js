'use strict';

const net = require('net');
const crypto = require('crypto');

class TunnelError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

const MAX_CONN = 64;
const HOST_RE = /^[A-Za-z0-9]([A-Za-z0-9._-]{0,251}[A-Za-z0-9])?$|^\[?[0-9A-Fa-f:.]+\]?$/;

/**
 * Normalisasi + validasi aturan terowongan lokal (-L): 127.0.0.1:localPort → remoteHost:remotePort lewat server.
 * Hanya bind ke 127.0.0.1 supaya port tidak terbuka ke jaringan.
 */
function normalizeRule(input, existing) {
  const i = input || {};
  const name = String(i.name || '').trim();
  if (!name || name.length > 60) throw new TunnelError('Nama terowongan wajib diisi (maks 60 karakter).', 'BAD_INPUT');
  const localPort = Number(i.localPort); const remotePort = Number(i.remotePort);
  if (!Number.isInteger(localPort) || localPort < 1024 || localPort > 65535) throw new TunnelError('Port lokal harus 1024–65535.', 'BAD_INPUT');
  if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) throw new TunnelError('Port tujuan harus 1–65535.', 'BAD_INPUT');
  const remoteHost = String(i.remoteHost || '127.0.0.1').trim();
  if (!HOST_RE.test(remoteHost)) throw new TunnelError('Alamat tujuan tidak valid (nama host atau IP).', 'BAD_INPUT');
  return { id: existing ? existing.id : crypto.randomUUID(), hostId: String(i.hostId || (existing && existing.hostId) || ''), name, localPort, remoteHost, remotePort };
}

class TunnelManager {
  constructor({ store, ssh, emit = () => {} }) {
    this.store = store; this.ssh = ssh; this.emit = emit;
    this.active = new Map(); // id -> {server, sockets:Set, sessionId, conns, bytes, since}
    if (ssh.onSessionClosed) ssh.onSessionClosed((sid) => this.stopForSession(sid));
  }

  _rules() { if (!this.store.data.tunnels) this.store.data.tunnels = []; return this.store.data.tunnels; }
  _get(id) { return this._rules().find((r) => r.id === id) || null; }

  list(hostId) {
    return this._rules().filter((r) => !hostId || r.hostId === hostId).map((r) => {
      const a = this.active.get(r.id);
      return { ...r, running: !!a, sessionId: a ? a.sessionId : null, conns: a ? a.conns : 0, open: a ? a.sockets.size : 0, bytes: a ? a.bytes : 0, since: a ? a.since : null };
    });
  }

  save(input) {
    const existing = input && input.id ? this._get(input.id) : null;
    if (input && input.id && !existing) throw new TunnelError('Terowongan tidak ditemukan.', 'NOT_FOUND');
    if (existing && this.active.has(existing.id)) throw new TunnelError('Hentikan terowongan dulu sebelum mengubahnya.', 'BUSY');
    const rule = normalizeRule(input, existing);
    if (!this.store.getHostRaw(rule.hostId)) throw new TunnelError('Server tidak ditemukan.', 'BAD_INPUT');
    if (this._rules().some((r) => r.id !== rule.id && r.localPort === rule.localPort)) throw new TunnelError(`Port lokal ${rule.localPort} sudah dipakai terowongan lain.`, 'CONFLICT');
    if (existing) Object.assign(existing, rule); else this._rules().push(rule);
    this.store.save();
    return this.list().find((r) => r.id === rule.id);
  }

  remove(id) {
    this.stop(id);
    this.store.data.tunnels = this._rules().filter((r) => r.id !== id);
    this.store.save();
  }

  removeForHost(hostId) {
    for (const r of this._rules().filter((x) => x.hostId === hostId)) this.stop(r.id);
    this.store.data.tunnels = this._rules().filter((r) => r.hostId !== hostId);
  }

  /** Mulai mendengarkan di 127.0.0.1:localPort dan teruskan tiap koneksi lewat sesi SSH. */
  async start(id, sessionId) {
    const rule = this._get(id);
    if (!rule) throw new TunnelError('Terowongan tidak ditemukan.', 'NOT_FOUND');
    if (this.active.has(id)) throw new TunnelError('Terowongan sudah berjalan.', 'BUSY');
    const sess = this.ssh.sessions.get(sessionId);
    if (!sess || sess.closed) throw new TunnelError('Sesi SSH tidak aktif. Hubungkan server dulu.', 'NO_SESSION');
    if (sess.hostId !== rule.hostId) throw new TunnelError('Sesi ini bukan milik server terowongan tersebut.', 'BAD_INPUT');
    const a = { server: null, sockets: new Set(), sessionId, conns: 0, bytes: 0, since: Date.now() };
    const server = net.createServer((sock) => this._accept(rule, a, sock));
    a.server = server;
    await new Promise((resolve, reject) => {
      server.once('error', (e) => reject(e.code === 'EADDRINUSE' ? new TunnelError(`Port ${rule.localPort} di komputer ini sudah dipakai program lain. Pilih port lokal lain.`, 'PORT_IN_USE')
        : e.code === 'EACCES' ? new TunnelError(`Tidak boleh memakai port ${rule.localPort}.`, 'PORT_DENIED') : e));
      server.listen(rule.localPort, '127.0.0.1', resolve);
    });
    server.on('error', () => this._stopActive(id, 'Galat pada port lokal.'));
    this.active.set(id, a);
    this.emit('tunnel:event', { type: 'start', id });
    return this.list().find((r) => r.id === id);
  }

  _accept(rule, a, sock) {
    if (a.sockets.size >= MAX_CONN) { sock.destroy(); return; }
    a.sockets.add(sock); a.conns++;
    sock.on('error', () => {});
    sock.on('close', () => a.sockets.delete(sock));
    sock.on('data', (d) => { a.bytes += d.length; });
    sock.pause();
    this.ssh.forwardOut(a.sessionId, rule.remoteHost, rule.remotePort).then((stream) => {
      if (sock.destroyed) { stream.destroy(); return; }
      stream.on('error', () => sock.destroy());
      stream.on('data', (d) => { a.bytes += d.length; });
      sock.on('close', () => stream.destroy());
      stream.on('close', () => sock.destroy());
      sock.pipe(stream); stream.pipe(sock); sock.resume();
    }).catch(() => sock.destroy());
  }

  _stopActive(id, reason) {
    const a = this.active.get(id); if (!a) return false;
    this.active.delete(id);
    try { a.server.close(); } catch (_) { /* abaikan */ }
    for (const s of a.sockets) { try { s.destroy(); } catch (_) { /* abaikan */ } }
    this.emit('tunnel:event', { type: 'stop', id, reason: reason || null });
    return true;
  }

  stop(id) { return this._stopActive(id, null); }
  stopForSession(sessionId) { for (const [id, a] of [...this.active]) if (a.sessionId === sessionId) this._stopActive(id, 'Sesi SSH terputus.'); }
  stopAll() { for (const id of [...this.active.keys()]) this._stopActive(id, null); }
}

module.exports = { TunnelManager, TunnelError, normalizeRule };
