'use strict';

/**
 * Rilis berversi dengan rollback instan (pola Capistrano):
 *   <base>/releases/<YYYYMMDD-HHMMSS>   tiap deploy = folder baru
 *   <base>/shared/...                   berkas bersama (.env, storage, uploads) yang di-symlink ke tiap rilis
 *   <base>/current -> releases/<rilis>  symlink aktif (diganti atomik)
 * Deploy yang gagal sebelum pengaktifan dibersihkan dan TIDAK menyentuh rilis aktif.
 * Rollback = memindahkan symlink ke rilis lain (hitungan detik, tanpa build ulang).
 * Perintah dibangun di sini dari input yang divalidasi; renderer tidak mengirim shell mentah.
 */
const crypto = require('crypto');
const { shq } = require('./server-tools');
const { wrapCommand } = require('./deploy');

class ReleaseError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const AUTO_RE = /^\d{8}-\d{6}$/;
const TOO_BROAD = new Set(['/', '/etc', '/usr', '/bin', '/sbin', '/lib', '/boot', '/dev', '/proc', '/sys', '/var', '/root', '/home', '/opt', '/srv', '/var/www', '/tmp']);
const OUTPUT_CAP = 64 * 1024;

const stamp = (d = new Date()) => { const z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; };

function validateConfig(c, { needRepo = false } = {}) {
  const cfg = c || {};
  const base = String(cfg.base || '').replace(/\/+$/, '');
  if (!base.startsWith('/') || base.length > 400 || /[\0\r\n]/.test(base) || base.split('/').includes('..') || TOO_BROAD.has(base)) throw new ReleaseError('Folder dasar harus path absolut yang spesifik, mis. /var/www/app (bukan /var/www).', 'BAD_BASE');
  const out = { base, keep: Math.min(20, Math.max(2, parseInt(cfg.keep, 10) || 5)), shared: [], build: [], post: '', repo: '', branch: '' };
  for (const p of Array.isArray(cfg.shared) ? cfg.shared : []) {
    const s = String(p || '').trim().replace(/^\/+/, '').replace(/\/+$/, '');
    if (!s) continue;
    if (s.length > 200 || /[\0\r\n]/.test(s) || s.split('/').some((x) => x === '..' || x === '.' || x === '')) throw new ReleaseError('Path berkas bersama tidak valid: ' + s.slice(0, 60), 'BAD_SHARED');
    out.shared.push(s);
  }
  if (out.shared.length > 30) throw new ReleaseError('Terlalu banyak berkas bersama (maks 30).', 'BAD_SHARED');
  for (const b of Array.isArray(cfg.build) ? cfg.build : []) {
    const s = String(b || '').trim(); if (!s) continue;
    if (s.length > 600 || /[\0\r\n]/.test(s)) throw new ReleaseError('Perintah build harus satu baris (maks 600 karakter).', 'BAD_BUILD');
    out.build.push(s);
  }
  if (out.build.length > 20) throw new ReleaseError('Terlalu banyak langkah build (maks 20).', 'BAD_BUILD');
  const post = String(cfg.post || '').trim();
  if (post.length > 600 || /[\0\r\n]/.test(post)) throw new ReleaseError('Perintah setelah pengaktifan harus satu baris (maks 600 karakter).', 'BAD_POST');
  out.post = post;
  if (needRepo) {
    const repo = String(cfg.repo || '').trim();
    if (!repo || repo.length > 300 || /[\s\0]/.test(repo) || repo.startsWith('-') || !(/^(https:\/\/|ssh:\/\/|git@[\w.-]+:)/.test(repo) || repo.startsWith('/'))) throw new ReleaseError('URL repo tidak valid. Pakai https://…, git@host:user/repo.git, atau ssh://….', 'BAD_REPO');
    const branch = String(cfg.branch || 'main').trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(branch) || branch.includes('..')) throw new ReleaseError('Nama branch tidak valid.', 'BAD_BRANCH');
    out.repo = repo; out.branch = branch;
  }
  return out;
}

const checkName = (n) => { if (!NAME_RE.test(String(n || ''))) throw new ReleaseError('Nama rilis tidak valid.', 'BAD_NAME'); return String(n); };

