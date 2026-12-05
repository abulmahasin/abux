'use strict';

/**
 * Server SSH DEMO untuk belajar tanpa server sungguhan.
 * - Hanya mendengarkan 127.0.0.1, login demo/demo.
 * - TIDAK menjalankan perintah sungguhan: perintah ditafsirkan oleh JavaScript (daftar kecil di bawah).
 * - Berkas hanya ada di folder khusus aplikasi (root); jalur dipetakan sehingga tidak bisa keluar dari folder itu.
 */
const fs = require('fs');
const path = require('path');
const { Server, utils } = require('ssh2');

const { STATUS_CODE, OPEN_MODE } = utils.sftp;
const HOME = '/home/demo';
const HOST = 'server-demo';
const BOOT = Date.now();

const SEED = {
  'catatan.txt': 'Selamat datang di server demo Abux!\nIni server latihan: aman dicoba, tidak terhubung ke server sungguhan.\nCoba: ls, cat catatan.txt, mkdir percobaan, help\n',
  'proyek/index.html': '<!doctype html>\n<html><body><h1>Halo dari server demo</h1></body></html>\n',
  'proyek/app.log': '2026-01-01 08:00:01 INFO  aplikasi mulai\n2026-01-01 08:00:02 INFO  koneksi database OK\n2026-01-01 08:05:10 WARN  respon lambat 1.8s\n2026-01-01 08:09:44 ERROR gagal mengirim email (contoh)\n',
  'proyek/.env.contoh': 'APP_ENV=production\nAPP_DEBUG=false\nDB_HOST=127.0.0.1\n',
};

function seed(root) {
  for (const [rel, text] of Object.entries(SEED)) {
    const f = path.join(root, HOME, rel);
    if (fs.existsSync(f)) continue;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, text);
  }
}

function loadHostKey(file) {
  try { const k = fs.readFileSync(file, 'utf8'); if (!(utils.parseKey(k) instanceof Error)) return k; } catch (_) { /* buat baru */ }
  for (let i = 0; i < 6; i++) {
    const pair = utils.generateKeyPairSync('ed25519');
    if (utils.parseKey(pair.private) instanceof Error || utils.parseKey(pair.public) instanceof Error) continue;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, pair.private, { mode: 0o600 }); } catch (_) { /* abaikan */ }
    return pair.private;
  }
  throw new Error('Gagal membuat host key demo.');
}

/** Pecah baris perintah (mendukung kutip sederhana). */
function tokenize(line) {
  const out = []; let cur = ''; let q = null; let has = false;
  for (const ch of line) {
    if (q) { if (ch === q) q = null; else cur += ch; }
    else if (ch === '"' || ch === "'") { q = ch; has = true; }
    else if (/\s/.test(ch)) { if (cur || has) out.push(cur); cur = ''; has = false; }
    else cur += ch;
  }
  if (cur || has) out.push(cur);
  return out;
}

class Session {
  constructor(root) { this.root = root; this.cwd = HOME; }
  vpath(p) {
    let x = String(p || '.');
    if (x === '~' || x.startsWith('~/')) x = HOME + x.slice(1);
    return path.posix.normalize(x.startsWith('/') ? x : path.posix.join(this.cwd, x));
  }
  real(p) { return path.join(this.root, this.vpath(p)); }
  shown(p) { return p === HOME ? '~' : p.startsWith(HOME + '/') ? '~' + p.slice(HOME.length) : p; }
  prompt() { return `demo@${HOST}:${this.shown(this.cwd)}$ `; }

  /** Jalankan satu baris (mendukung ; dan &&). Mengembalikan {out, err, code, exit?, clear?}. */
  run(line) {
    const res = { out: '', err: '', code: 0 };
    const parts = line.split(/(&&|;)/);
    let ok = true;
    for (let i = 0; i < parts.length; i += 2) {
      const cmd = (parts[i] || '').trim(); const sep = parts[i - 1];
      if (!cmd) continue;
      if (sep === '&&' && !ok) continue;
      const r = this.one(tokenize(cmd));
      res.out += r.out || ''; res.err += r.err || ''; res.code = r.code || 0; ok = res.code === 0;
      if (r.exit) res.exit = true; if (r.clear) res.clear = true;
    }
    return res;
  }

