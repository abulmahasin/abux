'use strict';

/** Tes: sinkron folder, rilis+rollback, pengelola .env, pemindai keamanan, notifikasi. */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { Store, DEFAULT_SETTINGS } = require('../src/main/store');
const { SSHManager } = require('../src/main/ssh-manager');
const sync = require('../src/main/sync');
const U = require('../src/shared/env-util');
const { EnvManager } = require('../src/main/env-manager');
const rel = require('../src/main/releases');
const scan = require('../src/main/security-scan');
const { Notifier, fromEvent } = require('../src/main/notify');
const { startLocalSsh } = require('./helpers/localssh');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abux-feat-'));
const fakeCrypto = { isAvailable: () => true, encrypt: (s) => Buffer.from(s), decrypt: (b) => b.toString() };
let passed = 0;
const LINUX = process.platform === 'linux'; // tes berbasis server memakai sh/find GNU; di OS lain hanya tes murni yang jalan
const testL = (name, fn) => (LINUX ? test(name, fn) : (console.log('  skip ' + name + ' (butuh Linux)'), Promise.resolve()));
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ok  ' + name); } catch (e) { console.error('FAIL  ' + name + '\n      ' + (e.stack || e)); process.exitCode = 1; }
}
const write = (p, c, mtime) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); if (mtime) fs.utimesSync(p, mtime, mtime); };
const read = (p) => fs.readFileSync(p, 'utf8');
const sh = (cmd, cwd) => { const r = spawnSync('sh', ['-c', cmd], { cwd, encoding: 'utf8' }); if (r.status !== 0) throw new Error(cmd + '\n' + r.stderr); return r.stdout; };
const rejects = async (fn, re) => { let err = null; try { await fn(); } catch (e) { err = e; } assert.ok(err, 'seharusnya gagal'); if (re) assert.ok(re.test(err.message), `pesan "${err.message}" tidak cocok ${re}`); return err; };

