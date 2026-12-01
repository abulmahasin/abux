'use strict';

/**
 * Sinkronisasi folder lokal <-> server lewat SSH/SFTP.
 *  - Selalu dua tahap: plan() membandingkan dan menghasilkan daftar aksi (pratinjau), run() menjalankan
 *    persis rencana yang sudah dilihat pengguna (rencana disimpan di main, bukan dikirim balik oleh renderer).
 *  - Mode: up (cermin lokal -> server), down (server -> lokal), both (dua arah, yang lebih baru menang, tanpa hapus).
 *  - Penghapusan hanya bila diminta dan hanya di sisi tujuan pada mode satu arah.
 *  - Berkas diunggah ke nama sementara lalu di-rename, dan mtime disamakan agar sinkron berikutnya idempoten.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { shq } = require('./server-tools');

class SyncError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

const DEFAULT_EXCLUDES = ['.git/', 'node_modules/', '.DS_Store', '*.log', '.env'];
const MAX_FILES = 60000;
const MTIME_TOLERANCE = 2; // detik
const PLAN_TTL_MS = 30 * 60 * 1000;
const MAX_UI_ACTIONS = 3000;

// ---------- pola pengecualian (mirip .gitignore sederhana) ----------
function globToRegex(g) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') { if (g[i + 1] === '*') { re += '.*'; i++; } else re += '[^/]*'; }
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$');
}

function parseRules(patterns) {
  const rules = [];
  for (let raw of patterns || []) {
    raw = String(raw || '').trim();
    if (!raw || raw.startsWith('#')) continue;
    const dirOnly = raw.endsWith('/');
    let body = raw.replace(/\/+$/, '');
    const anchored = body.includes('/');
    body = body.replace(/^\/+/, '');
    if (!body) continue;
    rules.push({ dirOnly, anchored, body, re: globToRegex(body) });
  }
  return rules;
}

/** @returns {(rel:string, isDir:boolean) => boolean} */
function makeMatcher(patterns) {
  const rules = parseRules(patterns);
  return (rel, isDir) => {
    const segs = rel.split('/');
    for (const r of rules) {
      if (!r.anchored) {
        const cand = r.dirOnly && !isDir ? segs.slice(0, -1) : segs;
        if (cand.some((s) => r.re.test(s))) return true;
      } else {
        for (let i = 1; i <= segs.length; i++) {
          const last = i === segs.length;
          if (r.dirOnly && last && !isDir) continue;
          if (r.re.test(segs.slice(0, i).join('/'))) return true;
        }
      }
    }
    return false;
  };
}

/** Path relatif yang aman: tanpa "..", tanpa awalan "/", tanpa karakter kontrol. */
function safeRel(rel) {
  const s = String(rel);
  if (!s || s.startsWith('/') || /[\0\r\n]/.test(s) || s.split('/').some((p) => p === '..' || p === '' || p === '.')) throw new SyncError('Path tidak aman dalam rencana: ' + JSON.stringify(s.slice(0, 80)), 'UNSAFE_PATH');
  return s;
}

// ---------- daftar berkas ----------
function listLocal(root, matcher) {
  const out = new Map();
  let skippedLinks = 0;
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isSymbolicLink()) { skippedLinks++; continue; }
      if (e.isDirectory()) { if (!matcher(r, true)) walk(path.join(dir, e.name), r); continue; }
      if (!e.isFile() || matcher(r, false)) continue;
      const st = fs.statSync(path.join(dir, e.name));
      out.set(r, { size: st.size, mtime: Math.floor(st.mtimeMs / 1000) });
      if (out.size > MAX_FILES) throw new SyncError(`Terlalu banyak berkas (> ${MAX_FILES}). Tambahkan pengecualian (mis. node_modules/, vendor/).`, 'TOO_MANY');
    }
  };
  walk(root, '');
  return { files: out, skippedLinks };
}

/** Pola folder sederhana (tanpa "/" di tengah) dipangkas langsung oleh find supaya node_modules tidak ikut terdaftar. */
function pruneNames(patterns) {
  return parseRules(patterns).filter((r) => r.dirOnly && !r.anchored).map((r) => r.body);
}

function findCommand(root, patterns) {
  const names = pruneNames(patterns);
  const prune = names.length ? `\\( -type d \\( ${names.map((n) => `-name ${shq(n)}`).join(' -o ')} \\) -prune \\) -o ` : '';
  return `find ${shq(root)} ${prune}-type f -printf '%P\\0%s\\0%T@\\0'`;
}