  one(a) {
    const [c, ...args] = a;
    const o = (out, code = 0) => ({ out, code });
    const e = (err, code = 1) => ({ err, code });
    if (!c) return o('');
    const flags = args.filter((x) => x.startsWith('-')).join('');
    const rest = args.filter((x) => !x.startsWith('-'));
    try {
      switch (c) {
        case 'help': return o('Perintah yang tersedia di server demo:\n  ls [-l] [folder]   cat berkas   cd folder   pwd   mkdir folder   touch berkas\n  rm [-r] jalur   echo teks   whoami   hostname   uname   date   uptime   free   df   clear   exit\nSelain itu bisa pakai tab Berkas (SFTP) untuk melihat dan mengubah berkas contoh.\n');
        case 'pwd': return o(this.cwd + '\n');
        case 'whoami': return o('demo\n');
        case 'hostname': return o(HOST + '\n');
        case 'uname': return o(flags.includes('a') ? `Linux ${HOST} 6.1.0-demo #1 SMP x86_64 GNU/Linux\n` : 'Linux\n');
        case 'date': return o(new Date().toString() + '\n');
        case 'echo': return o(args.join(' ') + '\n');
        case 'clear': return { out: '', code: 0, clear: true };
        case 'exit': case 'logout': return { out: 'logout\n', code: 0, exit: true };
        case 'uptime': { const s = Math.floor((Date.now() - BOOT) / 1000) + 86400 * 12; return o(` ${new Date().toTimeString().slice(0, 8)} up ${Math.floor(s / 86400)} days, ${Math.floor(s % 86400 / 3600)}:${String(Math.floor(s % 3600 / 60)).padStart(2, '0')},  1 user,  load average: 0.12, 0.08, 0.05\n`); }
        case 'free': return o('               total        used        free      shared  buff/cache   available\nMem:         4028300      812400     2310200       12000      905700     3050100\nSwap:        2097148           0     2097148\n');
        case 'df': return o('Filesystem     1K-blocks     Used Available Use% Mounted on\n/dev/vda1       51474044 12840200  38633844  25% /\ntmpfs            2014148        0   2014148   0% /dev/shm\n');
        case 'cd': { const t = this.vpath(rest[0] || HOME); if (!fs.existsSync(this.real(t)) || !fs.statSync(this.real(t)).isDirectory()) return e(`bash: cd: ${rest[0]}: Tidak ada berkas atau direktori\n`); this.cwd = t; return o(''); }
        case 'ls': {
          const t = rest[0] || '.'; const p = this.real(t);
          if (!fs.existsSync(p)) return e(`ls: tidak bisa mengakses '${t}': Tidak ada berkas atau direktori\n`, 2);
          let names = fs.statSync(p).isDirectory() ? fs.readdirSync(p) : [path.basename(p)];
          if (!flags.includes('a')) names = names.filter((n) => !n.startsWith('.'));
          names.sort();
          if (!flags.includes('l')) return o(names.join('  ') + (names.length ? '\n' : ''));
          return o(names.map((n) => { let st; try { st = fs.statSync(path.join(fs.statSync(p).isDirectory() ? p : path.dirname(p), n)); } catch (_) { return n; } return `${st.isDirectory() ? 'drwxr-xr-x' : '-rw-r--r--'} 1 demo demo ${String(st.size).padStart(6)} ${st.mtime.toISOString().slice(5, 16).replace('T', ' ')} ${n}`; }).join('\n') + (names.length ? '\n' : ''));
        }
        case 'cat': {
          if (!rest.length) return e('cat: berkas wajib diisi\n');
          let out = '';
          for (const f of rest) { const p = this.real(f); if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) return { out, err: `cat: ${f}: Tidak ada berkas\n`, code: 1 }; out += fs.readFileSync(p, 'utf8'); }
          return o(out);
        }
        case 'mkdir': { if (!rest.length) return e('mkdir: nama folder wajib diisi\n'); for (const d of rest) fs.mkdirSync(this.real(d), { recursive: flags.includes('p') }); return o(''); }
        case 'touch': { for (const f of rest) { const p = this.real(f); if (!fs.existsSync(p)) fs.writeFileSync(p, ''); } return o(''); }
        case 'rm': {
          if (!rest.length) return e('rm: jalur wajib diisi\n');
          for (const f of rest) {
            const v = this.vpath(f);
            if (v === '/' || v === '/home' || v === HOME) return e(`rm: menolak menghapus '${v}' di server demo\n`);
            const p = this.real(f); if (!fs.existsSync(p)) return e(`rm: tidak bisa menghapus '${f}': Tidak ada berkas\n`);
            if (fs.statSync(p).isDirectory() && !flags.includes('r')) return e(`rm: tidak bisa menghapus '${f}': Ini direktori (pakai -r)\n`);
            fs.rmSync(p, { recursive: true, force: true });
          }
          return o('');
        }
        default: return e(`bash: ${c}: perintah tidak tersedia di server demo (ketik "help")\n`, 127);
      }
    } catch (x) { return e(`${c}: ${x.code === 'EEXIST' ? 'sudah ada' : 'gagal'}\n`); }
  }
}