// ---------- perintah ----------
const INFO_SCRIPT = (base) => `cd ${shq(base)} 2>/dev/null || { echo '##nobase'; exit 0; }
echo '##current'; readlink current 2>/dev/null
echo '##releases'
for d in releases/*/; do [ -d "$d" ] || continue; n=$(basename "$d"); rev=$(git -C "$d" rev-parse --short HEAD 2>/dev/null); msg=$(git -C "$d" log -1 --format=%s 2>/dev/null | cut -c1-80 | tr '\\t' ' '); kb=$(du -sk "$d" 2>/dev/null | cut -f1); mt=$(stat -c %Y "$d" 2>/dev/null || stat -f %m "$d" 2>/dev/null); printf '%s\\t%s\\t%s\\t%s\\t%s\\n' "$n" "$rev" "$msg" "$kb" "$mt"; done
echo '##shared'; ls -A shared 2>/dev/null
echo '##end'`;
const infoCmd = (base) => `sh -c ${shq(INFO_SCRIPT(base))}`;

function parseInfo(stdout) {
  const s = {}; let cur = null;
  for (const line of String(stdout).split('\n')) {
    const m = /^##(\w+)$/.exec(line.trim());
    if (m) { cur = m[1]; s[cur] = []; } else if (cur && line.trim()) s[cur].push(line);
  }
  if (s.nobase) return { exists: false, current: null, releases: [], shared: [] };
  const target = (s.current && s.current[0] ? s.current[0].trim() : '') || null;
  const currentName = target ? target.replace(/\/+$/, '').split('/').pop() : null;
  const releases = (s.releases || []).map((l) => {
    const [name, rev, subject, kb, mt] = l.split('\t');
    return { name, rev: rev || '', subject: subject || '', sizeKb: Number(kb) || 0, mtime: (Number(mt) || 0) * 1000, auto: AUTO_RE.test(name), isCurrent: name === currentName };
  }).sort((a, b) => (a.name < b.name ? 1 : -1));
  return { exists: true, current: currentName, currentTarget: target, releases, shared: (s.shared || []).map((x) => x.trim()) };
}

const relDir = (base, name) => `${base}/releases/${name}`;

function setupCmd(base) { return `mkdir -p ${shq(base + '/releases')} ${shq(base + '/shared')}`; }

function linkSharedCmd(base, name, shared) {
  const parts = [];
  for (const p of shared) {
    const s = shq(`${base}/shared/${p}`); const r = shq(`${base}/releases/${name}/${p}`);
    parts.push(`if [ ! -e ${s} ] && [ -e ${r} ]; then mkdir -p "$(dirname ${s})" && mv ${r} ${s}; fi`);
    parts.push(`if [ -e ${s} ]; then rm -rf ${r}; mkdir -p "$(dirname ${r})"; ln -s ${s} ${r}; else echo ${shq('Peringatan: shared/' + p + ' belum ada, dilewati.')}; fi`);
  }
  return parts.length ? parts.join('\n') : 'echo "(tidak ada berkas bersama)"';
}

/** Ganti symlink "current" secara atomik (rename menimpa symlink). Menolak jika "current" bukan symlink. */
function switchCmd(base, name) {
  const cur = shq(base + '/current'); const tmp = shq(base + '/current.abux-new'); const tgt = shq(relDir(base, name));
  return `if [ -e ${cur} ] && [ ! -L ${cur} ]; then echo ${shq('"current" sudah ada dan BUKAN symlink. Pindahkan/ganti namanya dulu agar Abux bisa mengaturnya.')} >&2; exit 9; fi
test -d ${tgt} || { echo ${shq('Rilis tidak ditemukan.')} >&2; exit 8; }
ln -sfn ${tgt} ${tmp} && mv -Tf ${tmp} ${cur} && echo ${shq('current -> ' + name)}`;
}

function pruneCmd(base, keep) {
  const rel = shq(base + '/releases');
  return `cur=$(basename "$(readlink ${shq(base + '/current')} 2>/dev/null)")
cd ${rel} 2>/dev/null || exit 0
ls -1 | grep -E '^[0-9]{8}-[0-9]{6}$' | sort -r | tail -n +${keep + 1} | while IFS= read -r d; do
  if [ "$d" != "$cur" ]; then rm -rf -- "$d" && echo "dihapus: $d"; fi
done; true`;
}

const cloneCmd = (base, name, repo, branch) => `git clone --depth 1 --branch ${shq(branch)} -- ${shq(repo)} ${shq(relDir(base, name))}`;

// ---------- manajer ----------
class ReleaseManager {
  constructor({ ssh, emit, stepTimeoutMs = 15 * 60 * 1000 }) {
    this.ssh = ssh; this.emit = emit; this.stepTimeoutMs = stepTimeoutMs;
    this.active = new Map(); this.locks = new Set();
  }

  _host(sessionId) {
    const s = this.ssh.sessions.get(sessionId);
    if (!s || s.closed) throw new ReleaseError('Sesi belum terhubung.', 'NO_SESSION');
    return s.hostId;
  }