function parseFind(stdout, matcher) {
  const parts = String(stdout).split('\0');
  const out = new Map();
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const rel = parts[i]; const size = Number(parts[i + 1]); const mt = Math.floor(Number(parts[i + 2]));
    if (!rel || !Number.isFinite(size) || !Number.isFinite(mt)) continue;
    if (matcher(rel, false)) continue;
    out.set(rel, { size, mtime: mt });
    if (out.size > MAX_FILES) throw new SyncError(`Terlalu banyak berkas di server (> ${MAX_FILES}). Tambahkan pengecualian.`, 'TOO_MANY');
  }
  return out;
}

async function listRemoteSftp(ssh, sessionId, root, matcher) {
  const out = new Map();
  const walk = async (dir, rel) => {
    const { entries } = await ssh.sftpList(sessionId, dir);
    for (const e of entries) {
      if (e.isLink) continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDir) { if (!matcher(r, true)) await walk(dir.replace(/\/+$/, '') + '/' + e.name, r); continue; }
      if (matcher(r, false)) continue;
      out.set(r, { size: e.size, mtime: Math.floor(e.mtime / 1000) });
      if (out.size > MAX_FILES) throw new SyncError(`Terlalu banyak berkas di server (> ${MAX_FILES}). Tambahkan pengecualian.`, 'TOO_MANY');
    }
  };
  await walk(root, '');
  return out;
}

async function listRemote(ssh, sessionId, root, patterns, matcher) {
  const r = await ssh.exec(sessionId, `test -d ${shq(root)} || { echo __NODIR__; exit 3; }; ${findCommand(root, patterns)}`);
  if (r.code === 3 || r.stdout.includes('__NODIR__')) return { files: new Map(), exists: false, via: 'find' };
  if (r.code === 0) return { files: parseFind(r.stdout, matcher), exists: true, via: 'find' };
  // find tanpa -printf (BusyBox/macOS) -> SFTP
  const st = await ssh.exec(sessionId, `test -d ${shq(root)}`);
  if (st.code !== 0) return { files: new Map(), exists: false, via: 'sftp' };
  return { files: await listRemoteSftp(ssh, sessionId, root, matcher), exists: true, via: 'sftp' };
}

// ---------- rencana ----------
const differs = (a, b) => a.size !== b.size || Math.abs(a.mtime - b.mtime) > MTIME_TOLERANCE;

/**
 * @param {Map<string,{size:number,mtime:number}>} local
 * @param {Map<string,{size:number,mtime:number}>} remote
 * @param {{mode:'up'|'down'|'both', deleteExtra?:boolean}} o
 */
function buildPlan(local, remote, { mode, deleteExtra = false }) {
  if (!['up', 'down', 'both'].includes(mode)) throw new SyncError('Mode sinkron tidak dikenal.', 'BAD_MODE');
  const actions = [];
  const st = { upload: 0, download: 0, deleteRemote: 0, deleteLocal: 0, conflict: 0, same: 0, extra: 0, bytesUp: 0, bytesDown: 0 };
  const keys = new Set([...local.keys(), ...remote.keys()]);
  const add = (op, p, size, reason, extra) => { actions.push({ op, path: p, size, reason, ...(extra || {}) }); };
  for (const p of [...keys].sort()) {
    const L = local.get(p); const R = remote.get(p);
    if (L && R && !differs(L, R)) { st.same++; continue; }
    if (mode === 'up') {
      if (L && !R) { add('upload', p, L.size, 'baru'); st.upload++; st.bytesUp += L.size; }
      else if (L && R) { add('upload', p, L.size, 'berbeda', { remoteNewer: R.mtime > L.mtime + MTIME_TOLERANCE }); st.upload++; st.bytesUp += L.size; }
      else if (deleteExtra) { add('delete-remote', p, R.size, 'tidak ada di lokal'); st.deleteRemote++; }
      else st.extra++;
    } else if (mode === 'down') {
      if (R && !L) { add('download', p, R.size, 'baru'); st.download++; st.bytesDown += R.size; }
      else if (L && R) { add('download', p, R.size, 'berbeda', { localNewer: L.mtime > R.mtime + MTIME_TOLERANCE }); st.download++; st.bytesDown += R.size; }
      else if (deleteExtra) { add('delete-local', p, L.size, 'tidak ada di server'); st.deleteLocal++; }
      else st.extra++;
    } else if (L && !R) { add('upload', p, L.size, 'baru'); st.upload++; st.bytesUp += L.size; }
    else if (R && !L) { add('download', p, R.size, 'baru'); st.download++; st.bytesDown += R.size; }
    else if (L.mtime > R.mtime + MTIME_TOLERANCE) { add('upload', p, L.size, 'lokal lebih baru'); st.upload++; st.bytesUp += L.size; }
    else if (R.mtime > L.mtime + MTIME_TOLERANCE) { add('download', p, R.size, 'server lebih baru'); st.download++; st.bytesDown += R.size; }
    else { add('conflict', p, L.size, 'ukuran beda, waktu sama: dilewati'); st.conflict++; }
  }
  return { actions, stats: st };
}