function attrsOf(st) {
  return { mode: st.mode, uid: 1000, gid: 1000, size: st.size, atime: Math.floor(st.atimeMs / 1000), mtime: Math.floor(st.mtimeMs / 1000) };
}

class DemoServer {
  constructor({ dir }) { this.dir = dir; this.root = path.join(dir, 'demo-root'); this.server = null; this.port = 0; this.clients = new Set(); }

  async start() {
    if (this.server) return { port: this.port, user: 'demo', password: 'demo' };
    fs.mkdirSync(this.root, { recursive: true }); seed(this.root);
    const hostKey = loadHostKey(path.join(this.dir, 'demo-hostkey'));
    this.server = new Server({ hostKeys: [hostKey] }, (client) => this._client(client));
    const listen = (port) => new Promise((res, rej) => { this.server.once('error', rej); this.server.listen(port, '127.0.0.1', () => { this.server.removeListener('error', rej); res(); }); });
    try { await listen(22222); } catch (_) { await listen(0); }
    this.server.on('error', () => {});
    this.port = this.server.address().port;
    return { port: this.port, user: 'demo', password: 'demo' };
  }

  stop() { for (const c of this.clients) { try { c.end(); } catch (_) { /* abaikan */ } } this.clients.clear(); if (this.server) { try { this.server.close(); } catch (_) { /* abaikan */ } this.server = null; } }

  _client(client) {
    this.clients.add(client);
    client.on('close', () => this.clients.delete(client));
    client.on('error', () => {});
    client.on('authentication', (ctx) => (ctx.method === 'password' && ctx.username === 'demo' && ctx.password === 'demo' ? ctx.accept() : ctx.reject(['password'])));
    client.on('ready', () => client.on('session', (accept) => {
      const s = accept(); const sess = new Session(this.root);
      s.on('pty', (a) => a && a());
      s.on('window-change', (a) => a && a());
      s.on('shell', (a) => this._shell(a(), sess));
      s.on('exec', (a, _r, info) => {
        const st = a(); const r = sess.run(info.command);
        if (r.out) st.write(r.out); if (r.err) st.stderr.write(r.err);
        try { st.exit(r.code); st.end(); } catch (_) { /* abaikan */ }
      });
      s.on('sftp', (acc) => this._sftp(acc(), sess));
    }));
  }

  _shell(st, sess) {
    let buf = ''; let esc = 0;
    st.write('Selamat datang di SERVER DEMO Abux (latihan, tanpa server sungguhan). Ketik "help".\r\n' + sess.prompt());
    st.on('data', (d) => {
      for (const ch of d.toString('utf8')) {
        if (esc) { if (esc === 1 && ch === '[') { esc = 2; continue; } if (esc === 2 && /[A-Za-z~]/.test(ch)) esc = 0; else if (esc === 1) esc = 0; continue; }
        if (ch === '\x1b') { esc = 1; continue; }
        if (ch === '\r' || ch === '\n') {
          st.write('\r\n'); const line = buf; buf = '';
          const r = sess.run(line);
          if (r.clear) st.write('\x1b[2J\x1b[H');
          if (r.out) st.write(r.out.replace(/\r?\n/g, '\r\n'));
          if (r.err) st.write(r.err.replace(/\r?\n/g, '\r\n'));
          if (r.exit) { try { st.exit(0); st.end(); } catch (_) { /* abaikan */ } return; }
          st.write(sess.prompt());
        } else if (ch === '\x7f' || ch === '\b') { if (buf) { buf = buf.slice(0, -1); st.write('\b \b'); } }
        else if (ch === '\x03') { buf = ''; st.write('^C\r\n' + sess.prompt()); }
        else if (ch === '\x04') { if (!buf) { try { st.write('logout\r\n'); st.exit(0); st.end(); } catch (_) { /* abaikan */ } return; } }
        else if (ch >= ' ' && buf.length < 500) { buf += ch; st.write(ch); }
      }
    });
  }

