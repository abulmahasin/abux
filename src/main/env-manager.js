'use strict';

/**
 * Pengelola berkas .env di server lewat SFTP + exec.
 * Setiap penyimpanan didahului salinan cadangan di samping berkas (izin 600, 10 terakhir disimpan),
 * dan penyimpanan menolak menimpa perubahan orang lain (cek mtime) kecuali disengaja.
 */
const { shq } = require('./server-tools');
const envUtil = require('../shared/env-util');
const { wrapCommand } = require('./deploy');

class EnvError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

const KEEP_BACKUPS = 10;
const BAK_RE = /\.abux-bak-(\d{8}-\d{6})$/;

function checkPath(p) {
  const s = String(p || '');
  if (!s.startsWith('/') || s.length > 512 || /[\0\r\n]/.test(s) || s.split('/').includes('..') || s.endsWith('/')) throw new EnvError('Path berkas harus absolut dan valid.', 'BAD_PATH');
  return s;
}
const dirOf = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
const stamp = (offsetSec = 0) => { const d = new Date(Date.now() + offsetSec * 1000); const z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; };

class EnvManager {
  constructor({ ssh }) { this.ssh = ssh; }

  /** Cari berkas .env di bawah folder (maks kedalaman 4, tanpa node_modules/vendor). */
  async find(sessionId, dir) {
    const d = checkPath(String(dir || '').replace(/\/+$/, '') + '/x').slice(0, -2) || '/';
    const cmd = `find ${shq(d)} -maxdepth 4 \\( -name node_modules -o -name vendor -o -name .git \\) -prune -o -type f \\( -name '.env' -o -name '.env.*' \\) ! -name '*.abux-bak-*' -print 2>/dev/null | head -n 60`;
    const r = await this.ssh.exec(sessionId, cmd);
    return r.stdout.split('\n').map((l) => l.trim()).filter(Boolean).sort();
  }

  async read(sessionId, filePath) {
    const p = checkPath(filePath);
    const f = await this.ssh.sftpReadText(sessionId, p);
    let example = null;
    for (const name of ['.env.example', '.env.sample', '.env.dist']) {
      try { example = { name, content: (await this.ssh.sftpReadText(sessionId, dirOf(p) + '/' + name)).content }; break; } catch (_) { /* tidak ada */ }
    }
    return {
      path: p, content: f.content, mtime: f.mtime, size: f.size, mode: f.mode,
      worldReadable: typeof f.mode === 'number' ? (f.mode & 0o004) !== 0 : false,
      groupReadable: typeof f.mode === 'number' ? (f.mode & 0o040) !== 0 : false,
      duplicates: envUtil.duplicates(f.content),
      missing: example ? envUtil.missingFrom(f.content, example.content) : [],
      exampleName: example ? example.name : null,
    };
  }

  /** Simpan: cadangkan dulu, tulis, atur izin 600 untuk berkas baru, pangkas cadangan lama. */
  async save(sessionId, filePath, content, { expectedMtime, overwrite = false, create = false } = {}) {
    const p = checkPath(filePath);
    if (typeof content !== 'string') throw new EnvError('Isi tidak valid.', 'BAD_INPUT');
    const exists = (await this.ssh.exec(sessionId, `test -f ${shq(p)}`)).code === 0;
    if (!exists && !create) throw new EnvError('Berkas tidak ada lagi di server.', 'GONE');
    let backup = null;
    if (exists) {
      // konflik dicek SEBELUM membuat cadangan agar tidak membuang cadangan lama percuma
      const cur = await this.ssh.sftpReadText(sessionId, p).catch(() => null);
      if (cur && !overwrite && expectedMtime != null && cur.mtime !== expectedMtime) throw new EnvError('Berkas di server berubah sejak Anda membukanya. Muat ulang, atau timpa dengan sengaja.', 'CONFLICT');
      // nama cadangan per detik: bila sudah dipakai (dua simpan dalam detik yang sama), pakai detik berikutnya agar tidak menimpa
      const taken = new Set((await this.backups(sessionId, p)).map((b) => b.name));
      let off = 0; while (taken.has(`${p.split('/').pop()}.abux-bak-${stamp(off)}`) && off < 120) off++;
      backup = `${p}.abux-bak-${stamp(off)}`;
      const r = await this.ssh.exec(sessionId, `cp -p -- ${shq(p)} ${shq(backup)} && chmod 600 -- ${shq(backup)}`);
      if (r.code !== 0) throw new EnvError('Gagal membuat cadangan, penyimpanan dibatalkan: ' + (r.stderr.trim() || 'kode ' + r.code), 'BACKUP_FAILED');
    }
    const w = await this.ssh.sftpWriteText(sessionId, p, content, { overwrite: true });
    if (!exists) await this.ssh.exec(sessionId, `chmod 600 -- ${shq(p)}`);
    await this.ssh.exec(sessionId, `ls -1r -- ${shq(p)}.abux-bak-* 2>/dev/null | tail -n +${KEEP_BACKUPS + 1} | while IFS= read -r f; do rm -f -- "$f"; done`);
    return { mtime: w.mtime, size: w.size, backup: backup ? backup.split('/').pop() : null, created: !exists };
  }

  async backups(sessionId, filePath) {
    const p = checkPath(filePath);
    const r = await this.ssh.exec(sessionId, `ls -1r -- ${shq(p)}.abux-bak-* 2>/dev/null`);
    return r.stdout.split('\n').map((l) => l.trim()).filter(Boolean).map((full) => {
      const m = BAK_RE.exec(full); if (!m) return null;
      const s = m[1];
      return { path: full, name: full.split('/').pop(), at: `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}` };
    }).filter(Boolean);
  }

  async readBackup(sessionId, filePath, backupPath) {
    const p = checkPath(filePath); const b = checkPath(backupPath);
    if (!b.startsWith(p + '.abux-bak-') || !BAK_RE.test(b)) throw new EnvError('Bukan cadangan dari berkas ini.', 'BAD_PATH');
    return { content: (await this.ssh.sftpReadText(sessionId, b)).content };
  }

  async removeBackup(sessionId, filePath, backupPath) {
    const p = checkPath(filePath); const b = checkPath(backupPath);
    if (!b.startsWith(p + '.abux-bak-') || !BAK_RE.test(b)) throw new EnvError('Bukan cadangan dari berkas ini.', 'BAD_PATH');
    await this.ssh.exec(sessionId, `rm -f -- ${shq(b)}`);
    return true;
  }

  /** Perintah sesudah simpan (mis. php artisan config:cache), dijalankan di folder berkas lewat login shell. */
  async runAfter(sessionId, filePath, command) {
    const p = checkPath(filePath);
    const c = String(command || '').trim();
    if (!c) throw new EnvError('Perintah kosong.', 'BAD_INPUT');
    if (c.length > 300 || /[\0\r\n]/.test(c)) throw new EnvError('Perintah terlalu panjang atau berisi baris baru.', 'BAD_INPUT');
    const r = await this.ssh.exec(sessionId, wrapCommand(dirOf(p), c + ' 2>&1'));
    return { code: r.code, output: (r.stdout + r.stderr).slice(-8000) };
  }
}

module.exports = { EnvManager, EnvError, checkPath, KEEP_BACKUPS };
