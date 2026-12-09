'use strict';

/**
 * Cadangan database terjadwal. Berjalan DI DALAM aplikasi (selama Abux terbuka): setiap menit
 * memeriksa jadwal, menyambung ke server di latar belakang, mengekspor database lewat terowongan SSH
 * ke folder lokal, memverifikasi berkasnya, lalu memangkas cadangan lama. Jadwal yang terlewat karena
 * aplikasi tertutup dijalankan satu kali saat aplikasi dibuka lagi (catch-up).
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

class BackupError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

const FREQS = ['hourly', 'daily', 'weekly'];
const END_MARK = '-- Selesai';
const HISTORY_MAX = 15;

const pad = (n) => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
const safeName = (s) => String(s || '').normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._-]+|[._-]+$/g, '').slice(0, 60);

/** Validasi + normalisasi masukan jadwal. Melempar BackupError berpesan jelas. */
function normalizeJob(input, existing, nowMs = Date.now()) {
  const i = input || {};
  const name = String(i.name || '').trim();
  if (!name) throw new BackupError('Nama jadwal wajib diisi.', 'BAD_INPUT');
  if (name.length > 60) throw new BackupError('Nama jadwal maksimal 60 karakter.', 'BAD_INPUT');
  if (!safeName(name)) throw new BackupError('Nama jadwal harus memuat huruf atau angka.', 'BAD_INPUT');
  if (!i.connId || typeof i.connId !== 'string') throw new BackupError('Pilih koneksi database.', 'BAD_INPUT');
  const database = String(i.database || '').trim();
  if (!database || database.length > 64 || /[\0\r\n]/.test(database)) throw new BackupError('Pilih database yang dicadangkan.', 'BAD_INPUT');
  const folder = String(i.folder || '').trim();
  if (!folder || !path.isAbsolute(folder) || /\0/.test(folder)) throw new BackupError('Pilih folder tujuan di komputer ini.', 'BAD_INPUT');
  const freq = FREQS.includes(i.freq) ? i.freq : null;
  if (!freq) throw new BackupError('Frekuensi tidak valid.', 'BAD_INPUT');
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(i.time || ''));
  if (!m) throw new BackupError('Jam harus berformat HH:MM.', 'BAD_INPUT');
  const weekday = i.weekday === undefined || i.weekday === null ? 1 : Number(i.weekday);
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw new BackupError('Hari tidak valid.', 'BAD_INPUT');
  const keep = i.keep === undefined || i.keep === '' ? 7 : Number(i.keep);
  if (!Number.isInteger(keep) || keep < 1 || keep > 365) throw new BackupError('Jumlah cadangan yang disimpan harus 1 sampai 365.', 'BAD_INPUT');
  const base = existing || { id: crypto.randomUUID(), createdAt: nowMs, lastAttempt: nowMs, lastResult: null, history: [] };
  return Object.assign(base, {
    name, connId: i.connId, database, folder, freq, time: `${pad(Number(m[1]))}:${m[2]}`, weekday, keep,
    includeData: i.includeData !== false, gzip: i.gzip !== false, enabled: i.enabled !== false,
  });
}

/** Jadwal terakhir yang seharusnya sudah berjalan (<= now). */
function lastSlot(job, now = new Date()) {
  const [hh, mm] = job.time.split(':').map(Number);
  const d = new Date(now.getTime());
  if (job.freq === 'hourly') {
    d.setMinutes(mm, 0, 0);
    if (d > now) d.setHours(d.getHours() - 1);
    return d;
  }
  d.setHours(hh, mm, 0, 0);
  if (job.freq === 'daily') {
    if (d > now) d.setDate(d.getDate() - 1);
    return d;
  }
  // weekly
  let back = (d.getDay() - job.weekday + 7) % 7;
  d.setDate(d.getDate() - back);
  if (d > now) d.setDate(d.getDate() - 7);
  return d;
}

/** Jadwal berikutnya (> now). */
function nextSlot(job, now = new Date()) {
  const l = lastSlot(job, now);
  const d = new Date(l.getTime());
  if (job.freq === 'hourly') d.setHours(d.getHours() + 1);
  else if (job.freq === 'daily') d.setDate(d.getDate() + 1);
  else d.setDate(d.getDate() + 7);
  return d;
}

