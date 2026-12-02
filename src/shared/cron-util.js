'use strict';

/**
 * Utilitas crontab murni (dipakai main dan renderer): parse/serialize berkas crontab dengan mempertahankan
 * komentar dan baris lain, validasi ekspresi, deskripsi dalam bahasa Indonesia, dan hitung jadwal berikutnya.
 * Pekerjaan yang dimatikan dari Abux disimpan sebagai baris komentar berawalan "#abux-off " agar bisa dihidupkan lagi.
 */
(function (root, factory) {
  const m = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = m;
  else root.CronUtil = m;
})(typeof self !== 'undefined' ? self : this, function () {
const OFF = '#abux-off ';
const MACROS = {
  '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *',
};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DOWS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const FIELDS = [
  { name: 'menit', min: 0, max: 59 },
  { name: 'jam', min: 0, max: 23 },
  { name: 'tanggal', min: 1, max: 31 },
  { name: 'bulan', min: 1, max: 12, names: MONTHS, offset: 1 },
  { name: 'hari', min: 0, max: 7, names: DOWS, offset: 0 },
];

class CronError extends Error {}

function num(tok, f) {
  const t = tok.toLowerCase();
  if (f.names) { const i = f.names.indexOf(t); if (i >= 0) return i + f.offset; }
  if (!/^\d+$/.test(t)) throw new CronError(`Nilai "${tok}" tidak valid untuk ${f.name}.`);
  const n = Number(t);
  if (n < f.min || n > f.max) throw new CronError(`${f.name} harus ${f.min}–${f.max} (diberi ${n}).`);
  return n;
}

/** @returns {Set<number>} himpunan nilai; melempar CronError bila tidak valid */
function parseField(str, f) {
  const out = new Set();
  if (!str) throw new CronError(`Kolom ${f.name} kosong.`);
  for (const part of str.split(',')) {
    if (!part) throw new CronError(`Kolom ${f.name} berisi koma ganda.`);
    const [rng, stepS, extra] = part.split('/');
    if (extra !== undefined) throw new CronError(`Kolom ${f.name}: langkah "/" ganda.`);
    let step = 1;
    if (stepS !== undefined) {
      if (!/^\d+$/.test(stepS) || Number(stepS) < 1) throw new CronError(`Langkah "${stepS}" pada ${f.name} tidak valid.`);
      step = Number(stepS);
    }
    let a; let b;
    if (rng === '*') { a = f.min; b = f.name === 'hari' ? 6 : f.max; }
    else if (rng.includes('-')) {
      const [x, y, z] = rng.split('-');
      if (z !== undefined) throw new CronError(`Rentang "${rng}" tidak valid.`);
      a = num(x, f); b = num(y, f);
      if (a > b) throw new CronError(`Rentang ${rng} pada ${f.name} terbalik.`);
    } else { a = num(rng, f); b = stepS !== undefined ? f.max : a; }
    for (let v = a; v <= b; v += step) out.add(f.name === 'hari' && v === 7 ? 0 : v);
  }
  return out;
}

/** Ekspresi 5 kolom atau makro (@daily…, @reboot). */
function parseExpr(expr) {
  const e = String(expr || '').trim();
  if (e === '@reboot') return { reboot: true };
  const full = MACROS[e.toLowerCase()] || e;
  const parts = full.split(/\s+/);
  if (parts.length !== 5) throw new CronError('Jadwal harus 5 kolom: menit jam tanggal bulan hari (atau @daily, @reboot, …).');
  const sets = parts.map((p, i) => parseField(p, FIELDS[i]));
  return { reboot: false, parts, sets, domStar: parts[2].startsWith('*'), dowStar: parts[4].startsWith('*') };
}

function validateExpr(expr) { try { parseExpr(expr); return null; } catch (e) { return e.message; } }

const JOB_RE = /^(@\w+|(?:\S+\s+){4}\S+)\s+(\S[\s\S]*)$/;

/** Uraikan teks crontab menjadi entri berurutan. Baris yang bukan pekerjaan disimpan apa adanya. */
function parse(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.map((raw) => {
    const trimmed = raw.trim();
    if (!trimmed) return { type: 'raw', raw };
    let enabled = true; let body = trimmed;
    if (raw.startsWith(OFF)) { enabled = false; body = raw.slice(OFF.length).trim(); }
    else if (trimmed.startsWith('#')) return { type: 'raw', raw };
    if (/^[A-Za-z_][A-Za-z0-9_]*\s*=/.test(body)) return enabled ? { type: 'raw', raw } : { type: 'raw', raw };
    const m = JOB_RE.exec(body);
    if (!m) return { type: 'raw', raw };
    const expr = m[1];
    if (validateExpr(expr)) return enabled ? { type: 'invalid', raw, error: validateExpr(expr) } : { type: 'raw', raw };
    return { type: 'job', enabled, expr, command: m[2].trim() };
  });
}

function serialize(entries) {
  const out = entries.map((e) => {
    if (e.type === 'job') return (e.enabled === false ? OFF : '') + e.expr.trim() + ' ' + e.command.trim();
    return e.raw;
  });
  return out.join('\n') + '\n';
}

/** Periksa satu pekerjaan sebelum disimpan. Mengembalikan pesan galat atau null. */
function validateJob(j) {
  const err = validateExpr(j.expr);
  if (err) return err;
  const c = String(j.command || '');
  if (!c.trim()) return 'Perintah wajib diisi.';
  if (/[\0\r\n]/.test(c)) return 'Perintah tidak boleh berisi baris baru.';
  if (c.length > 1000) return 'Perintah terlalu panjang (maks 1000 karakter).';
  return null;
}

const pad = (n) => String(n).padStart(2, '0');

/** Hitung beberapa waktu jalan berikutnya. `from` = Date yang field UTC-nya adalah jam dinding server. */
function nextRuns(expr, from, count = 3) {
  const p = parseExpr(expr);
  if (p.reboot) return [];
  const [mi, hr, dom, mon, dow] = p.sets;
  const res = [];
  const start = new Date(from.getTime());
  start.setUTCSeconds(0, 0);
  for (let d = 0; d < 800 && res.length < count; d++) {
    const day = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate() + d));
    if (!mon.has(day.getUTCMonth() + 1)) continue;
    const dm = dom.has(day.getUTCDate()); const dw = dow.has(day.getUTCDay());
    const ok = (!p.domStar && !p.dowStar) ? (dm || dw) : (dm && dw);
    if (!ok) continue;
    for (const h of [...hr].sort((a, b) => a - b)) {
      for (const m of [...mi].sort((a, b) => a - b)) {
        const t = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h, m));
        if (t.getTime() > start.getTime()) { res.push(t); if (res.length >= count) return res; }
      }
    }
  }
  return res;
}

