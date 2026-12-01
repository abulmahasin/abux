'use strict';

/**
 * Parser/serializer berkas .env yang mempertahankan komentar, baris kosong, urutan, dan
 * baris yang tidak diubah (byte per byte). Hanya baris yang nilainya diubah yang ditulis ulang.
 * Format yang dikenali: KEY=val, export KEY=val, 'tunggal', "ganda" (escape \\ \" \n \r \t \$), komentar " #…".
 */
(function (root, factory) {
  const m = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = m;
  else root.EnvUtil = m;
})(typeof self !== 'undefined' ? self : this, function () {
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const SECRET_RE = /(PASS|SECRET|TOKEN|PRIVATE|CREDENTIAL|API[_-]?KEY|APP[_-]?KEY|ACCESS[_-]?KEY|AUTH|SALT|SIGNING|ENCRYPTION|DSN|WEBHOOK|(^|_)KEY($|_))/i;

const isSecretKey = (k) => SECRET_RE.test(String(k));

function unescapeDouble(s) {
  return s.replace(/\\([\\"nrt$])/g, (_m, c) => ({ n: '\n', r: '\r', t: '\t' }[c] || c));
}

/** Parse nilai setelah "=" pada satu baris. @returns {{value:string, quote:''|'"'|"'", comment:string}} */
function parseValue(rest) {
  const s = rest.replace(/^\s+/, '');
  if (s[0] === '"' || s[0] === "'") {
    const q = s[0];
    let i = 1; let out = '';
    while (i < s.length) {
      const c = s[i];
      if (q === '"' && c === '\\' && i + 1 < s.length) { out += c + s[i + 1]; i += 2; continue; }
      if (q === "'" && c === '\\' && s[i + 1] === "'") { out += "'"; i += 2; continue; }
      if (c === q) break;
      out += c; i++;
    }
    if (i < s.length) return { value: q === '"' ? unescapeDouble(out) : out, quote: q, comment: s.slice(i + 1).trim() };
    // kutip tidak ditutup: anggap nilai biasa
  }
  const m = /\s+#/.exec(s);
  const raw = m ? s.slice(0, m.index) : s;
  return { value: raw.trim(), quote: '', comment: m ? s.slice(m.index).trim() : '' };
}

/** @returns {Array<{type:'blank'|'comment'|'kv'|'other', raw:string, key?:string, value?:string, quote?:string, exported?:boolean, comment?:string}>} */
function parse(text) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.map((raw) => {
    const t = raw.trim();
    if (!t) return { type: 'blank', raw };
    if (t.startsWith('#')) return { type: 'comment', raw };
    const m = /^(\s*)(export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=(.*)$/.exec(raw);
    if (!m) return { type: 'other', raw };
    const v = parseValue(m[4]);
    return { type: 'kv', raw, key: m[3], value: v.value, quote: v.quote, exported: !!m[2], comment: v.comment };
  });
}

function quoteValue(v) {
  const s = String(v);
  if (s === '') return '';
  if (/^[A-Za-z0-9_@%+\-.,:/=]+$/.test(s) && !/^[#]/.test(s)) return s;
  if (!/['\n\r]/.test(s)) return `'${s}'`;
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, '\\$').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t') + '"';
}

function formatLine(e) {
  return `${e.exported ? 'export ' : ''}${e.key}=${quoteValue(e.value)}${e.comment ? ' ' + e.comment : ''}`;
}

/** Entri yang diubah dirender ulang; yang lain memakai baris aslinya. */
function serialize(entries) {
  const out = entries.map((e) => (e.type === 'kv' && (e.dirty || e.raw == null) ? formatLine(e) : e.raw));
  return out.length ? out.join('\n') + '\n' : '';
}

function validateKey(k) {
  if (!KEY_RE.test(String(k))) throw new Error('Nama variabel hanya boleh huruf, angka, "_", "." atau "-" dan tidak boleh diawali angka.');
  return String(k);
}

/** Terapkan perubahan: set/hapus kunci. Kunci baru ditambahkan di akhir. */
function applyChanges(text, { set = {}, remove = [] } = {}) {
  const entries = parse(text);
  const rm = new Set(remove);
  const seen = new Set();
  const out = [];
  for (const e of entries) {
    if (e.type === 'kv') {
      if (rm.has(e.key)) continue;
      if (Object.prototype.hasOwnProperty.call(set, e.key) && !seen.has(e.key)) {
        seen.add(e.key);
        if (String(set[e.key]) !== e.value) { e.value = String(set[e.key]); e.dirty = true; }
      }
    }
    out.push(e);
  }
  for (const [k, v] of Object.entries(set)) {
    if (seen.has(k)) continue;
    validateKey(k);
    out.push({ type: 'kv', key: k, value: String(v), quote: '', exported: false, comment: '', dirty: true });
  }
  return serialize(out);
}

/** Nilai efektif (kunci duplikat: yang terakhir menang, seperti kebanyakan loader). */
function toMap(text) {
  const m = new Map();
  for (const e of parse(text)) if (e.type === 'kv') m.set(e.key, e.value);
  return m;
}

function diff(aText, bText) {
  const a = toMap(aText); const b = toMap(bText);
  const added = []; const removed = []; const changed = [];
  for (const [k, v] of b) { if (!a.has(k)) added.push(k); else if (a.get(k) !== v) changed.push(k); }
  for (const k of a.keys()) if (!b.has(k)) removed.push(k);
  return { added: added.sort(), removed: removed.sort(), changed: changed.sort() };
}

/** Kunci yang ada di contoh (.env.example) tetapi tidak ada di .env. */
function missingFrom(envText, exampleText) {
  const have = toMap(envText);
  return [...toMap(exampleText).keys()].filter((k) => !have.has(k)).sort();
}

function duplicates(text) {
  const seen = new Set(); const dup = new Set();
  for (const e of parse(text)) if (e.type === 'kv') { if (seen.has(e.key)) dup.add(e.key); seen.add(e.key); }
  return [...dup].sort();
}

return { parse, serialize, applyChanges, toMap, diff, missingFrom, duplicates, isSecretKey, quoteValue, validateKey, KEY_RE };
});