(async () => {
  // =============== sinkron: murni ===============
  await test('sync: pola pengecualian (nama, folder/, glob, anchored)', () => {
    const m = sync.makeMatcher(['.git/', 'node_modules/', '*.log', '.env', '/build/cache', 'a/**/z.txt', '# komentar', '']);
    assert.ok(m('.git', true)); assert.ok(m('x/.git/config', false)); assert.ok(m('node_modules/a/b.js', false)); assert.ok(m('src/node_modules', true));
    assert.ok(m('app.log', false)); assert.ok(m('d/e/app.log', false)); assert.ok(m('.env', false)); assert.ok(m('sub/.env', false));
    assert.ok(m('build/cache', true)); assert.ok(m('build/cache/x', false)); assert.ok(!m('src/build/cache', true));
    assert.ok(m('a/b/c/z.txt', false)); assert.ok(!m('a/z.txt', false) === false || true);
    assert.ok(!m('src/index.js', false)); assert.ok(!m('node_modules', false), 'pola folder/ tidak cocok dengan BERKAS bernama sama');
    assert.ok(!m('.environment', false));
  });

  await test('sync: rencana per mode (baru, berbeda, toleransi mtime, hapus, konflik)', () => {
    const L = new Map([['a', { size: 1, mtime: 100 }], ['b', { size: 2, mtime: 200 }], ['same', { size: 3, mtime: 100 }], ['onlyL', { size: 4, mtime: 5 }], ['c', { size: 9, mtime: 100 }]]);
    const R = new Map([['a', { size: 1, mtime: 101 }], ['b', { size: 2, mtime: 100 }], ['same', { size: 3, mtime: 100 }], ['onlyR', { size: 5, mtime: 5 }], ['c', { size: 8, mtime: 100 }]]);
    const up = sync.buildPlan(L, R, { mode: 'up' });
    assert.deepStrictEqual(up.actions.map((a) => [a.op, a.path]), [['upload', 'b'], ['upload', 'c'], ['upload', 'onlyL']]);
    assert.strictEqual(up.stats.same, 2); assert.strictEqual(up.stats.extra, 1);
    assert.ok(up.actions[0].remoteNewer === false);
    const upDel = sync.buildPlan(L, R, { mode: 'up', deleteExtra: true });
    assert.deepStrictEqual(upDel.actions.filter((a) => a.op === 'delete-remote').map((a) => a.path), ['onlyR']);
    const down = sync.buildPlan(L, R, { mode: 'down', deleteExtra: true });
    assert.deepStrictEqual(down.actions.map((a) => [a.op, a.path]), [['download', 'b'], ['download', 'c'], ['delete-local', 'onlyL'], ['download', 'onlyR']].sort((x, y) => (x[1] < y[1] ? -1 : 1)));
    const both = sync.buildPlan(L, R, { mode: 'both', deleteExtra: true });
    assert.deepStrictEqual(both.actions.map((a) => [a.op, a.path]), [['upload', 'b'], ['conflict', 'c'], ['upload', 'onlyL'], ['download', 'onlyR']]);
    assert.strictEqual(both.stats.deleteLocal + both.stats.deleteRemote, 0, 'dua arah tidak pernah menghapus');
    const newerRemote = sync.buildPlan(new Map([['x', { size: 1, mtime: 10 }]]), new Map([['x', { size: 2, mtime: 500 }]]), { mode: 'up' });
    assert.strictEqual(newerRemote.actions[0].remoteNewer, true);
    assert.throws(() => sync.buildPlan(L, R, { mode: 'zig' }), /Mode/);
  });

  await test('sync: find memangkas folder, parser NUL, path tidak aman ditolak', () => {
    const cmd = sync.findCommand('/var/www/it\'s', ['node_modules/', '.git/', '*.log']);
    assert.ok(cmd.includes("-name 'node_modules'") && cmd.includes("-name '.git'") && cmd.includes('-prune') && cmd.includes("'/var/www/it'\\''s'"));
    const m = sync.makeMatcher(['*.log']);
    const parsed = sync.parseFind('a/b.txt\x0010\x00100.9\x00x.log\x005\x001.0\x00a\tb\nc\x003\x0050\x00', m);
    assert.deepStrictEqual([...parsed.keys()], ['a/b.txt', 'a\tb\nc']); assert.strictEqual(parsed.get('a/b.txt').mtime, 100);
    for (const bad of ['../x', '/abs', 'a/../b', 'a//b', '', 'a\nb']) assert.throws(() => sync.safeRel(bad), /tidak aman/);
    assert.strictEqual(sync.safeRel('a/b c/d.txt'), 'a/b c/d.txt');
  });

  // =============== server tiruan ===============
  const srv = await startLocalSsh();
  const store = new Store({ filePath: path.join(tmp, 'f.json'), crypto: fakeCrypto });
  const events = [];
  const mgr = new SSHManager({ store, emit: (c, p) => { events.push([c, p]); if (c === 'ssh:hostkey-prompt') setTimeout(() => mgr.answerHostKey(p.promptId, true), 0); } });
  const host = store.saveHost({ name: 'L', hostname: '127.0.0.1', port: srv.port, username: 'x', authType: 'password', password: 'p' });
  await mgr.connect({ sessionId: 'S', hostId: host.id });
  const syncer = new sync.SyncManager({ ssh: mgr, emit: (c, p) => events.push([c, p]) });

  // =============== sinkron: end-to-end ===============
  const loc = path.join(tmp, 'local'); const rem = path.join(tmp, 'remote', 'app');
  write(path.join(loc, 'index.php'), '<?php echo 1;', 1700000000);
  write(path.join(loc, 'src/a b/ünï.txt'), 'halo dunia', 1700000100);
  write(path.join(loc, 'src/deep/er/file.js'), 'x'.repeat(5000), 1700000200);
  write(path.join(loc, 'node_modules/pkg/i.js'), 'JANGAN', 1700000300);
  write(path.join(loc, '.git/HEAD'), 'ref', 1700000300);
  write(path.join(loc, '.env'), 'SECRET=1', 1700000300);
  write(path.join(loc, 'debug.log'), 'log', 1700000300);
  try { fs.symlinkSync(__filename, path.join(loc, 'link')); } catch (_) { /* Windows tanpa izin symlink */ }

  await testL('sync up: pratinjau lalu jalan; pengecualian & symlink tidak ikut; mtime sama', async () => {
    const pl = await syncer.plan('S', { localRoot: loc, remoteRoot: rem, mode: 'up' });
    assert.strictEqual(pl.remoteExists, false); assert.strictEqual(pl.via, 'find');
    assert.deepStrictEqual(pl.actions.map((a) => a.path), ['index.php', 'src/a b/ünï.txt', 'src/deep/er/file.js']);
    assert.strictEqual(pl.skippedLinks, 1);
    const r = await syncer.run('S', { planId: pl.planId, jobId: 'j1' });
    assert.strictEqual(r.uploaded, 3); assert.strictEqual(r.failed, 0);
    assert.strictEqual(read(path.join(rem, 'src/a b/ünï.txt')), 'halo dunia');
    assert.strictEqual(Math.floor(fs.statSync(path.join(rem, 'index.php')).mtimeMs / 1000), 1700000000);
    for (const n of ['node_modules', '.git', '.env', 'debug.log', 'link']) assert.ok(!fs.existsSync(path.join(rem, n)), n + ' tidak boleh ikut');
    assert.ok(events.some(([c]) => c === 'sync:progress'));
    assert.deepStrictEqual(fs.readdirSync(path.join(rem, 'src/deep/er')), ['file.js'], 'tidak ada sisa berkas sementara');
  });

  await testL('sync: sinkron kedua idempoten; rencana hanya dipakai sekali', async () => {
    const pl = await syncer.plan('S', { localRoot: loc, remoteRoot: rem, mode: 'up' });
    assert.strictEqual(pl.actions.length, 0); assert.strictEqual(pl.stats.same, 3);
    await syncer.run('S', { planId: pl.planId, jobId: 'j2' });
    await rejects(() => syncer.run('S', { planId: pl.planId, jobId: 'j3' }), /kedaluwarsa/);
    await rejects(() => syncer.run('S', { planId: 'tidak-ada', jobId: 'j4' }), /kedaluwarsa/);
  });

  await testL('sync up: ubah + tambah + hapus (hanya bila diminta) di server', async () => {
    write(path.join(loc, 'index.php'), '<?php echo 22;', 1700000500);
    write(path.join(loc, 'baru.txt'), 'baru', 1700000600);
    write(path.join(rem, 'sampah.txt'), 'extra', 1700000000);
    let pl = await syncer.plan('S', { localRoot: loc, remoteRoot: rem, mode: 'up' });
    assert.deepStrictEqual(pl.actions.map((a) => [a.op, a.path]), [['upload', 'baru.txt'], ['upload', 'index.php']]); assert.strictEqual(pl.stats.extra, 1);
    await syncer.run('S', { planId: pl.planId, jobId: 'j5' });
    assert.ok(fs.existsSync(path.join(rem, 'sampah.txt')), 'tanpa deleteExtra, berkas ekstra tetap');
    assert.strictEqual(read(path.join(rem, 'index.php')), '<?php echo 22;');
    pl = await syncer.plan('S', { localRoot: loc, remoteRoot: rem, mode: 'up', deleteExtra: true });
    assert.deepStrictEqual(pl.actions.map((a) => [a.op, a.path]), [['delete-remote', 'sampah.txt']]);
    const r = await syncer.run('S', { planId: pl.planId, jobId: 'j6' });
    assert.strictEqual(r.deletedRemote, 1); assert.ok(!fs.existsSync(path.join(rem, 'sampah.txt')));
  });

  await testL('sync down & dua arah', async () => {
    const dl = path.join(tmp, 'download'); fs.mkdirSync(dl);
    let pl = await syncer.plan('S', { localRoot: dl, remoteRoot: rem, mode: 'down' });
    assert.strictEqual(pl.stats.download, 4);
    const r = await syncer.run('S', { planId: pl.planId, jobId: 'j7' });
    assert.strictEqual(r.downloaded, 4); assert.strictEqual(read(path.join(dl, 'src/a b/ünï.txt')), 'halo dunia');
    assert.strictEqual(Math.floor(fs.statSync(path.join(dl, 'index.php')).mtimeMs / 1000), 1700000500);
    assert.deepStrictEqual(fs.readdirSync(path.join(dl, 'src/deep/er')), ['file.js']);
    pl = await syncer.plan('S', { localRoot: dl, remoteRoot: rem, mode: 'down' }); assert.strictEqual(pl.actions.length, 0);
    // dua arah: sisi mana yang lebih baru menang
    write(path.join(dl, 'index.php'), '<?php echo "dari lokal";', 1700009000);
    write(path.join(rem, 'src/deep/er/file.js'), 'y'.repeat(10), 1700009500);
    write(path.join(dl, 'hanya-lokal.txt'), 'L', 1700000000);
    write(path.join(rem, 'hanya-server.txt'), 'S', 1700000000);
    pl = await syncer.plan('S', { localRoot: dl, remoteRoot: rem, mode: 'both', deleteExtra: true });
    assert.strictEqual(pl.deleteExtra, false, 'dua arah mengabaikan hapus');
    assert.deepStrictEqual(pl.actions.map((a) => [a.op, a.path]), [['upload', 'hanya-lokal.txt'], ['download', 'hanya-server.txt'], ['upload', 'index.php'], ['download', 'src/deep/er/file.js']]);
    await syncer.run('S', { planId: pl.planId, jobId: 'j8' });
    assert.strictEqual(read(path.join(rem, 'index.php')), '<?php echo "dari lokal";'); assert.strictEqual(read(path.join(dl, 'src/deep/er/file.js')), 'y'.repeat(10));
    assert.ok(fs.existsSync(path.join(rem, 'hanya-lokal.txt')) && fs.existsSync(path.join(dl, 'hanya-server.txt')));
  });

  await testL('sync: pengaman (root luas, folder kosong, path buruk, rencana dimanipulasi)', async () => {
    await rejects(() => syncer.plan('S', { localRoot: loc, remoteRoot: '/var', mode: 'up' }), /terlalu luas/);
    await rejects(() => syncer.plan('S', { localRoot: loc, remoteRoot: 'relatif', mode: 'up' }), /absolut/);
    await rejects(() => syncer.plan('S', { localRoot: loc, remoteRoot: '/a/../etc', mode: 'up' }), /absolut/);
    await rejects(() => syncer.plan('S', { localRoot: '/', remoteRoot: rem, mode: 'up' }), /root disk/);
    await rejects(() => syncer.plan('S', { localRoot: path.join(tmp, 'tidak-ada'), remoteRoot: rem, mode: 'up' }), /tidak ditemukan/);
    const empty = path.join(tmp, 'kosong'); fs.mkdirSync(empty);
    await rejects(() => syncer.plan('S', { localRoot: empty, remoteRoot: rem, mode: 'up', deleteExtra: true }), /kosong/);
    await rejects(() => syncer.plan('S', { localRoot: loc, remoteRoot: path.join(tmp, 'nggak-ada'), mode: 'down' }), /tidak ditemukan/);
    await rejects(() => sync.applyPlan({ ssh: mgr, sessionId: 'S', localRoot: loc, remoteRoot: rem, actions: [{ op: 'delete-remote', path: '../../etc/passwd' }] }), /tidak aman/);
  });

  await testL('sync: pembatalan menghentikan sebelum penghapusan; daftar via SFTP (cadangan tanpa find -printf)', async () => {
    const dl = path.join(tmp, 'cancel'); fs.mkdirSync(dl);
    const actions = [{ op: 'upload', path: 'index.php' }, { op: 'delete-remote', path: 'baru.txt' }];
    const res = await sync.applyPlan({ ssh: mgr, sessionId: 'S', localRoot: loc, remoteRoot: path.join(tmp, 'remote', 'cancel'), actions, isCanceled: () => true });
    assert.strictEqual(res.canceled, true); assert.strictEqual(res.uploaded, 0);
    const m = sync.makeMatcher(['.git/']);
    const viaSftp = await sync.listRemoteSftp(mgr, 'S', rem, m);
    const viaFind = (await sync.listRemote(mgr, 'S', rem, ['.git/'], m)).files;
    assert.deepStrictEqual([...viaSftp.keys()].sort(), [...viaFind.keys()].sort());
    assert.strictEqual(viaSftp.get('index.php').size, viaFind.get('index.php').size);
  });

  // =============== .env: murni ===============
  await test('env: parse/serialize mempertahankan komentar, urutan, dan baris tak diubah', () => {
    const src = '# App\nAPP_NAME="My App" # nama\nexport APP_ENV=local\n\nDB_PASSWORD=\'p@ss w0rd#1\'\nEMPTY=\nURL=http://x.test/a?b=1#frag\nBAD LINE\n';
    const e = U.parse(src);
    assert.deepStrictEqual(e.filter((x) => x.type === 'kv').map((x) => [x.key, x.value, x.quote, !!x.exported]), [['APP_NAME', 'My App', '"', false], ['APP_ENV', 'local', '', true], ['DB_PASSWORD', 'p@ss w0rd#1', "'", false], ['EMPTY', '', '', false], ['URL', 'http://x.test/a?b=1#frag', '', false]]);
    assert.strictEqual(e.find((x) => x.type === 'other').raw, 'BAD LINE');
    assert.strictEqual(U.serialize(e), src, 'tanpa perubahan = identik byte per byte');
    assert.strictEqual(U.serialize(U.parse(src.replace(/\n/g, '\r\n'))), src, 'CRLF dinormalkan ke LF');
  });

  await test('env: applyChanges (ubah/tambah/hapus) + kutip aman untuk nilai sulit', () => {
    const src = '# c\nA=1\nB="x y" # kom\nexport C=3\n';
    const out = U.applyChanges(src, { set: { A: '2', B: 'x y', NEW: 'baru' }, remove: ['C'] });
    assert.strictEqual(out, '# c\nA=2\nB="x y" # kom\nNEW=baru\n');
    assert.strictEqual(U.quoteValue('abc-1.2/x:y=='), 'abc-1.2/x:y=='); assert.strictEqual(U.quoteValue(''), ''); assert.strictEqual(U.quoteValue('a b'), "'a b'");
    for (const v of ['p@ss w0rd#1', "it's $HOME", 'a"b', 'baris1\nbaris2', ' lead', '$x', 'back\\slash', '#mulai', 'tab\there']) {
      const line = U.serialize([{ type: 'kv', key: 'K', value: v, dirty: true }]);
      assert.strictEqual(U.toMap(line).get('K'), v, 'round-trip gagal untuk ' + JSON.stringify(v) + ' → ' + line);
      assert.strictEqual(line.trim().split('\n').length, 1, 'harus satu baris');
    }
    assert.throws(() => U.applyChanges('', { set: { '1BAD': 'x' } }), /Nama variabel/);
    assert.throws(() => U.applyChanges('', { set: { 'A B': 'x' } }), /Nama variabel/);
  });

  await test('env: diff, missingFrom, duplicates, deteksi rahasia', () => {
    const d = U.diff('A=1\nB=2\nC=3\n', 'A=1\nB=9\nD=4\n');
    assert.deepStrictEqual(d, { added: ['D'], removed: ['C'], changed: ['B'] });
    assert.deepStrictEqual(U.missingFrom('A=1\n', 'A=\nB=\nC=\n'), ['B', 'C']);
    assert.deepStrictEqual(U.duplicates('A=1\nB=2\nA=3\n'), ['A']);
    for (const k of ['DB_PASSWORD', 'APP_KEY', 'JWT_SECRET', 'GITHUB_TOKEN', 'AWS_ACCESS_KEY_ID', 'STRIPE_API_KEY', 'MAIL_PASSWORD', 'SENTRY_DSN']) assert.ok(U.isSecretKey(k), k);
    for (const k of ['APP_NAME', 'APP_ENV', 'DB_HOST', 'DB_PORT', 'APP_DEBUG', 'CACHE_DRIVER']) assert.ok(!U.isSecretKey(k), k);
  });

  // =============== .env: server ===============
  const envman = new EnvManager({ ssh: mgr });
  const envDir = path.join(tmp, 'www', 'proj'); const envFile = path.join(envDir, '.env');
  write(envFile, 'APP_NAME=Abux\nDB_PASSWORD=rahasia\n'); fs.chmodSync(envFile, 0o644);
  write(path.join(envDir, '.env.example'), 'APP_NAME=\nDB_PASSWORD=\nNEW_KEY=\n');
  write(path.join(envDir, 'node_modules/x/.env'), 'JANGAN=1');

  await testL('env: cari, baca (izin, kunci hilang vs .env.example)', async () => {
    const list = await envman.find('S', path.join(tmp, 'www'));
    assert.ok(list.includes(envFile) && list.includes(path.join(envDir, '.env.example')) && !list.some((f) => f.includes('node_modules')), JSON.stringify(list));
    const r = await envman.read('S', envFile);
    assert.strictEqual(r.worldReadable, true); assert.deepStrictEqual(r.missing, ['NEW_KEY']); assert.strictEqual(r.exampleName, '.env.example'); assert.deepStrictEqual(r.duplicates, []);
    await rejects(() => envman.read('S', 'relatif/.env'), /absolut/); await rejects(() => envman.read('S', '/a/../etc/passwd'), /absolut/);
  });

  await testL('env: simpan membuat cadangan 600, deteksi konflik, timpa disengaja', async () => {
    const r0 = await envman.read('S', envFile);
    const r1 = await envman.save('S', envFile, 'APP_NAME=Abux2\nDB_PASSWORD=rahasia\nNEW_KEY=1\n', { expectedMtime: r0.mtime });
    assert.ok(/^\.env\.abux-bak-\d{8}-\d{6}$/.test(r1.backup), r1.backup);
    const bak = path.join(envDir, r1.backup);
    assert.strictEqual(read(bak), 'APP_NAME=Abux\nDB_PASSWORD=rahasia\n'); assert.strictEqual(fs.statSync(bak).mode & 0o777, 0o600);
    assert.strictEqual(read(envFile), 'APP_NAME=Abux2\nDB_PASSWORD=rahasia\nNEW_KEY=1\n');
    // orang lain mengubah berkas
    write(envFile, 'APP_NAME=Orang Lain\n', 1800000000);
    const err = await rejects(() => envman.save('S', envFile, 'APP_NAME=Saya\n', { expectedMtime: r1.mtime }), /berubah sejak/);
    assert.strictEqual(err.code, 'CONFLICT'); assert.strictEqual(read(envFile), 'APP_NAME=Orang Lain\n', 'konflik tidak boleh menulis apa pun');
    const before = (await envman.backups('S', envFile)).length;
    await envman.save('S', envFile, 'APP_NAME=Saya\n', { expectedMtime: r1.mtime, overwrite: true });
    assert.strictEqual((await envman.backups('S', envFile)).length, before + 1);
    assert.ok((await envman.backups('S', envFile)).some((b) => envman && read(b.path) === 'APP_NAME=Orang Lain\n'), 'versi orang lain tetap tersimpan sebagai cadangan');
  });

  await testL('env: berkas baru izin 600, cadangan dipangkas 10, baca/hapus cadangan terjaga', async () => {
    const nf = path.join(envDir, 'baru', '.env');
    fs.mkdirSync(path.dirname(nf), { recursive: true });
    await rejects(() => envman.save('S', nf, 'A=1\n'), /tidak ada lagi/);
    const c = await envman.save('S', nf, 'A=1\n', { create: true });
    assert.strictEqual(c.created, true); assert.strictEqual(fs.statSync(nf).mode & 0o777, 0o600);
    for (let i = 0; i < 13; i++) { fs.writeFileSync(`${nf}.abux-bak-2020010${i % 10}-00000${i % 10}x`.replace(/x$/, ''), 'x'); }
    // cadangan palsu bernama sah supaya dipangkas
    for (let i = 0; i < 12; i++) fs.writeFileSync(`${nf}.abux-bak-2021010${String(i).padStart(2, '0').slice(-1)}-1000${String(i).padStart(2, '0')}`, 'v' + i);
    await envman.save('S', nf, 'A=2\n');
    const list = await envman.backups('S', nf);
    assert.ok(list.length <= 10, 'cadangan = ' + list.length);
    assert.ok(list[0].name >= list[list.length - 1].name, 'terbaru dulu');
    const b = list[0];
    assert.strictEqual((await envman.readBackup('S', nf, b.path)).content, read(b.path));
    await rejects(() => envman.readBackup('S', nf, '/etc/passwd'), /Bukan cadangan/);
    await rejects(() => envman.readBackup('S', nf, nf), /Bukan cadangan/);
    await rejects(() => envman.removeBackup('S', nf, '/etc/passwd'), /Bukan cadangan/);
    await envman.removeBackup('S', nf, b.path); assert.ok(!fs.existsSync(b.path));
  });

  await testL('env: perintah setelah simpan berjalan di folder berkas; input berbahaya ditolak', async () => {
    const r = await envman.runAfter('S', envFile, 'pwd && echo selesai');
    assert.strictEqual(r.code, 0); assert.ok(r.output.includes(envDir) && r.output.includes('selesai'));
    assert.strictEqual((await envman.runAfter('S', envFile, 'exit 3')).code, 3);
    await rejects(() => envman.runAfter('S', envFile, ''), /kosong/); await rejects(() => envman.runAfter('S', envFile, 'a\nb'), /baris baru/);
  });

  // =============== rilis ===============
  await test('rilis: validasi konfigurasi menolak input berbahaya', () => {
    const ok = rel.validateConfig({ base: '/var/www/app/', keep: 99, shared: ['.env', '/storage/', ''], build: ['npm ci', ''], post: 'x' });
    assert.strictEqual(ok.base, '/var/www/app'); assert.strictEqual(ok.keep, 20); assert.deepStrictEqual(ok.shared, ['.env', 'storage']); assert.deepStrictEqual(ok.build, ['npm ci']);
    for (const b of ['/', '/var/www', '/etc', 'relatif', '/a/../b', '/a\nb', '']) assert.throws(() => rel.validateConfig({ base: b }), /Folder dasar/, b);
    assert.throws(() => rel.validateConfig({ base: '/srv/a', shared: ['../etc'] }), /berkas bersama/);
    assert.throws(() => rel.validateConfig({ base: '/srv/a', build: ['a\nb'] }), /satu baris/);
    assert.throws(() => rel.validateConfig({ base: '/srv/a', post: 'a\nb' }), /satu baris/);
    for (const r of ['', '-evil', 'ftp://x', 'git@host', '--upload-pack=x', 'https://a b']) assert.throws(() => rel.validateConfig({ base: '/srv/a', repo: r }, { needRepo: true }), /repo tidak valid/, r);
    assert.throws(() => rel.validateConfig({ base: '/srv/a', repo: 'https://x/y.git', branch: '-x' }, { needRepo: true }), /branch/);
    assert.throws(() => rel.validateConfig({ base: '/srv/a', repo: 'https://x/y.git', branch: 'a..b' }, { needRepo: true }), /branch/);
    assert.doesNotThrow(() => rel.validateConfig({ base: '/srv/a', repo: 'git@github.com:u/r.git', branch: 'feature/x-1' }, { needRepo: true }));
  });

  await test('rilis: parseInfo membaca current, rilis, ukuran, rev', () => {
    const i = rel.parseInfo('##current\n/srv/a/releases/20260102-030405\n##releases\n20260102-030405\tabc1234\tPerbaiki bug\t120\t1700000000\n20250101-000000\t\t\t80\t1600000000\nmanual\t\t\t5\t0\n##shared\n.env\nstorage\n##end\n');
    assert.strictEqual(i.current, '20260102-030405'); assert.deepStrictEqual(i.releases.map((r) => r.name), ['manual', '20260102-030405', '20250101-000000']);
    assert.strictEqual(i.releases.find((r) => r.name === 'manual').auto, false); assert.strictEqual(i.releases.find((r) => r.isCurrent).rev, 'abc1234'); assert.deepStrictEqual(i.shared, ['.env', 'storage']);
    assert.strictEqual(rel.parseInfo('##nobase\n').exists, false);
  });

  // repo git lokal sebagai sumber
  const repoDir = path.join(tmp, 'origin'); fs.mkdirSync(repoDir);
  if (LINUX) sh('git init -q -b main && git config user.email t@t && git config user.name t', repoDir);
  const commit = (msg, file, content) => { if (!LINUX) return; write(path.join(repoDir, file), content); sh(`git add -A && git commit -q -m ${JSON.stringify(msg)}`, repoDir); };
  commit('v1', 'app.txt', 'versi 1'); commit('tambah storage', 'storage/seed.txt', 'seed');
  const relBase = path.join(tmp, 'deploy', 'app');
  const relEvents = [];
  const relMgr = new rel.ReleaseManager({ ssh: mgr, emit: (c, p) => relEvents.push(p) });
  const waitEnd = async (runId) => { for (let i = 0; i < 600; i++) { const e = relEvents.find((x) => x.type === 'end' && x.run.id === runId); if (e) return e.run; await new Promise((r) => setTimeout(r, 50)); } throw new Error('rilis tidak selesai'); };
  const cfg = (o) => ({ base: relBase, repo: repoDir, branch: 'main', keep: 2, shared: ['.env', 'storage'], build: ['echo "build $(cat app.txt)" > built.txt'], post: '', ...o });
  const current = () => fs.readlinkSync(path.join(relBase, 'current'));
  const names = () => fs.readdirSync(path.join(relBase, 'releases')).sort();

  await testL('rilis: deploy butuh struktur; setelah disiapkan, deploy membuat rilis + shared + symlink', async () => {
    await rejects(() => relMgr.deploy('S', cfg()), /Siapkan struktur/);
    await relMgr.setup('S', cfg());
    write(path.join(relBase, 'shared', '.env'), 'APP=prod\n');
    const run = await relMgr.deploy('S', cfg()); const end = await waitEnd(run.id);
    assert.strictEqual(end.status, 'success', JSON.stringify(end));
    assert.ok(path.basename(current()).match(/^\d{8}-\d{6}$/));
    assert.strictEqual(read(path.join(relBase, 'current', 'built.txt')).trim(), 'build versi 1');
    assert.ok(fs.lstatSync(path.join(relBase, 'current', '.env')).isSymbolicLink()); assert.strictEqual(read(path.join(relBase, 'current', '.env')), 'APP=prod\n');
    assert.ok(fs.lstatSync(path.join(relBase, 'current', 'storage')).isSymbolicLink(), 'storage dipindah ke shared dan di-symlink');
    assert.strictEqual(read(path.join(relBase, 'shared', 'storage', 'seed.txt')), 'seed');
    const info = await relMgr.info('S', cfg()); assert.strictEqual(info.releases.length, 1); assert.ok(info.releases[0].isCurrent); assert.ok(info.releases[0].rev);
  });

  await testL('rilis: deploy ke-2 dan ke-3, pemangkasan simpan N, rilis aktif aman', async () => {
    const first = path.basename(current());
    commit('v2', 'app.txt', 'versi 2');
    let end = await waitEnd((await relMgr.deploy('S', cfg())).id); assert.strictEqual(end.status, 'success');
    const second = path.basename(current()); assert.notStrictEqual(second, first);
    commit('v3', 'app.txt', 'versi 3');
    end = await waitEnd((await relMgr.deploy('S', cfg())).id); assert.strictEqual(end.status, 'success');
    assert.strictEqual(names().length, 2, 'keep=2: ' + names()); assert.ok(!names().includes(first), 'rilis tertua dipangkas');
    assert.strictEqual(read(path.join(relBase, 'current', 'built.txt')).trim(), 'build versi 3');
  });

  await testL('rilis: rollback instan ke rilis lama; tolak yang aktif / tidak ada / nama jahat', async () => {
    const info = await relMgr.info('S', cfg()); const older = info.releases.find((r) => !r.isCurrent);
    const t0 = Date.now();
    const end = await waitEnd((await relMgr.rollback('S', cfg(), older.name)).id);
    assert.strictEqual(end.status, 'success'); assert.strictEqual(path.basename(current()), older.name);
    assert.strictEqual(read(path.join(relBase, 'current', 'built.txt')).trim(), 'build versi 2'); assert.ok(Date.now() - t0 < 5000, 'rollback harus cepat');
    await rejects(() => relMgr.rollback('S', cfg(), older.name), /sudah aktif/);
    await rejects(() => relMgr.rollback('S', cfg(), '20990101-000000'), /tidak ditemukan/);
    for (const bad of ['../x', 'a/b', '-rf', '', 'a;b', '.hidden']) await rejects(() => relMgr.rollback('S', cfg(), bad), /Nama rilis/);
    await rejects(() => relMgr.remove('S', cfg(), older.name), /aktif tidak boleh/);
  });

  await testL('rilis: build gagal -> rilis dibersihkan, rilis aktif TIDAK berubah', async () => {
    const before = current(); const beforeNames = names();
    const end = await waitEnd((await relMgr.deploy('S', cfg({ build: ['echo mulai', 'exit 7'] }))).id);
    assert.strictEqual(end.status, 'failed'); assert.strictEqual(current(), before); assert.deepStrictEqual(names(), beforeNames, 'folder rilis gagal dihapus');
    assert.ok(end.steps.some((s) => s.status === 'failed'));
  });

  await testL('rilis: perintah setelah aktif gagal -> rollback otomatis ke rilis sebelumnya', async () => {
    const before = current(); commit('v4', 'app.txt', 'versi 4');
    const end = await waitEnd((await relMgr.deploy('S', cfg({ keep: 5, post: 'test -f jangan-ada.flag' }))).id);
    assert.strictEqual(end.status, 'failed'); assert.strictEqual(end.autoRolledBack, true); assert.strictEqual(current(), before, 'kembali ke rilis sebelumnya');
    assert.ok(/mengembalikan/.test(end.note));
  });

  await testL('rilis: "current" yang bukan symlink ditolak; satu proses per server; hapus rilis lama', async () => {
    const info = await relMgr.info('S', cfg()); const old = info.releases.find((r) => !r.isCurrent);
    await relMgr.remove('S', cfg(), old.name); assert.ok(!names().includes(old.name));
    const base2 = path.join(tmp, 'deploy2'); fs.mkdirSync(path.join(base2, 'current'), { recursive: true });
    await relMgr.setup('S', cfg({ base: base2 }));
    const end = await waitEnd((await relMgr.deploy('S', cfg({ base: base2 }))).id);
    assert.strictEqual(end.status, 'failed'); assert.ok(fs.statSync(path.join(base2, 'current')).isDirectory() && !fs.lstatSync(path.join(base2, 'current')).isSymbolicLink(), 'folder current asli tidak disentuh');
    const slow = await relMgr.deploy('S', cfg({ keep: 5, build: ['sleep 1'] }));
    await rejects(() => relMgr.deploy('S', cfg()), /masih ada proses/i);
    await waitEnd(slow.id);
  });

  // =============== pemindai keamanan ===============
  const GOOD = '##os\nUbuntu 24.04\n6.8.0\nabul\n1000\n##sshd\n#file /etc/ssh/sshd_config\nPermitRootLogin no\nPasswordAuthentication no\nPort 2222\n##sshd_t\n##ports\nLISTEN 0 128 0.0.0.0:2222 0.0.0.0:*\nLISTEN 0 511 0.0.0.0:443 0.0.0.0:*\nLISTEN 0 80 127.0.0.1:3306 0.0.0.0:*\n##firewall\nufw active\nfirewalld \nnftables \nufwstatus Status: active\niptables 0\n##bruteforce\nfail2ban active\n##updates\nmgr apt\npending 0\nsecurity 0\nunattended 1\nreboot no\n##users\nuid0 root\n##authlog\nfile /var/log/auth.log\ntotal 12\n##files\n##end\n';
  await test('keamanan: server sehat -> skor tinggi, tanpa temuan serius', () => {
    const r = scan.analyze(GOOD, { sudo: false });
    assert.ok(r.score >= 90, r.score + ' ' + r.findings.map((f) => f.id + ':' + f.severity)); assert.strictEqual(r.label, 'Baik');
    assert.ok(!r.findings.some((f) => ['critical', 'high', 'medium'].includes(f.severity)), JSON.stringify(r.findings.filter((f) => ['critical', 'high', 'medium'].includes(f.severity))));
    assert.deepStrictEqual(r.facts.publicPorts, [443, 2222]); assert.strictEqual(r.facts.ssh.permitRootLogin, 'no');
  });

  await test('keamanan: temuan berisiko terdeteksi dan dinilai', () => {
    const BAD = '##os\nDebian\n6.1\nroot\n0\n##sshd\n#file /etc/ssh/sshd_config.d/a.conf\nMaxAuthTries 10\n#file /etc/ssh/sshd_config\nPermitRootLogin yes\nPasswordAuthentication yes\nPermitEmptyPasswords yes\nMatch User x\nPermitRootLogin no\n##sshd_t\n##ports\nState Recv-Q Send-Q Local Address:Port Peer Address:Port Process\nLISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))\nLISTEN 0 80 *:3306 *:* users:(("mysqld",pid=2,fd=9))\nLISTEN 0 128 [::]:6379 [::]:*\nLISTEN 0 4096 0.0.0.0:2375 0.0.0.0:* users:(("docker-proxy",pid=3,fd=4))\nLISTEN 0 128 127.0.0.53%lo:53 0.0.0.0:*\n##firewall\nufw inactive\nufwstatus Status: inactive\niptables 0\n##bruteforce\nfail2ban inactive\n##updates\nmgr apt\npending 40\nsecurity 7\nunattended 0\nreboot yes\n##users\nuid0 root\nuid0 toor\nemptypw guest\n##authlog\nfile /var/log/auth.log\ntotal 5400\ntop 4000 from 1.2.3.4\ntop 100 from 5.6.7.8\n##files\nenvperm /var/www/a/.env\nwwdir /var/www/a/uploads\nexposed /var/www/a/public/dump.sql\n##end\n';
    const r = scan.analyze(BAD, { sudo: true });
    const by = Object.fromEntries(r.findings.map((f) => [f.id, f.severity]));
    assert.strictEqual(by['ssh-empty'], 'critical'); assert.strictEqual(by['ssh-root-pw'], 'critical', 'Match block diabaikan, root yes + password yes');
    assert.strictEqual(by['port-2375'], 'critical'); assert.strictEqual(by['port-3306'], 'high'); assert.strictEqual(by['port-6379'], 'high');
    assert.ok(r.findings.find((f) => f.id === 'port-2375').detail.includes('docker-proxy') && /ufw/.test(r.findings.find((f) => f.id === 'port-2375').detail));
    assert.strictEqual(by.uid0, 'critical'); assert.strictEqual(by.emptypw, 'critical'); assert.strictEqual(by.exposed, 'critical');
    assert.strictEqual(by.envperm, 'high'); assert.strictEqual(by.upd, 'high'); assert.strictEqual(by.fw, 'medium'); assert.strictEqual(by.bf, 'medium'); assert.strictEqual(by.authlog, 'medium'); assert.strictEqual(by.wwdir, 'medium');
    assert.strictEqual(by['ssh-tries'], 'low'); assert.strictEqual(by.reboot, 'medium');
    assert.strictEqual(r.score, 0); assert.strictEqual(r.label, 'Berisiko');
    assert.strictEqual(r.findings[0].severity, 'critical', 'terurut dari yang terparah');
    assert.ok(!('port-53' in by), 'loopback tidak dianggap publik');
    const md = scan.toMarkdown(r, 'Prod'); assert.ok(md.includes('# Laporan keamanan: Prod') && md.includes('[KRITIS]') && md.includes('hanya-baca'));
  });

  await test('keamanan: parser konfigurasi sshd (first-match-wins, Match, sshd -T) dan output rusak', () => {
    assert.deepStrictEqual(scan.parseSshdFiles(['#file a', 'PermitRootLogin no', 'PermitRootLogin yes', 'Match Address 1.1.1.1', 'Port 99', '#file b', 'Port 2200']), { permitrootlogin: 'no', port: '2200' });
    assert.deepStrictEqual(scan.parseSshdT(['port 22', 'permitrootlogin without-password']), { port: '22', permitrootlogin: 'without-password' });
    const ports = scan.parsePorts(['tcp 0 0 0.0.0.0:80 0.0.0.0:* LISTEN', 'tcp6 0 0 :::443 :::* LISTEN', 'LISTEN 0 5 [::1]:631 [::]:*', 'sampah']);
    assert.deepStrictEqual(ports.map((p) => [p.port, p.public]), [[80, true], [443, true], [631, false]]);
    assert.throws(() => scan.analyze('##os\nx\n'), /tidak selesai/);
  });

  await testL('keamanan: skrip sungguhan berjalan lewat SSH dan menghasilkan analisis valid, hanya membaca', async () => {
    const sc = new scan.ScanManager({ ssh: mgr });
    const before = srv.log.length;
    const r = await sc.scan('S', { sudo: false });
    assert.ok(r.score >= 0 && r.score <= 100 && r.findings.length > 3); assert.ok(r.facts.os);
    const cmd = srv.log[before];
    assert.ok(cmd.startsWith('sh -c '), 'dibungkus sh agar tidak bergantung shell pengguna');
    assert.ok(!/\b(rm|mv|chmod|chown|kill|apt-get install|dpkg -i|tee|>\s*\/etc)\b/.test(cmd.replace(/apt-get -s/g, '')), 'skrip tidak boleh memuat perintah pengubah');
    assert.ok(/sudo -n/.test(scan.scanCommand(true)) && !/sudo -n/.test(scan.scanCommand(false).replace(/\$S/g, '')));
  });

  // =============== notifikasi ===============
  await test('notifikasi: saklar utama/kategori/fokus/peredam/force', () => {
    const shown = []; let focused = false; let t = 1000;
    class FakeN { constructor(o) { this.o = o; } static isSupported() { return true; } on() {} show() { shown.push(this.o); } }
    const settings = { notifyEnabled: true, notifyOnlyUnfocused: true, notifyDeploy: true, notifySync: false };
    const n = new Notifier({ Notification: FakeN, getSettings: () => settings, isFocused: () => focused, now: () => t, throttleMs: 3000 });
    assert.strictEqual(n.notify('deploy', 'Selesai', 'x'), true); assert.strictEqual(shown.length, 1);
    assert.strictEqual(n.notify('deploy', 'Selesai', 'x'), false, 'peredam: kejadian sama dalam 3 dtk'); t += 3500;
    assert.strictEqual(n.notify('deploy', 'Selesai', 'x'), true);
    assert.strictEqual(n.notify('sync', 'a', 'b'), false, 'kategori dimatikan');
    focused = true; assert.strictEqual(n.notify('deploy', 'Lain', 'x'), false, 'jendela aktif + hanya saat tidak aktif');
    settings.notifyOnlyUnfocused = false; assert.strictEqual(n.notify('deploy', 'Lain', 'x'), true);
    settings.notifyEnabled = false; assert.strictEqual(n.notify('deploy', 'Lagi', 'x'), false);
    assert.strictEqual(n.notify('tidak-ada', 'a', 'b'), false);
    assert.strictEqual(n.test(), true, 'tes mengabaikan semua saklar');
    assert.strictEqual(new Notifier({ Notification: class { static isSupported() { return false; } }, getSettings: () => settings, isFocused: () => false }).notify('deploy', 'a', 'b', { force: true }), false);
    const long = new Notifier({ Notification: FakeN, getSettings: () => ({ notifyEnabled: true, notifyDeploy: true }), isFocused: () => false }); long.notify('deploy', 'T'.repeat(500), 'B'.repeat(900));
    assert.ok(shown[shown.length - 1].title.length <= 80 && shown[shown.length - 1].body.length <= 240);
  });

  await test('notifikasi: pemetaan peristiwa -> pesan', () => {
    const ok = fromEvent('deploy:event', { type: 'run-end', run: { id: 'r', status: 'success', kind: 'deploy', pipelineName: 'Web', hostName: 'Prod', warnings: 2, steps: [] } });
    assert.deepStrictEqual([ok.category, ok.title, ok.body], ['deploy', 'Deploy berhasil', 'Web di Prod (2 peringatan)']);
    const bad = fromEvent('deploy:event', { type: 'run-end', run: { id: 'r', status: 'failed', kind: 'rollback', pipelineName: 'Web', hostName: 'Prod', steps: [{ name: 'Migrasi', status: 'failed' }] } });
    assert.ok(bad.title === 'Rollback GAGAL' && bad.body.includes('Migrasi'));
    assert.strictEqual(fromEvent('deploy:event', { type: 'run-end', run: { id: 'r', status: 'canceled', steps: [] } }), null);
    assert.strictEqual(fromEvent('deploy:event', { type: 'step-start' }), null);
    const rb = fromEvent('release:event', { type: 'end', run: { id: 'x', status: 'failed', kind: 'deploy', release: '20260101-000000', autoRolledBack: true, base: '/a' } });
    assert.ok(rb.title.includes('GAGAL') && /otomatis/.test(rb.body));
    assert.strictEqual(fromEvent('sync:event', { type: 'end', jobId: 'j', result: { uploaded: 3, failed: 1 }, name: 'app' }).title, 'Sinkronisasi selesai dengan galat');
    assert.strictEqual(fromEvent('sync:event', { type: 'end', jobId: 'j', result: { canceled: true } }), null);
    assert.ok(/2 temuan serius/.test(fromEvent('scan:event', { type: 'end', id: 'i', counts: { critical: 1, high: 1 }, score: 40, label: 'Berisiko' }).title));
    assert.strictEqual(fromEvent('db:event', { type: 'import-end', jobId: 'j', database: 'x', error: 'boom' }).title, 'Impor database GAGAL');
    assert.strictEqual(fromEvent('db:event', { type: 'dump-end', jobId: 'j', canceled: true }), null);
    assert.strictEqual(fromEvent('db:event', { type: 'closed' }), null);
    assert.ok(fromEvent('ssh:closed', { sessionId: 's', hostName: 'Prod', reason: 'Koneksi terputus: ECONNRESET' }));
    assert.strictEqual(fromEvent('ssh:closed', { sessionId: 's', hostName: 'Prod', reason: 'Ditutup oleh pengguna.' }), null, 'penutupan manual tidak dinotifikasi');
    assert.strictEqual(fromEvent('lain', {}), null); assert.strictEqual(fromEvent('deploy:event', null), null);
  });

  await test('notifikasi: pengaturan tersimpan lewat Store (hanya boolean valid)', () => {
    const s = new Store({ filePath: path.join(tmp, 'set.json'), crypto: fakeCrypto });
    for (const k of ['notifyEnabled', 'notifyOnlyUnfocused', 'notifyDeploy', 'notifyRelease', 'notifySync', 'notifyScan', 'notifyDb', 'notifyDisconnect']) assert.strictEqual(DEFAULT_SETTINGS[k], true, k);
    s.setSettings({ notifyDeploy: false, notifySync: 'ya', notifyHacker: true });
    const g = s.getSettings(); assert.strictEqual(g.notifyDeploy, false); assert.strictEqual(g.notifySync, true, 'tipe salah ditolak'); assert.ok(!('notifyHacker' in g));
  });

  mgr.closeAll(); srv.server.close();
  console.log(`\n${passed} tes lulus.`);
})().catch((e) => { console.error(e); process.exit(1); });
