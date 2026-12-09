'use strict';

/** Pemecah dan pengklasifikasi SQL. Sengaja sederhana dan konservatif. */

/** Pecah skrip menjadi pernyataan; menghormati string, backtick, dan komentar. */
function splitStatements(sql) {
  const out = [];
  let cur = '';
  let i = 0;
  const n = sql.length;
  let quote = null;
  while (i < n) {
    const c = sql[i];
    const d = sql[i + 1];
    if (quote) {
      cur += c;
      if (c === '\\' && quote !== '`' && i + 1 < n) { cur += sql[i + 1]; i += 2; continue; }
      if (c === quote) {
        if (sql[i + 1] === quote) { cur += sql[i + 1]; i += 2; continue; }
        quote = null;
      }
      i++;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; cur += c; i++; continue; }
    if (c === '-' && d === '-' && (sql[i + 2] === ' ' || sql[i + 2] === '\t' || sql[i + 2] === '\n' || sql[i + 2] === undefined || sql[i + 2] === '\r')) {
      while (i < n && sql[i] !== '\n') { cur += sql[i]; i++; }
      continue;
    }
    if (c === '#') { while (i < n && sql[i] !== '\n') { cur += sql[i]; i++; } continue; }
    if (c === '/' && d === '*') {
      const end = sql.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      cur += sql.slice(i, stop);
      i = stop;
      continue;
    }
    if (c === ';') { if (stripNoise(cur).trim()) out.push(cur.trim()); cur = ''; i++; continue; }
    cur += c;
    i++;
  }
  if (stripNoise(cur).trim()) out.push(cur.trim());
  return out;
}

/**
 * Pemecah pernyataan SQL bertahap (streaming) untuk berkas dump besar.
 * Menangani string/identifier berkutip (termasuk antar-potongan), komentar, komentar versi
 * mysqldump bertanda seru (dianggap perintah sungguhan), dan `DELIMITER`.
 */
class StatementStream {
  constructor() {
    this.cur = '';
    this.delim = ';';
    this.mode = 'n'; // n=normal, q=berkutip, l=komentar baris, b=komentar blok, d=awal "--"
    this.quote = '';
    this.esc = false;
    this.prev = '';
    this.star = false;
  }

  /** @returns {string[]} pernyataan lengkap yang selesai pada potongan ini */
  feed(text) {
    const out = [];
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      switch (this.mode) {
        case 'q':
          this.cur += c;
          if (this.esc) this.esc = false;
          else if (c === '\\' && this.quote !== '`') this.esc = true;
          else if (c === this.quote) this.mode = 'n'; // kutip ganda ('') = tutup lalu buka lagi: setara
          break;
        case 'l':
          this.cur += c;
          if (c === '\n') { this.mode = 'n'; this._maybeDelim(); }
          break;
        case 'b':
          this.cur += c;
          if (this.star && c === '/') { this.mode = 'n'; this.star = false; } else this.star = c === '*';
          break;
        case 'd':
          // setelah "--": komentar hanya bila diikuti spasi/kontrol
          if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { this.mode = c === '\n' ? 'n' : 'l'; this.cur += c; } else { this.mode = 'n'; this.cur += c; this.prev = c; this._scan(c, out); }
          break;
        default:
          this._scan(c, out);
      }
    }
    return out;
  }

  _scan(c, out) {
    const dl = this.delim;
    if (c === "'" || c === '"' || c === '`') { this.mode = 'q'; this.quote = c; this.cur += c; this.prev = c; return; }
    if (c === '-' && this.prev === '-' && this.cur.endsWith('-')) { this.cur += c; this.mode = 'd'; this.prev = ''; return; }
    if (c === '*' && this.prev === '/' && this.cur.endsWith('/')) { this.cur += c; this.mode = 'b'; this.star = false; this.prev = ''; return; }
    if (c === '#') { this.cur += c; this.mode = 'l'; this.prev = ''; return; }
    this.cur += c;
    this.prev = c;
    if (c === '\n' && this._maybeDelim()) return;
    if (this.cur.endsWith(dl) && !this._onDelimLine()) {
      const st = this.cur.slice(0, -dl.length).trim();
      this.cur = '';
      if (hasExecutable(st)) out.push(st);
    }
  }

  _onDelimLine() {
    const m = /(^|\n)[ \t]*DELIMITER[ \t]+[^\n]*$/i.exec(this.cur);
    return !!m && !hasExecutable(this.cur.slice(0, m.index + m[1].length));
  }

  /** Baris "DELIMITER x" (hanya didahului komentar/spasi) mengganti pemisah dan dibuang. */
  _maybeDelim(atEnd) {
    const m = /(^|\n)[ \t]*DELIMITER[ \t]+(\S+)[ \t]*(\r?\n|$)$/i.exec(atEnd ? this.cur : this.cur);
    if (!m || (!atEnd && !m[3])) return false;
    const before = this.cur.slice(0, m.index + m[1].length);
    if (hasExecutable(before)) return false;
    this.delim = m[2];
    this.cur = '';
    return true;
  }

  end() {
    this._maybeDelim(true);
    const st = this.cur.trim();
    this.cur = '';
    return hasExecutable(st) ? [st] : [];
  }
}