// ---------- eksekusi ----------
const chunk = (arr, n) => { const o = []; for (let i = 0; i < arr.length; i += n) o.push(arr.slice(i, i + n)); return o; };
const joinRemote = (root, rel) => root.replace(/\/+$/, '') + '/' + rel;

async function applyPlan({ ssh, sessionId, localRoot, remoteRoot, actions, onProgress, isCanceled }) {
  const res = { uploaded: 0, downloaded: 0, deletedRemote: 0, deletedLocal: 0, failed: 0, errors: [], canceled: false };
  const fail = (p, e) => { res.failed++; if (res.errors.length < 50) res.errors.push({ path: p, error: (e && e.message) || String(e) }); };
  const copies = actions.filter((a) => a.op === 'upload' || a.op === 'download');
  const total = actions.filter((a) => a.op !== 'conflict').length;
  let done = 0;
  const tick = (p) => { done++; if (onProgress) onProgress({ done, total, path: p }); };
  for (const a of actions) safeRel(a.path);

  // folder tujuan
  const remoteDirs = new Set();
  for (const a of copies) if (a.op === 'upload') { const d = path.posix.dirname(a.path); remoteDirs.add(d === '.' ? remoteRoot : joinRemote(remoteRoot, d)); }
  if (copies.some((a) => a.op === 'upload')) remoteDirs.add(remoteRoot);
  for (const part of chunk([...remoteDirs], 80)) {
    const r = await ssh.exec(sessionId, `mkdir -p -- ${part.map(shq).join(' ')}`);
    if (r.code !== 0) throw new SyncError('Gagal membuat folder di server: ' + (r.stderr.trim() || 'kode ' + r.code), 'MKDIR');
  }

  // salin dengan 3 jalur paralel
  let idx = 0;
  const worker = async () => {
    while (idx < copies.length) {
      if (isCanceled && isCanceled()) { res.canceled = true; return; }
      const a = copies[idx++];
      try {
        if (a.op === 'upload') {
          const lp = path.join(localRoot, ...a.path.split('/'));
          const mt = Math.floor(fs.statSync(lp).mtimeMs / 1000);
          await ssh.sftpPut(sessionId, lp, joinRemote(remoteRoot, a.path), mt);
          res.uploaded++;
        } else {
          const lp = path.join(localRoot, ...a.path.split('/'));
          fs.mkdirSync(path.dirname(lp), { recursive: true });
          await ssh.sftpGet(sessionId, joinRemote(remoteRoot, a.path), lp);
          res.downloaded++;
        }
      } catch (e) { fail(a.path, e); }
      tick(a.path);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (res.canceled || (isCanceled && isCanceled())) { res.canceled = true; return res; }

  // penghapusan
  const delRemote = actions.filter((a) => a.op === 'delete-remote');
  for (const part of chunk(delRemote, 80)) {
    if (isCanceled && isCanceled()) { res.canceled = true; return res; }
    const r = await ssh.exec(sessionId, `rm -f -- ${part.map((a) => shq(joinRemote(remoteRoot, a.path))).join(' ')}`);
    if (r.code === 0) { res.deletedRemote += part.length; part.forEach((a) => tick(a.path)); } else part.forEach((a) => { fail(a.path, new Error(r.stderr.trim() || 'rm gagal')); tick(a.path); });
  }
  for (const a of actions.filter((x) => x.op === 'delete-local')) {
    if (isCanceled && isCanceled()) { res.canceled = true; return res; }
    try { fs.unlinkSync(path.join(localRoot, ...a.path.split('/'))); res.deletedLocal++; } catch (e) { fail(a.path, e); }
    tick(a.path);
  }
  return res;
}

// ---------- manajer ----------
class SyncManager {
  constructor({ ssh, emit }) {
    this.ssh = ssh;
    this.emit = emit;
    this.plans = new Map();
    this.jobs = new Map(); // hostId/sessionId -> {canceled}
  }

  _validate({ localRoot, remoteRoot }) {
    const lr = String(localRoot || '');
    if (!lr || !path.isAbsolute(lr)) throw new SyncError('Pilih folder lokal.', 'BAD_LOCAL');
    const norm = path.resolve(lr);
    if (norm === path.parse(norm).root) throw new SyncError('Folder lokal tidak boleh berupa root disk.', 'BAD_LOCAL');
    let st;
    try { st = fs.statSync(norm); } catch (_) { throw new SyncError('Folder lokal tidak ditemukan.', 'BAD_LOCAL'); }
    if (!st.isDirectory()) throw new SyncError('Lokasi lokal bukan folder.', 'BAD_LOCAL');
    const rr = String(remoteRoot || '').replace(/\/+$/, '');
    if (!rr.startsWith('/') || rr.length > 512 || /[\0\r\n]/.test(rr) || rr.split('/').includes('..')) throw new SyncError('Folder server harus path absolut (mis. /var/www/app).', 'BAD_REMOTE');
    if (rr === '' || ['/etc', '/usr', '/bin', '/sbin', '/lib', '/boot', '/dev', '/proc', '/sys', '/var', '/root', '/home', '/opt'].includes(rr)) throw new SyncError('Folder server terlalu luas. Pilih folder proyek yang spesifik.', 'BAD_REMOTE');
    return { localRoot: norm, remoteRoot: rr };
  }

  async plan(sessionId, opts) {
    const { localRoot, remoteRoot } = this._validate(opts);
    const mode = opts.mode;
    const deleteExtra = !!opts.deleteExtra && mode !== 'both';
    const patterns = (Array.isArray(opts.excludes) ? opts.excludes : DEFAULT_EXCLUDES).map(String).slice(0, 100);
    const matcher = makeMatcher(patterns);
    const local = listLocal(localRoot, matcher);
    const remote = await listRemote(this.ssh, sessionId, remoteRoot, patterns, matcher);
    if (mode === 'up' && !remote.exists && !local.files.size) throw new SyncError('Folder lokal kosong, tidak ada yang disinkronkan.', 'EMPTY');
    if (mode === 'down' && !remote.exists) throw new SyncError('Folder di server tidak ditemukan.', 'NO_REMOTE');
    if (deleteExtra) {
      if (mode === 'up' && !local.files.size) throw new SyncError('Folder lokal kosong: menghapus isi server dibatalkan demi keamanan.', 'EMPTY');
      if (mode === 'down' && !remote.files.size) throw new SyncError('Folder server kosong: menghapus isi lokal dibatalkan demi keamanan.', 'EMPTY');
    }
    const { actions, stats } = buildPlan(local.files, remote.files, { mode, deleteExtra });
    const planId = crypto.randomUUID();
    this._gc();
    this.plans.set(planId, { sessionId, localRoot, remoteRoot, mode, actions, createdAt: Date.now() });
    return {
      planId, mode, deleteExtra, stats, via: remote.via, remoteExists: remote.exists, skippedLinks: local.skippedLinks,
      localFiles: local.files.size, remoteFiles: remote.files.size,
      actions: actions.slice(0, MAX_UI_ACTIONS), truncated: Math.max(0, actions.length - MAX_UI_ACTIONS),
    };
  }

  _gc() { const now = Date.now(); for (const [k, v] of this.plans) if (now - v.createdAt > PLAN_TTL_MS) this.plans.delete(k); }

  async run(sessionId, { planId, jobId }) {
    const p = this.plans.get(planId);
    if (!p || p.sessionId !== sessionId) throw new SyncError('Rencana kedaluwarsa. Bandingkan lagi.', 'NO_PLAN');
    if (this.jobs.has(sessionId)) throw new SyncError('Masih ada sinkronisasi yang berjalan di sesi ini.', 'BUSY');
    this.plans.delete(planId);
    const job = { canceled: false };
    this.jobs.set(sessionId, job);
    this.jobs.set('id:' + jobId, job);
    let throttle = 0;
    try {
      const r = await applyPlan({
        ssh: this.ssh, sessionId, localRoot: p.localRoot, remoteRoot: p.remoteRoot, actions: p.actions,
        isCanceled: () => job.canceled,
        onProgress: (pr) => { const n = Date.now(); if (n - throttle > 120 || pr.done === pr.total) { throttle = n; this.emit('sync:progress', { jobId, ...pr }); } },
      });
      return { ...r, mode: p.mode };
    } finally {
      this.jobs.delete(sessionId);
      this.jobs.delete('id:' + jobId);
    }
  }

  cancel(jobId) { const j = this.jobs.get('id:' + jobId); if (j) j.canceled = true; return !!j; }
}

module.exports = { listRemoteSftp, listRemote, SyncManager, SyncError, DEFAULT_EXCLUDES, makeMatcher, buildPlan, applyPlan, findCommand, parseFind, listLocal, safeRel, MTIME_TOLERANCE };
