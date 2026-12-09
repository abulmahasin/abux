'use strict';

/**
 * Ekspor (dump) dan impor database MySQL/MariaDB murni lewat koneksi yang sudah ada
 * (terowongan SSH), tanpa butuh mysqldump di server. Format: berkas .sql (opsional .gz)
 * yang juga bisa dibuka mysql/mysqldump/phpMyAdmin di server tujuan.
 */
const fs = require('fs');
const zlib = require('zlib');
const { StringDecoder } = require('string_decoder');
const { escape, escapeId } = require('mysql2');
const { StatementStream, stripNoise } = require('./sql-util');

const NUMERIC = new Set(['TINY', 'SHORT', 'LONG', 'INT24', 'LONGLONG', 'DECIMAL', 'NEWDECIMAL', 'FLOAT', 'DOUBLE', 'YEAR']);
const BINARY_COL = /^(binary|varbinary|tinyblob|blob|mediumblob|longblob|bit)$/i;
const SPATIAL_COL = /^(geometry|point|linestring|polygon|multipoint|multilinestring|multipolygon|geometrycollection)$/i;
const BATCH_BYTES = 512 * 1024;
const BATCH_ROWS = 500;

class DumpError extends Error {
  constructor(message, code, extra) { super(message); this.code = code; Object.assign(this, extra || {}); }
}

/** Penulis aliran dengan backpressure, opsional gzip. */
function openSink(filePath, gzip) {
  const file = fs.createWriteStream(filePath, { mode: 0o600 });
  const out = gzip ? zlib.createGzip({ level: 6 }) : file;
  if (gzip) out.pipe(file);
  let err = null;
  file.on('error', (e) => { err = e; });
  out.on('error', (e) => { err = e; });
  let bytes = 0;
  return {
    get bytes() { return bytes; },
    async write(s) {
      if (err) throw err;
      bytes += Buffer.byteLength(s);
      if (!out.write(s)) await new Promise((res) => out.once('drain', res));
    },
    close: () => new Promise((res, rej) => { file.once('finish', () => (err ? rej(err) : res())); file.once('error', rej); out.end(); }),
    abort() { try { out.destroy(); file.destroy(); } catch (_) { /* abaikan */ } },
  };
}

const lit = (v) => (v === null ? 'NULL' : escape(v));

/** Format nilai hasil typeCast kita: {n:'123'} angka mentah, Buffer biner, string, atau null. */
function fmt(v) {
  if (v === null || v === undefined) return 'NULL';
  if (v && v.n !== undefined) return v.n;
  if (Buffer.isBuffer(v)) return v.length ? `0x${v.toString('hex')}` : "''";
  return escape(String(v));
}

async function listTables(conn, db) {
  const [rows] = await conn.query({ sql: 'SELECT TABLE_NAME, TABLE_TYPE, TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME', values: [db], rowsAsArray: true });
  return rows.map((r) => ({ name: String(r[0]), view: r[1] === 'VIEW', est: Number(r[2] || 0) }));
}

/**
 * @param {{conn:any, database:string, tables?:string[], includeData:boolean, gzip:boolean, filePath:string,
 *   version?:string, onProgress:(p:any)=>void, isCanceled:()=>boolean}} o
 */