  async info(sessionId, c) {
    const cfg = validateConfig(c);
    this._host(sessionId);
    const r = await this.ssh.exec(sessionId, infoCmd(cfg.base));
    return parseInfo(r.stdout);
  }

  async setup(sessionId, c) {
    const cfg = validateConfig(c); this._host(sessionId);
    const r = await this.ssh.exec(sessionId, setupCmd(cfg.base));
    if (r.code !== 0) throw new ReleaseError('Gagal membuat struktur: ' + (r.stderr.trim() || 'kode ' + r.code), 'SETUP');
    return true;
  }

  async remove(sessionId, c, name) {
    const cfg = validateConfig(c); this._host(sessionId);
    checkName(name);
    const info = parseInfo((await this.ssh.exec(sessionId, infoCmd(cfg.base))).stdout);
    if (!info.releases.some((x) => x.name === name)) throw new ReleaseError('Rilis tidak ditemukan.', 'NO_RELEASE');
    if (info.current === name) throw new ReleaseError('Rilis aktif tidak boleh dihapus. Aktifkan rilis lain dulu.', 'IS_CURRENT');
    const r = await this.ssh.exec(sessionId, `rm -rf -- ${shq(relDir(cfg.base, name))}`);
    if (r.code !== 0) throw new ReleaseError('Gagal menghapus: ' + r.stderr.trim(), 'REMOVE');
    return true;
  }

  deploy(sessionId, c) { return this._start(sessionId, c, 'deploy'); }
  rollback(sessionId, c, name) { checkName(name); return this._start(sessionId, c, 'rollback', name); }

  cancel(runId) {
    const run = this.active.get(runId);
    if (!run) throw new ReleaseError('Run tidak aktif.', 'NO_RUN');
    run.canceled = true; if (run.cancelFn) run.cancelFn();
    return true;
  }

  _snap(run) {
    return { id: run.id, kind: run.kind, status: run.status, hostId: run.hostId, base: run.base, release: run.release, target: run.target, startedAt: run.startedAt, finishedAt: run.finishedAt, autoRolledBack: run.autoRolledBack, note: run.note, steps: run.steps.map((s) => ({ name: s.name, status: s.status, durationMs: s.durationMs, error: s.error })) };
  }

  async _start(sessionId, c, kind, target) {
    const hostId = this._host(sessionId);
    const cfg = validateConfig(c, { needRepo: kind === 'deploy' });
    if (this.locks.has(hostId)) throw new ReleaseError('Masih ada proses rilis yang berjalan di server ini.', 'BUSY');
    const info = parseInfo((await this.ssh.exec(sessionId, infoCmd(cfg.base))).stdout);
    if (!info.exists) throw new ReleaseError('Struktur rilis belum disiapkan. Klik "Siapkan struktur" dulu.', 'NO_BASE');
    let release = null;
    if (kind === 'deploy') {
      const used = new Set(info.releases.map((x) => x.name));
      for (let k = 0; ; k++) { release = stamp(new Date(Date.now() + k * 1000)); if (!used.has(release)) break; }
    }
    else {
      const t = info.releases.find((x) => x.name === target);
      if (!t) throw new ReleaseError('Rilis tujuan tidak ditemukan di server.', 'NO_RELEASE');
      if (t.isCurrent) throw new ReleaseError('Rilis ini sudah aktif.', 'IS_CURRENT');
      release = target;
    }
    const run = { id: crypto.randomUUID(), kind, status: 'running', hostId, base: cfg.base, release, target: target || null, startedAt: Date.now(), finishedAt: null, canceled: false, cancelFn: null, autoRolledBack: false, note: '', previous: info.current, steps: [] };
    this.active.set(run.id, run); this.locks.add(hostId);
    this.emit('release:event', { type: 'start', run: this._snap(run) });
    this._execute(run, cfg, sessionId).catch((e) => this._end(run, 'failed', e.message));
    return this._snap(run);
  }

