'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_REPO = 'abulmahasin/abux';
const MAX_DOWNLOAD = 700 * 1024 * 1024;
const ASSET_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.(dmg|exe|appimage|deb|zip)$/i;
const SUMS_NAME = /^sha256sums(\.txt)?$/i;

/** Bandingkan versi semver sederhana (abaikan prerelease). 1 jika a>b, -1 jika a<b. */
function compareVersions(a, b) {
  const p = (v) => String(v).replace(/^v/i, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const x = p(a); const y = p(b);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1; }
  return 0;
}

const REPO_RE = /^(?!\.)(?!.*\/\.{1,2}$)[A-Za-z0-9_.-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;

/** Pilih aset unduhan yang cocok dengan platform/arsitektur. */
function pickAsset(assets, platform, arch) {
  const list = (assets || []).filter((a) => !SUMS_NAME.test(String(a.name || ''))).map((a) => ({ name: String(a.name || ''), url: a.browser_download_url, size: a.size, digest: a.digest }));
  const has = (re) => list.find((a) => re.test(a.name.toLowerCase()));
  if (platform === 'darwin') return (arch === 'arm64' ? has(/arm64.*\.dmg$/) : has(/(x64|x86_64|intel).*\.dmg$/) || list.find((a) => /\.dmg$/i.test(a.name) && !/arm64/i.test(a.name))) || has(/\.dmg$/) || null;
  if (platform === 'win32') return has(/\.exe$/) || null;
  return has(/\.appimage$/) || has(/\.deb$/) || null;
}

/**
 * Cek rilis terbaru di GitHub. Hanya BERBICARA ke api.github.com dan hanya mengembalikan tautan
 * halaman rilis (https) — tidak mengunduh atau menjalankan apa pun.
 */
async function checkForUpdate({ repo, current, platform, arch, fetchImpl }) {
  if (!REPO_RE.test(String(repo || '')) || /^OWNER\//.test(repo)) {
    const e = new Error('Repositori rilis belum diatur. Isi di Pengaturan > Pembaruan (contoh: akunmu/abux).'); e.code = 'NO_REPO'; throw e;
  }
  const f = fetchImpl || ((...a) => fetch(...a));
  const res = await f(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Abux' } });
  if (res.status === 404) return { upToDate: true, current, latest: null, note: 'Belum ada rilis di repositori ini.' };
  if (!res.ok) throw new Error(`GitHub menjawab ${res.status}.`);
  const rel = await res.json();
  const latest = String(rel.tag_name || '').replace(/^v/i, '');
  if (!latest) throw new Error('Data rilis tidak valid.');
  const newer = compareVersions(latest, current) > 0;
  const asset = newer ? pickAsset(rel.assets, platform, arch) : null;
  let sha256 = null;
  if (asset) {
    sha256 = parseDigest(asset.digest);
    if (!sha256) {
      const sums = (rel.assets || []).find((a) => SUMS_NAME.test(String(a.name || '')) && String(a.browser_download_url || '').startsWith('https://github.com/'));
      if (sums) { try { const r = await f(sums.browser_download_url, { headers: { 'User-Agent': 'Abux' } }); if (r.ok) sha256 = findSum(await r.text(), asset.name); } catch (_) { /* tanpa checksum → unduh manual */ } }
    }
  }
  const page = typeof rel.html_url === 'string' && rel.html_url.startsWith('https://github.com/') ? rel.html_url : `https://github.com/${repo}/releases/latest`;
  return { upToDate: !newer, current, latest, page, asset: asset && asset.url && asset.url.startsWith('https://github.com/') ? { name: asset.name, url: asset.url, size: Number(asset.size) || 0, sha256 } : null, notes: String(rel.body || '').slice(0, 4000), publishedAt: rel.published_at || null };
}

const HEX64 = /^[a-f0-9]{64}$/;
/** "sha256:abcd…" (kolom digest dari API GitHub) → hex huruf kecil, atau null. */
function parseDigest(d) { const m = /^sha256:([A-Fa-f0-9]{64})$/.exec(String(d || '')); return m ? m[1].toLowerCase() : null; }
/** Cari hash untuk `name` di isi SHA256SUMS ("<hash>  <nama>" atau "<hash> *<nama>"). */
function findSum(text, name) {
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^([A-Fa-f0-9]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  return null;
}

class UpdateError extends Error { constructor(message, code) { super(message); this.code = code; } }

/**
 * Unduh installer hasil cek (bukan masukan bebas dari UI) dan verifikasi SHA-256 SEBELUM diberikan.
 * Berkas ditulis ke `.part` lalu diganti nama hanya bila hash cocok; bila gagal/dibatalkan, tidak ada sisa.
 */
async function downloadUpdate({ asset, repo, dir, fetchImpl, onProgress, signal }) {
  if (!asset || !asset.url || !asset.name) throw new UpdateError('Tidak ada berkas pembaruan untuk platform ini.', 'NO_ASSET');
  if (!REPO_RE.test(String(repo || ''))) throw new UpdateError('Repositori rilis tidak valid.', 'NO_REPO');
  if (!asset.url.startsWith(`https://github.com/${repo}/releases/download/`)) throw new UpdateError('Alamat unduhan bukan dari rilis repositori ini.', 'BAD_URL');
  if (!ASSET_NAME_RE.test(asset.name) || asset.name !== path.basename(asset.name)) throw new UpdateError('Nama berkas pembaruan tidak valid.', 'BAD_NAME');
  if (!HEX64.test(String(asset.sha256 || ''))) throw new UpdateError('Rilis ini tidak menyertakan checksum SHA-256, jadi Abux menolak memasangnya otomatis. Unduh manual dari halaman rilis.', 'NO_HASH');
  fs.mkdirSync(dir, { recursive: true });
  const final = path.join(dir, asset.name);
  const part = final + '.part';
  const f = fetchImpl || ((...a) => fetch(...a));
  const res = await f(asset.url, { headers: { 'User-Agent': 'Abux' }, redirect: 'follow', signal });
  if (!res.ok) throw new UpdateError(`Unduhan ditolak (${res.status}).`, 'HTTP');
  const total = Number(res.headers && res.headers.get && res.headers.get('content-length')) || asset.size || 0;
  if (total > MAX_DOWNLOAD) throw new UpdateError('Berkas terlalu besar.', 'TOO_BIG');
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(part, { mode: 0o600 });
  let received = 0; let last = 0;
  try {
    for await (const chunk of res.body) {
      if (signal && signal.aborted) throw new UpdateError('Unduhan dibatalkan.', 'ABORTED');
      received += chunk.length;
      if (received > MAX_DOWNLOAD) throw new UpdateError('Berkas terlalu besar.', 'TOO_BIG');
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      const now = Date.now();
      if (onProgress && now - last > 120) { last = now; onProgress({ received, total }); }
    }
    await new Promise((resolve, reject) => { out.once('error', reject); out.end(resolve); });
  } catch (e) {
    out.destroy(); try { fs.unlinkSync(part); } catch (_) { /* tidak ada */ }
    if (e instanceof UpdateError) throw e;
    if (signal && signal.aborted) throw new UpdateError('Unduhan dibatalkan.', 'ABORTED');
    throw new UpdateError('Unduhan terputus: ' + (e && e.message ? e.message : e), 'NETWORK');
  }
  const got = hash.digest('hex');
  if (got !== asset.sha256) { try { fs.unlinkSync(part); } catch (_) { /* tidak ada */ } throw new UpdateError('Checksum SHA-256 TIDAK cocok. Berkas dibuang demi keamanan, jangan dipasang.', 'HASH_MISMATCH'); }
  fs.renameSync(part, final);
  if (onProgress) onProgress({ received, total: total || received });
  return { path: final, size: received, sha256: got };
}

/** Apa yang dilakukan setelah unduhan: 'open' (jalankan installer/mount dmg) atau 'reveal' (tampilkan di folder). */
function installAction(platform, name) {
  const n = String(name).toLowerCase();
  if (platform === 'win32' && n.endsWith('.exe')) return 'open';
  if (platform === 'darwin' && n.endsWith('.dmg')) return 'open';
  return 'reveal';
}

module.exports = { compareVersions, pickAsset, checkForUpdate, downloadUpdate, installAction, parseDigest, findSum, UpdateError, DEFAULT_REPO, MAX_DOWNLOAD, REPO_RE };