async function dumpDatabase(o) {
  const { conn, database, includeData, onProgress, isCanceled } = o;
  const all = await listTables(conn, database);
  if (!all.length) throw new DumpError('Database ini tidak punya tabel untuk diekspor.', 'EMPTY');
  const wanted = o.tables && o.tables.length ? new Set(o.tables) : null;
  if (wanted) for (const t of wanted) if (!all.some((x) => x.name === t)) throw new DumpError(`Tabel "${t}" tidak ada.`, 'BAD_INPUT');
  const picked = all.filter((t) => !wanted || wanted.has(t.name));
  const tables = picked.filter((t) => !t.view);
  const views = picked.filter((t) => t.view);

  const sink = openSink(o.filePath, o.gzip);
  const warnings = [];
  let totalRows = 0;
  let lastEmit = 0;
  const emit = (extra, force) => {
    const now = Date.now();
    if (!force && now - lastEmit < 150) return;
    lastEmit = now;
    onProgress({ phase: 'dump', bytes: sink.bytes, rows: totalRows, tableCount: tables.length, ...extra });
  };
  try {
    await sink.write(`-- Abux database dump\n-- Dibuat: ${new Date().toISOString()}\n-- Server: ${o.version || '?'}\n-- Database: ${database}\n--\n-- Impor lewat Abux (Database > Impor SQL) atau: mysql NAMA_DB < berkas.sql\n\n`
      + "/*!40101 SET NAMES utf8mb4 */;\n/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;\n/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;\n/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;\n\n");

    let ti = 0;
    for (const t of tables) {
      ti++;
      if (isCanceled()) throw new DumpError('Ekspor dibatalkan.', 'CANCELED');
      emit({ table: t.name, tableIndex: ti }, true);
      const [[crt]] = await conn.query({ sql: `SHOW CREATE TABLE ${escapeId(database)}.${escapeId(t.name)}`, rowsAsArray: true });
      await sink.write(`--\n-- Tabel ${t.name}\n--\n\nDROP TABLE IF EXISTS ${escapeId(t.name)};\n${crt[1]};\n\n`);
      if (!includeData) continue;

      const [cols] = await conn.query({
        sql: 'SELECT COLUMN_NAME, DATA_TYPE, EXTRA FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION',
        values: [database, t.name], rowsAsArray: true,
      });
      const use = []; const binary = new Set();
      for (const [name, type, extra] of cols) {
        if (/GENERATED/i.test(String(extra))) continue; // kolom turunan dihitung ulang server
        if (SPATIAL_COL.test(type)) { warnings.push(`Kolom geometri ${t.name}.${name} dilewati (data spasial belum didukung).`); continue; }
        use.push(String(name));
        if (BINARY_COL.test(type)) binary.add(String(name));
      }
      if (!use.length) continue;
      const head = `INSERT INTO ${escapeId(t.name)} (${use.map((c) => escapeId(c)).join(', ')}) VALUES\n`;
      const sql = `SELECT ${use.map((c) => escapeId(c)).join(', ')} FROM ${escapeId(database)}.${escapeId(t.name)}`;
      const typeCast = (field, next) => {
        if (NUMERIC.has(field.type)) { const s = field.string(); return s === null ? null : { n: s }; }
        if (binary.has(field.name)) return field.buffer();
        return field.string();
      };
      let batch = []; let size = 0; let tRows = 0;
      const flush = async () => { if (batch.length) { await sink.write(head + batch.join(',\n') + ';\n'); batch = []; size = 0; } };
      await new Promise((resolve, reject) => {
        const stream = conn.connection.query({ sql, rowsAsArray: true, typeCast }).stream({ highWaterMark: 64 });
        stream.on('data', (row) => {
          const tuple = '(' + row.map(fmt).join(',') + ')';
          batch.push(tuple); size += tuple.length; tRows++; totalRows++;
          if (isCanceled()) { stream.destroy(new DumpError('Ekspor dibatalkan.', 'CANCELED')); return; }
          if (batch.length >= BATCH_ROWS || size >= BATCH_BYTES) {
            stream.pause();
            flush().then(() => { emit({ table: t.name, tableIndex: ti, tableRows: tRows, est: t.est }); stream.resume(); }, reject);
          }
        });
        stream.on('error', reject);
        stream.on('end', () => flush().then(resolve, reject));
      });
      await sink.write('\n');
    }

    for (const v of views) {
      if (isCanceled()) throw new DumpError('Ekspor dibatalkan.', 'CANCELED');
      const [[r]] = await conn.query({ sql: `SHOW CREATE VIEW ${escapeId(database)}.${escapeId(v.name)}`, rowsAsArray: true });
      const q = '`' + database.replace(/`/g, '``') + '`.';
      const def = String(r[1]).split(q).join('').replace(/\bDEFINER\s*=\s*(`[^`]*`|[^\s@]+)@(`[^`]*`|[^\s]+)\s*/i, '');
      await sink.write(`--\n-- View ${v.name}\n--\n\nDROP VIEW IF EXISTS ${escapeId(v.name)};\n${def};\n\n`);
    }
    await sink.write('/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;\n/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;\n/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;\n\n-- Selesai\n');
    await sink.close();
  } catch (e) {
    sink.abort();
    try { fs.unlinkSync(o.filePath); } catch (_) { /* abaikan */ }
    throw e;
  }
  emit({ tableIndex: tables.length }, true);
  warnings.push('Trigger, prosedur, dan event tidak ikut diekspor.');
  return { path: o.filePath, tables: tables.length, views: views.length, rows: totalRows, bytes: fs.statSync(o.filePath).size, warnings };
}

// ---------- impor ----------
const BLOCKED = [
  [/^\s*(CREATE|ALTER|DROP)\s+USER\b/i, 'pengelolaan user'],
  [/^\s*(GRANT|REVOKE)\b/i, 'GRANT/REVOKE'],
  [/^\s*SET\s+PASSWORD\b/i, 'SET PASSWORD'],
  [/^\s*DROP\s+(DATABASE|SCHEMA)\b/i, 'DROP DATABASE'],
  [/\bINTO\s+(OUT|DUMP)FILE\b/i, 'INTO OUTFILE'],
  [/^\s*LOAD\s+DATA\b/i, 'LOAD DATA'],
  [/^\s*(INSTALL|UNINSTALL)\s+(PLUGIN|SONAME)\b/i, 'plugin'],
  [/^\s*SHUTDOWN\b/i, 'SHUTDOWN'],
];
const SKIP_DB = /^\s*(CREATE\s+(DATABASE|SCHEMA)\b|USE\s)/i;
/** Buang komentar di awal dan bungkus komentar versi, tetapi pertahankan identifier berkutip. */
function strip(st) {
  let b = String(st);
  for (let m; (m = /^\s*(--[^\n]*(\n|$)|#[^\n]*(\n|$)|\/\*(?![!M]!?\d*)[\s\S]*?\*\/)/.exec(b));) b = b.slice(m[0].length);
  return b.replace(/^\s*\/\*M?!\d*\s*/, '').replace(/\s*\*\/\s*$/, '');
}

/** Klasifikasikan satu pernyataan impor: 'run' | 'skip' | {blocked: alasan}. */
function classifyImport(stmt) {
  const t = stmt.replace(/^\s*\/\*[!M]?\d*\s*/, '').replace(/\s*\*\/\s*$/, '');
  const clean = stripNoise(stmt).trim() ? stripNoise(stmt) : t;
  // Isi komentar eksekusi (/*!50000 ... */) ikut dijalankan server, jadi periksa juga versi yang "dibuka"
  const opened = stripNoise(String(stmt).replace(/\/\*M?!\d*([\s\S]*?)\*\//g, ' $1 ')).replace(/\s+/g, ' ').trim();
  for (const [re, why] of BLOCKED) if (re.test(clean) || re.test(t) || re.test(opened)) return { blocked: why };
  if (SKIP_DB.test(clean)) return 'skip';
  return 'run';
}

async function* readSql(filePath, onBytes) {
  const size = fs.statSync(filePath).size;
  const fd = fs.openSync(filePath, 'r');
  const magic = Buffer.alloc(2); fs.readSync(fd, magic, 0, 2, 0); fs.closeSync(fd);
  const gz = magic[0] === 0x1f && magic[1] === 0x8b;
  const raw = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 });
  let read = 0;
  raw.on('data', (d) => { read += d.length; onBytes(read, size); });
  const src = gz ? raw.pipe(zlib.createGunzip()) : raw;
  const dec = new StringDecoder('utf8');
  for await (const chunk of src) {
    const s = dec.write(chunk);
    if (s) yield s;
  }
  const rest = dec.end();
  if (rest) yield rest;
}

/** Periksa berkas tanpa menyentuh database: ringkasan isi dan hal yang akan dilewati/diblokir. */
async function scanSql(filePath, onProgress) {
  const ss = new StatementStream();
  const r = { size: fs.statSync(filePath).size, gzip: false, statements: 0, tablesCreated: [], drops: 0, inserts: 0, skipped: 0, blocked: [], triggers: 0 };
  const seen = (stmts) => {
    for (const st of stmts) {
      r.statements++;
      const c = classifyImport(st);
      if (c === 'skip') { r.skipped++; continue; }
      if (c.blocked) { if (r.blocked.length < 10) r.blocked.push({ reason: c.blocked, sample: st.slice(0, 120) }); continue; }
      const body = strip(st).trim();
      let m;
      if ((m = /^CREATE\s+(?:OR\s+REPLACE\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?([^`\s(]+)`?/i.exec(body))) r.tablesCreated.push(m[1]);
      else if (/^DROP\s+(TABLE|VIEW)/i.test(body)) r.drops++;
      else if (/^INSERT\b/i.test(body)) r.inserts++;
      else if (/^CREATE\b.*\bTRIGGER\b/i.test(body)) r.triggers++;
    }
  };
  for await (const chunk of readSql(filePath, (b, t) => { if (onProgress) onProgress({ phase: 'scan', bytes: b, total: t }); })) seen(ss.feed(chunk));
  seen(ss.end());
  const fd = fs.openSync(filePath, 'r'); const mg = Buffer.alloc(2); fs.readSync(fd, mg, 0, 2, 0); fs.closeSync(fd);
  r.gzip = mg[0] === 0x1f && mg[1] === 0x8b;
  if (!r.statements) throw new DumpError('Berkas ini tidak berisi perintah SQL.', 'EMPTY');
  return r;
}

/**
 * Jalankan berkas SQL pada koneksi. Pemanggil bertanggung jawab atas pemeriksaan hanya-baca,
 * pemilihan database, dan SET sesi (lihat DbManager.importSql).
 */
async function runSql({ conn, filePath, stopOnError, onProgress, isCanceled }) {
  const ss = new StatementStream();
  const res = { executed: 0, skipped: 0, errors: [], blocked: [] };
  let bytes = 0; let total = 0; let lastEmit = 0;
  const emit = (force) => {
    const n = Date.now();
    if (!force && n - lastEmit < 150) return;
    lastEmit = n; onProgress({ phase: 'import', bytes, total, statements: res.executed, errors: res.errors.length });
  };
  const exec = async (stmts) => {
    for (const st of stmts) {
      if (isCanceled()) throw new DumpError('Impor dibatalkan.', 'CANCELED');
      const c = classifyImport(st);
      if (c === 'skip') { res.skipped++; continue; }
      if (c.blocked) {
        if (res.blocked.length < 10) res.blocked.push({ reason: c.blocked, sample: st.slice(0, 120) });
        if (stopOnError) throw new DumpError(`Perintah diblokir (${c.blocked}): ${st.slice(0, 80)}`, 'BLOCKED');
        res.skipped++; continue;
      }
      try { await conn.query(st); res.executed++; } catch (e) {
        const err = { index: res.executed + res.skipped + res.errors.length + 1, message: e.sqlMessage || e.message, sample: st.slice(0, 200) };
        if (stopOnError) throw new DumpError(`Perintah ke-${err.index} gagal: ${err.message}`, 'SQL_ERROR', { detail: err, partial: res });
        if (res.errors.length < 50) res.errors.push(err);
        else res.errors.length = 50;
      }
      emit(false);
    }
  };
  for await (const chunk of readSql(filePath, (b, t) => { bytes = b; total = t; })) await exec(ss.feed(chunk));
  await exec(ss.end());
  emit(true);
  return res;
}

module.exports = { dumpDatabase, scanSql, runSql, classifyImport, DumpError, listTables };