const list = (set) => [...set].sort((a, b) => a - b);
const single = (set) => (set.size === 1 ? [...set][0] : null);
const isStar = (s) => s === '*';

function dayPhrase(set) {
  const a = list(set);
  if (a.length === 7) return null;
  if (a.join() === '1,2,3,4,5') return 'Senin–Jumat';
  if (a.join() === '0,6') return 'Sabtu dan Minggu';
  if (a.length > 1 && a[a.length - 1] - a[0] === a.length - 1) return `${HARI[a[0]]}–${HARI[a[a.length - 1]]}`;
  return a.map((d) => HARI[d]).join(', ');
}

/** Terjemahan jadwal ke kalimat Indonesia. Selalu mengembalikan teks (cadangan: "Jadwal kustom"). */
function describe(expr) {
  let p;
  try { p = parseExpr(expr); } catch (e) { return 'Jadwal tidak valid'; }
  if (p.reboot) return 'Setiap kali server menyala';
  const [mP, hP, dP, moP, wP] = p.parts;
  const [mi, hr, dm, mo, wd] = p.sets;
  const when = [];
  let time;
  if (isStar(mP) && isStar(hP)) time = 'setiap menit';
  else if (/^\*\/\d+$/.test(mP) && isStar(hP)) time = `setiap ${mP.slice(2)} menit`;
  else if (isStar(hP) && single(mi) !== null) time = `pada menit ke-${single(mi)} setiap jam`;
  else if (/^\*\/\d+$/.test(hP) && single(mi) !== null) time = `setiap ${hP.slice(2)} jam (menit ke-${single(mi)})`;
  else if (single(hr) !== null && single(mi) !== null) time = `pukul ${pad(single(hr))}:${pad(single(mi))}`;
  else if (single(mi) !== null && hr.size > 1) time = `pukul ${list(hr).map((h) => `${pad(h)}:${pad(single(mi))}`).join(', ')}`;
  else time = `(menit ${mP}, jam ${hP})`;
  if (!isStar(wP) && dayPhrase(wd)) when.push(dayPhrase(wd));
  if (!isStar(dP)) when.push(`tanggal ${list(dm).length > 6 ? dP : list(dm).join(', ')}`);
  if (!isStar(moP)) when.push(`bulan ${list(mo).map((m) => BULAN[m - 1]).join(', ')}`);
  const lead = when.length ? 'Setiap ' + when.join(', ') : (/^(setiap|pada)/.test(time) ? '' : 'Setiap hari');
  const out = (lead ? lead + ' ' : '') + time;
  return out.trim().replace(/^./, (c) => c.toUpperCase());
}

return { parse, serialize, parseExpr, validateExpr, validateJob, describe, nextRuns, OFF, MACROS, CronError };
});