  async _step(run, sessionId, name, command, { cwd, raw = false } = {}) {
    const step = { name, status: 'running', startedAt: Date.now(), durationMs: null, error: null };
    run.steps.push(step);
    const idx = run.steps.length - 1;
    this.emit('release:event', { type: 'step-start', runId: run.id, index: idx, name });
    let result;
    try {
      const h = this.ssh.execStream(sessionId, raw ? command : wrapCommand(cwd, command), {
        timeoutMs: this.stepTimeoutMs,
        onData: (d) => this.emit('release:event', { type: 'output', runId: run.id, index: idx, data: d.slice(-OUTPUT_CAP) }),
      });
      run.cancelFn = h.cancel; if (run.canceled) h.cancel();
      result = await h.promise;
    } catch (e) { result = { code: null, error: e.message }; }
    run.cancelFn = null;
    step.durationMs = Date.now() - step.startedAt;
    if (run.canceled || result.canceled) { step.status = 'canceled'; step.error = 'Dibatalkan.'; }
    else if (result.timedOut) { step.status = 'failed'; step.error = 'Waktu habis.'; }
    else if (result.disconnected) { step.status = 'failed'; step.error = 'Koneksi terputus.'; }
    else if (result.code === 0) step.status = 'success';
    else { step.status = 'failed'; step.error = result.error || (result.code == null ? 'Berakhir tanpa kode keluar.' : `Kode keluar ${result.code}.`); }
    this.emit('release:event', { type: 'step-end', runId: run.id, index: idx, status: step.status, error: step.error, durationMs: step.durationMs });
    return step.status === 'success';
  }

  async _execute(run, cfg, sessionId) {
    const { base } = cfg;
    const raw = (s) => `sh -c ${shq(s)}`;
    const switchTo = (name) => raw(switchCmd(base, name));

    if (run.kind === 'rollback') {
      const ok1 = await this._step(run, sessionId, `Aktifkan rilis ${run.release}`, switchTo(run.release), { raw: true });
      if (!ok1) return this._end(run, run.canceled ? 'canceled' : 'failed');
      if (cfg.post) {
        const ok2 = await this._step(run, sessionId, 'Perintah setelah pengaktifan', cfg.post, { cwd: base });
        if (!ok2) return this._end(run, run.canceled ? 'canceled' : 'failed', 'Rilis sudah dialihkan, tetapi perintah setelahnya gagal. Periksa layanan Anda.');
      }
      return this._end(run, 'success');
    }

    // deploy
    const cleanup = async () => { try { await this.ssh.exec(sessionId, `rm -rf -- ${shq(relDir(base, run.release))}`); } catch (_) { /* abaikan */ } };
    const fail = async (note) => { await cleanup(); this._end(run, run.canceled ? 'canceled' : 'failed', note || 'Rilis dibatalkan; rilis aktif tidak berubah.'); };
    if (!(await this._step(run, sessionId, 'Ambil kode', cloneCmd(base, run.release, cfg.repo, cfg.branch), { cwd: base }))) return fail();
    if (cfg.shared.length && !(await this._step(run, sessionId, 'Hubungkan berkas bersama', raw(linkSharedCmd(base, run.release, cfg.shared)), { raw: true }))) return fail();
    for (let i = 0; i < cfg.build.length; i++) {
      if (!(await this._step(run, sessionId, `Build ${i + 1}/${cfg.build.length}: ${cfg.build[i].slice(0, 50)}`, cfg.build[i], { cwd: relDir(base, run.release) }))) return fail();
    }
    if (run.canceled) return fail();
    if (!(await this._step(run, sessionId, 'Aktifkan rilis', switchTo(run.release), { raw: true }))) return fail();
    if (cfg.post) {
      const ok = await this._step(run, sessionId, 'Perintah setelah pengaktifan', cfg.post, { cwd: base });
      if (!ok) {
        if (run.previous && run.previous !== run.release) {
          const back = await this._step(run, sessionId, `Rollback otomatis ke ${run.previous}`, switchTo(run.previous), { raw: true });
          if (back) {
            run.autoRolledBack = true;
            await this._step(run, sessionId, 'Perintah setelah rollback otomatis', cfg.post, { cwd: base });
            return this._end(run, 'failed', `Perintah setelah pengaktifan gagal, Abux mengembalikan ke ${run.previous}. Rilis baru tetap disimpan untuk diperiksa.`);
          }
        }
        return this._end(run, 'failed', 'Perintah setelah pengaktifan gagal dan tidak ada rilis sebelumnya untuk kembali.');
      }
    }
    await this._step(run, sessionId, `Hapus rilis lama (simpan ${cfg.keep})`, raw(pruneCmd(base, cfg.keep)), { raw: true });
    return this._end(run, 'success');
  }

  _end(run, status, note) {
    if (!this.active.has(run.id)) return;
    run.status = status; run.finishedAt = Date.now(); if (note) run.note = note;
    this.active.delete(run.id); this.locks.delete(run.hostId);
    this.emit('release:event', { type: 'end', run: this._snap(run) });
  }
}

module.exports = { ReleaseManager, ReleaseError, validateConfig, parseInfo, infoCmd, setupCmd, switchCmd, pruneCmd, linkSharedCmd, cloneCmd, stamp, AUTO_RE };