  _sftp(sftp, sess) {
    const handles = new Map(); let n = 0;
    const real = (p) => sess.real(p);
    const fail = (id, e) => sftp.status(id, e && e.code === 'ENOENT' ? STATUS_CODE.NO_SUCH_FILE : e && (e.code === 'EACCES' || e.code === 'EPERM') ? STATUS_CODE.PERMISSION_DENIED : STATUS_CODE.FAILURE);
    const guard = (p) => { const v = sess.vpath(p); return v !== '/' && v !== '/home' && v !== HOME; };
    sftp.on('REALPATH', (id, p) => { const v = sess.vpath(p === '.' || p === '' ? HOME : p); sftp.name(id, [{ filename: v, longname: v, attrs: {} }]); });
    const doStat = (id, p) => { try { sftp.attrs(id, attrsOf(fs.statSync(real(p)))); } catch (e) { fail(id, e); } };
    sftp.on('STAT', doStat); sftp.on('LSTAT', doStat);
    sftp.on('OPEN', (id, filename, flags) => {
      try {
        let f = 'r';
        if (flags & OPEN_MODE.WRITE) f = (flags & OPEN_MODE.TRUNC) ? 'w' : (flags & OPEN_MODE.APPEND ? 'a' : 'r+');
        if ((flags & OPEN_MODE.CREAT) && f === 'r+') f = fs.existsSync(real(filename)) ? 'r+' : 'w';
        const fd = fs.openSync(real(filename), f); handles.set(++n, { fd }); sftp.handle(id, Buffer.from([n]));
      } catch (e) { fail(id, e); }
    });
    sftp.on('FSTAT', (id, h) => { const x = handles.get(h[0]); if (!x) return sftp.status(id, STATUS_CODE.FAILURE); try { sftp.attrs(id, attrsOf(fs.fstatSync(x.fd))); } catch (e) { fail(id, e); } });
    sftp.on('READ', (id, h, offset, length) => { const x = handles.get(h[0]); if (!x) return sftp.status(id, STATUS_CODE.FAILURE); const buf = Buffer.alloc(length); const r = fs.readSync(x.fd, buf, 0, length, offset); if (r === 0) return sftp.status(id, STATUS_CODE.EOF); sftp.data(id, buf.slice(0, r)); });
    sftp.on('WRITE', (id, h, offset, data) => { const x = handles.get(h[0]); if (!x) return sftp.status(id, STATUS_CODE.FAILURE); fs.writeSync(x.fd, data, 0, data.length, offset); sftp.status(id, STATUS_CODE.OK); });
    sftp.on('SETSTAT', (id) => sftp.status(id, STATUS_CODE.OK));
    sftp.on('FSETSTAT', (id) => sftp.status(id, STATUS_CODE.OK));
    sftp.on('RENAME', (id, a, b) => { try { if (!guard(a)) return sftp.status(id, STATUS_CODE.PERMISSION_DENIED); fs.renameSync(real(a), real(b)); sftp.status(id, STATUS_CODE.OK); } catch (e) { fail(id, e); } });
    sftp.on('REMOVE', (id, p) => { try { fs.unlinkSync(real(p)); sftp.status(id, STATUS_CODE.OK); } catch (e) { fail(id, e); } });
    sftp.on('MKDIR', (id, p) => { try { fs.mkdirSync(real(p)); sftp.status(id, STATUS_CODE.OK); } catch (e) { fail(id, e); } });
    sftp.on('RMDIR', (id, p) => { try { if (!guard(p)) return sftp.status(id, STATUS_CODE.PERMISSION_DENIED); fs.rmdirSync(real(p)); sftp.status(id, STATUS_CODE.OK); } catch (e) { fail(id, e); } });
    sftp.on('OPENDIR', (id, p) => { try { const dir = real(p); handles.set(++n, { dir, names: fs.readdirSync(dir), sent: false }); sftp.handle(id, Buffer.from([n])); } catch (e) { fail(id, e); } });
    sftp.on('READDIR', (id, h) => {
      const x = handles.get(h[0]); if (!x || !x.names) return sftp.status(id, STATUS_CODE.FAILURE);
      if (x.sent) return sftp.status(id, STATUS_CODE.EOF);
      x.sent = true;
      sftp.name(id, x.names.map((nm) => { let a = {}; try { a = attrsOf(fs.lstatSync(path.join(x.dir, nm))); } catch (_) { /* abaikan */ } return { filename: nm, longname: nm, attrs: a }; }));
    });
    sftp.on('CLOSE', (id, h) => { const x = handles.get(h[0]); if (x) { try { if (x.fd != null) fs.closeSync(x.fd); } catch (_) { /* abaikan */ } handles.delete(h[0]); } sftp.status(id, STATUS_CODE.OK); });
  }
}

module.exports = { DemoServer, Session, HOME };