// Ada isi yang dijalankan? Komentar biasa tidak dihitung; komentar versi (slash-bintang-seru) dihitung.
function hasExecutable(st) {
  if (!st) return false;
  if (/\/\*!|\/\*M!/.test(st)) return true;
  return stripNoise(st).trim() !== '';
}

/** Hapus komentar dan isi string agar analisis kata kunci tidak tertipu. */
function stripNoise(sql) {
  let out = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const d = sql[i + 1];
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      i++;
      while (i < n) {
        if (sql[i] === '\\' && q !== '`') { i += 2; continue; }
        if (sql[i] === q) { if (sql[i + 1] === q) { i += 2; continue; } break; }
        i++;
      }
      i++;
      out += ' ';
      continue;
    }
    if ((c === '-' && d === '-' && (sql[i + 2] === undefined || /\s/.test(sql[i + 2]))) || c === '#') { while (i < n && sql[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const e = sql.indexOf('*/', i + 2); i = e === -1 ? n : e + 2; out += ' '; continue; }
    out += c;
    i++;
  }
  return out;
}

const READ_OK = new Set(['select', 'show', 'describe', 'desc', 'explain', 'use', 'with', 'values', 'table']);

/**
 * @returns {{kind: string, readOnlyOk: boolean, danger: string|null}}
 */
function classify(stmt) {
  const clean = stripNoise(stmt).trim().replace(/\s+/g, ' ');
  const first = (clean.match(/^[a-zA-Z]+/) || [''])[0].toLowerCase();
  let readOnlyOk = READ_OK.has(first);
  const low = clean.toLowerCase();
  // SELECT ... INTO OUTFILE / DUMPFILE / FOR UPDATE bukan pembacaan murni
  if (readOnlyOk && (/\binto\s+(outfile|dumpfile)\b/.test(low) || /\bfor\s+update\b/.test(low) || /\block\s+in\s+share\s+mode\b/.test(low))) readOnlyOk = false;
  // CTE yang berujung pada perubahan data
  if (first === 'with' && /\b(insert|update|delete|replace)\b/.test(low)) readOnlyOk = false;
  if (first === 'explain' && /\b(insert|update|delete|replace)\b/.test(low) && !/^explain\s+(select|insert|update|delete)/.test(low)) readOnlyOk = false;

  let danger = null;
  if (first === 'drop') danger = 'DROP menghapus objek database secara permanen.';
  else if (first === 'truncate') danger = 'TRUNCATE mengosongkan seluruh isi tabel.';
  else if (first === 'alter') danger = 'ALTER mengubah struktur tabel.';
  else if (first === 'rename') danger = 'RENAME mengubah nama objek database.';
  else if (first === 'grant' || first === 'revoke') danger = 'Perintah ini mengubah hak akses database.';
  else if ((first === 'delete' || first === 'update') && !/\bwhere\b/.test(low)) {
    danger = `${first.toUpperCase()} tanpa WHERE akan mengubah SEMUA baris tabel.`;
  }
  // Komentar eksekusi MySQL/MariaDB (/*! ... */, /*M! ... */) tetap dijalankan server padahal tampak seperti komentar.
  if (/\/\*!|\/\*M!/.test(stmt)) {
    readOnlyOk = false;
    danger = danger || 'Perintah berisi komentar eksekusi (/*! ... */) yang tetap dijalankan oleh MySQL/MariaDB. Periksa isinya dulu.';
  }
  return { kind: first, readOnlyOk, danger };
}

module.exports = { splitStatements, stripNoise, classify, StatementStream, hasExecutable };