/** Perlu dijalankan sekarang? Percobaan terakhir (berhasil atau gagal) lebih tua dari jadwal terakhir. */
function isDue(job, now = new Date()) {
  if (!job.enabled) return false;
  return (job.lastAttempt || 0) < lastSlot(job, now).getTime();
}

function describeSchedule(job) {
  const days = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  if (job.freq === 'hourly') return `Setiap jam pada menit ke-${job.time.split(':')[1]}`;
  if (job.freq === 'daily') return `Setiap hari pukul ${job.time}`;
  return `Setiap ${days[job.weekday]} pukul ${job.time}`;
}

const fileName = (job, d = new Date()) => `${safeName(job.name)}-${stamp(d)}.sql${job.gzip ? '.gz' : ''}`;
const fileRe = (job) => new RegExp('^' + safeName(job.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-\\d{8}-\\d{6}\\.sql(\\.gz)?$');

/** Daftar cadangan milik jadwal ini di folder, terbaru dulu. */
function listBackups(job) {
  const re = fileRe(job);
  let names = [];
  try { names = fs.readdirSync(job.folder); } catch (_) { return []; }
  return names.filter((n) => re.test(n)).sort().reverse().map((n) => {
    let size = 0; try { size = fs.statSync(path.join(job.folder, n)).size; } catch (_) { /* hilang */ }
    return { name: n, path: path.join(job.folder, n), size };
  });
}

/** Hapus cadangan lama melebihi `keep`. Hanya berkas yang cocok pola nama jadwal ini. */
function prune(job) {
  const all = listBackups(job);
  const gone = [];
  for (const f of all.slice(job.keep)) { try { fs.unlinkSync(f.path); gone.push(f.name); } catch (_) { /* abaikan */ } }
  return gone;
}

/** Pastikan berkas utuh: gzip terbaca sampai akhir tanpa galat dan ada penanda selesai. */
async function verifyBackup(file, gz = /\.gz$/i.test(file)) {
  const size = fs.statSync(file).size;
  if (!size) throw new BackupError('Berkas cadangan kosong.', 'VERIFY');
  let tail = '';
  const keep = (chunk) => { tail = (tail + chunk.toString('utf8')).slice(-400); };
  await new Promise((resolve, reject) => {
    const src = fs.createReadStream(file);
    src.on('error', reject);
    if (gz) {
      const gun = zlib.createGunzip();
      gun.on('data', keep); gun.on('error', (e) => reject(new BackupError('Berkas gzip rusak: ' + e.message, 'VERIFY'))); gun.on('end', resolve);
      src.pipe(gun);
    } else { src.on('data', keep); src.on('end', resolve); }
  });
  if (!tail.includes(END_MARK)) throw new BackupError('Berkas cadangan tidak lengkap (penanda akhir tidak ditemukan).', 'VERIFY');
  return { size };
}

class BackupScheduler {
  /**
   * @param {{store:any, ssh:any, dbm:any, emit:(c:string,p:any)=>void, now?:()=>Date, tickMs?:number}} o
   */
  constructor({ store, ssh, dbm, emit, now = () => new Date(), tickMs = 60000 }) {
    this.store = store; this.ssh = ssh; this.dbm = dbm; this.emit = emit; this.now = now; this.tickMs = tickMs;
    this.running = new Set(); this.queue = []; this.timer = null; this.busy = false; this.restoring = false;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.tickMs);
    if (this.timer.unref) this.timer.unref();
    setTimeout(() => this.tick(), 4000).unref?.();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  _jobs() { if (!this.store.data.backupJobs) this.store.data.backupJobs = []; return this.store.data.backupJobs; }
  _get(id) { return this._jobs().find((j) => j.id === id) || null; }

  list() {
    const now = this.now();
    return this._jobs().map((j) => {
      const conn = this.store.getDbConnRaw(j.connId);
      const files = listBackups(j);
      return { ...j, next: j.enabled ? nextSlot(j, now).getTime() : null, schedule: describeSchedule(j), connName: conn ? conn.name : null, hostId: conn ? conn.hostId : null, running: this.running.has(j.id), fileCount: files.length, lastFile: files[0] || null };
    });
  }

  save(input) {
    const existing = input && input.id ? this._get(input.id) : null;
    if (input && input.id && !existing) throw new BackupError('Jadwal tidak ditemukan.', 'NOT_FOUND');
    const conn = this.store.getDbConnRaw(input && input.connId);
    if (!conn) throw new BackupError('Koneksi database tidak ditemukan.', 'BAD_INPUT');
    const j = normalizeJob(input, existing, this.now().getTime());
    if (this._jobs().some((x) => x.id !== j.id && safeName(x.name) === safeName(j.name) && x.folder === j.folder)) throw new BackupError('Sudah ada jadwal dengan nama itu di folder yang sama. Pakai nama lain.', 'DUP');
    if (!conn.emptyPassword && !this.store.getDbPassword(conn.id)) throw new BackupError('Koneksi database ini belum menyimpan password. Simpan password pada koneksi agar cadangan bisa berjalan otomatis.', 'NEEDS_SECRET');
    try { fs.mkdirSync(j.folder, { recursive: true }); fs.accessSync(j.folder, fs.constants.W_OK); } catch (e) { throw new BackupError('Folder tujuan tidak bisa ditulis: ' + e.message, 'BAD_INPUT'); }
    if (!existing) this._jobs().push(j);
    this.store.save();
    return j;
  }

  remove(id) {
    if (this.running.has(id)) throw new BackupError('Cadangan sedang berjalan.', 'BUSY');
    this.store.data.backupJobs = this._jobs().filter((j) => j.id !== id);
    this.store.save();
  }

  tick() {
    const now = this.now();
    for (const j of this._jobs()) {
      if (isDue(j, now) && !this.running.has(j.id) && !this.queue.includes(j.id)) this.queue.push(j.id);
    }
    this._drain();
  }

  _drain() {
    if (this.busy) return;
    const id = this.queue.shift();
    if (!id) return;
    this.busy = true;
    this.runNow(id, { scheduled: true }).catch(() => { /* hasil sudah dicatat */ }).finally(() => { this.busy = false; this._drain(); });
  }

  /** Jalankan satu jadwal. Selalu mencatat hasil (berhasil atau gagal) dan memancarkan peristiwa. */
  async runNow(id, { scheduled = false } = {}) {
    const job = this._get(id);
    if (!job) throw new BackupError('Jadwal tidak ditemukan.', 'NOT_FOUND');
    if (this.running.has(id)) throw new BackupError('Cadangan ini sedang berjalan.', 'BUSY');
    if (this.restoring) throw new BackupError('Pemulihan sedang berjalan. Coba lagi setelah selesai.', 'BUSY');
    this.running.add(id);
    const started = this.now().getTime();
    const t0 = Date.now();
    job.lastAttempt = started;
    this.emit('backup:event', { type: 'start', jobId: id, name: job.name, scheduled });
    let result;
    try {
      const out = await this._execute(job);
      result = { at: started, ok: true, file: out.name, size: out.size, ms: Date.now() - t0, pruned: out.pruned.length, scheduled };
    } catch (e) {
      result = { at: started, ok: false, error: friendly(e), ms: Date.now() - t0, scheduled };
    }
    job.lastResult = result;
    job.history = [result, ...(job.history || [])].slice(0, HISTORY_MAX);
    try { this.store.save(); } catch (_) { /* abaikan */ }
    this.running.delete(id);
    this.emit('backup:event', { type: 'end', jobId: id, name: job.name, database: job.database, result });
    if (!result.ok) { const err = new BackupError(result.error, 'FAILED'); throw err; }
    return result;
  }

  async _execute(job) {
    const conn = this.store.getDbConnRaw(job.connId);
    if (!conn) throw new BackupError('Koneksi database sudah dihapus. Edit jadwal dan pilih koneksi lain.', 'NO_CONN');
    fs.mkdirSync(job.folder, { recursive: true, mode: 0o700 });
    const sessionId = 'bg-' + crypto.randomUUID();
    let dbId = null;
    const target = path.join(job.folder, fileName(job, this.now()));
    const part = target + '.part';
    try {
      await this.ssh.connect({ sessionId, hostId: conn.hostId, knownOnly: true });
      const info = await this.dbm.connect({ connId: conn.id, sshSessionId: sessionId, dedicated: true });
      dbId = info.id;
      await this.dbm.dumpDatabase(dbId, { jobId: 'bk-' + job.id, database: job.database, includeData: job.includeData, gzip: job.gzip, filePath: part });
      await verifyBackup(part, job.gzip);
      fs.renameSync(part, target);
    } catch (e) {
      try { fs.unlinkSync(part); } catch (_) { /* tidak ada */ }
      throw e;
    } finally {
      if (dbId) { try { this.dbm.disconnect(dbId); } catch (_) { /* abaikan */ } }
      try { this.ssh.close(sessionId); } catch (_) { /* abaikan */ }
    }
    const size = fs.statSync(target).size;
    return { name: path.basename(target), size, pruned: prune(job) };
  }

  /** Periksa isi berkas cadangan (tanpa menyentuh server): ringkasan tabel, baris, perintah diblokir. */
  async scanFile(id, name, onProgress) {
    const job = this._get(id); if (!job) throw new BackupError('Jadwal tidak ditemukan.', 'NOT_FOUND');
    const f = listBackups(job).find((x) => x.name === name);
    if (!f) throw new BackupError('Berkas cadangan tidak ditemukan.', 'NOT_FOUND');
    const summary = await this.dbm.scanSqlFile(f.path, onProgress);
    return { file: f, summary };
  }

  /**
   * Pulihkan berkas cadangan ke database di server lewat SSH latar belakang + sesi DB khusus.
   * Butuh koneksi baca-tulis; satu pemulihan pada satu waktu; tidak berjalan bersamaan dengan cadangan jadwal itu.
   */
  async restore(id, name, { database, createDb = false, stopOnError = true, jobId }) {
    const job = this._get(id); if (!job) throw new BackupError('Jadwal tidak ditemukan.', 'NOT_FOUND');
    const f = listBackups(job).find((x) => x.name === name);
    if (!f) throw new BackupError('Berkas cadangan tidak ditemukan.', 'NOT_FOUND');
    if (this.restoring) throw new BackupError('Pemulihan lain sedang berjalan.', 'BUSY');
    if (this.running.has(id)) throw new BackupError('Cadangan untuk jadwal ini sedang berjalan. Tunggu selesai.', 'BUSY');
    const conn = this.store.getDbConnRaw(job.connId);
    if (!conn) throw new BackupError('Koneksi database sudah dihapus. Edit jadwal dan pilih koneksi lain.', 'NO_CONN');
    if (conn.readOnly !== false) throw new BackupError(`Koneksi "${conn.name}" hanya-baca. Matikan "Hanya baca" pada koneksi itu (panel Database) untuk memulihkan data.`, 'READ_ONLY');
    this.restoring = true;
    const sessionId = 'bg-' + crypto.randomUUID();
    let dbId = null;
    try {
      await this.ssh.connect({ sessionId, hostId: conn.hostId, knownOnly: true });
      const info = await this.dbm.connect({ connId: conn.id, sshSessionId: sessionId, dedicated: true });
      dbId = info.id;
      return await this.dbm.importSql(dbId, { jobId, filePath: f.path, database, createDb, stopOnError });
    } finally {
      this.restoring = false;
      if (dbId) { try { this.dbm.disconnect(dbId); } catch (_) { /* abaikan */ } }
      try { this.ssh.close(sessionId); } catch (_) { /* abaikan */ }
    }
  }

  files(id) { const j = this._get(id); if (!j) throw new BackupError('Jadwal tidak ditemukan.', 'NOT_FOUND'); return listBackups(j); }
}

function friendly(e) {
  const m = (e && e.message) || String(e);
  if (e && e.code === 'NEEDS_SECRET') return 'Kredensial belum tersimpan, jadi tidak bisa menyambung otomatis. Simpan password/passphrase pada host dan koneksi database.';
  return m;
}

module.exports = { BackupScheduler, BackupError, normalizeJob, lastSlot, nextSlot, isDue, describeSchedule, fileName, listBackups, prune, verifyBackup, safeName, stamp };
