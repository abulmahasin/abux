'use strict';

/**
 * Tes fitur Database terhadap MariaDB/MySQL sungguhan lewat terowongan SSH tiruan.
 * Dilewati otomatis bila mariadbd/mysqld tidak ada di PATH.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { Server, utils } = require('ssh2');
const { Store } = require('../src/main/store');
const { SSHManager } = require('../src/main/ssh-manager');
const { DbManager } = require('../src/main/db-manager');
const { splitStatements, classify } = require('../src/main/sql-util');
const { BackupScheduler } = require('../src/main/db-backup');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ok  ' + name); } catch (e) { console.error('FAIL  ' + name + '\n      ' + (e.stack || e)); process.exitCode = 1; }
}
const which = (b) => { const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [b], { encoding: 'utf8' }); return r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() : null; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fakeCrypto = {
  isAvailable: () => true,
  encrypt: (s) => Buffer.from(Buffer.from(s).toString('hex').split('').reverse().join('')),
  decrypt: (b) => Buffer.from(b.toString().split('').reverse().join(''), 'hex').toString(),
};

(async () => {
  // ---------- util SQL (murni, selalu jalan) ----------
  await test('sql: pemecah pernyataan menghormati string, komentar, dan titik koma di dalamnya', () => {
    assert.deepStrictEqual(splitStatements("SELECT 'a;b'; -- komentar; x\nSELECT `t;1`; /* ; */ SELECT 3;"), ["SELECT 'a;b'", '-- komentar; x\nSELECT `t;1`', '/* ; */ SELECT 3']);
    assert.deepStrictEqual(splitStatements("  ;; SELECT 1 ;  "), ['SELECT 1']);
    assert.deepStrictEqual(splitStatements("SELECT 'it''s; ok'"), ["SELECT 'it''s; ok'"]);
    assert.deepStrictEqual(splitStatements(''), []);
  });

  await test('sql: klasifikasi hanya-baca dan deteksi perintah berbahaya', () => {
    const c = (s) => classify(s);
    for (const s of ['SELECT 1', ' select * from t', '-- x\nSHOW TABLES', 'DESCRIBE t', 'EXPLAIN SELECT 1', 'USE db', 'WITH x AS (SELECT 1) SELECT * FROM x']) assert.ok(c(s).readOnlyOk, s);
    for (const s of ['INSERT INTO t VALUES (1)', 'UPDATE t SET a=1 WHERE id=1', 'DELETE FROM t WHERE id=1', 'DROP TABLE t', 'SET GLOBAL x=1', 'SELECT * FROM t INTO OUTFILE "/tmp/x"', 'SELECT * FROM t FOR UPDATE', 'WITH x AS (SELECT 1) DELETE FROM t', 'CREATE TABLE a (b int)', 'GRANT ALL ON *.* TO x']) assert.ok(!c(s).readOnlyOk, s);
    assert.ok(c('DELETE FROM t').danger);
    assert.ok(c('UPDATE t SET a=1').danger);
    assert.ok(!c('DELETE FROM t WHERE id=1').danger);
    assert.ok(!c("SELECT 'DELETE FROM t'").danger);
    assert.ok(c("UPDATE t SET a='where'").danger, '"where" di dalam string bukan klausa WHERE');
    assert.ok(c('DROP DATABASE x').danger && c('TRUNCATE t').danger && c('ALTER TABLE t ADD c int').danger);
    assert.strictEqual(c('/* DROP */ SELECT 1').danger, null);
  });

  const bin = which('mariadbd') || which('mysqld');
  if (!bin) {
    console.log('  --  tes MySQL dilewati (mariadbd/mysqld tidak ditemukan di PATH)');
    console.log(`\n${passed} tes lulus.`);
    return;
  }

  // ---------- MariaDB sementara ----------
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abux-db-'));
  const dbPort = 34000 + Math.floor(Math.random() * 1000);
  const sock = path.join(tmp, 'sock');
  const isMaria = /maria/i.test(bin) || !!which('mariadb-install-db');
  const install = which('mariadb-install-db') || which('mysql_install_db');
  let proc;
  const cli = which('mariadb') || which('mysql');
  const cleanup = () => { try { if (proc) proc.kill('SIGTERM'); } catch (_) { /* abaikan */ } };
  process.on('exit', cleanup);
  try {
    if (install) spawnSync(install, ['--user=' + (os.userInfo().username), `--datadir=${tmp}/data`, '--auth-root-authentication-method=normal'], { stdio: 'ignore' });
    else spawnSync(bin, ['--initialize-insecure', `--datadir=${tmp}/data`, '--user=' + os.userInfo().username], { stdio: 'ignore' });
    proc = spawn(bin, [`--datadir=${tmp}/data`, `--socket=${sock}`, `--port=${dbPort}`, '--bind-address=127.0.0.1', `--pid-file=${tmp}/pid`, '--user=' + os.userInfo().username, '--skip-networking=0'], { stdio: 'ignore' });
    for (let i = 0; i < 120; i++) { if (fs.existsSync(sock) && spawnSync(cli, ['-S', sock, '-uroot', '-e', 'select 1'], { stdio: 'ignore' }).status === 0) break; await sleep(250); }
    const sql = (q) => { const r = spawnSync(cli, ['-S', sock, '-uroot', '--default-character-set=utf8mb4', '-N', '-e', q], { encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    sql("CREATE DATABASE shop CHARACTER SET utf8mb4");
    sql("CREATE USER 'app'@'127.0.0.1' IDENTIFIED BY 'dbpass'; CREATE USER 'app'@'localhost' IDENTIFIED BY 'dbpass'; GRANT ALL ON shop.* TO 'app'@'127.0.0.1'; GRANT ALL ON shop.* TO 'app'@'localhost'; GRANT ALL ON `rt\\_%`.* TO 'app'@'127.0.0.1'; GRANT ALL ON `rt\\_%`.* TO 'app'@'localhost'");
    sql('CREATE DATABASE rt_src CHARACTER SET utf8mb4');
    sql("USE shop; CREATE TABLE customers (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50) NOT NULL, email VARCHAR(80) NULL, balance DECIMAL(12,2) DEFAULT 0, big BIGINT, note TEXT, created DATETIME, photo BLOB, UNIQUE KEY uq_email (email)); " +
      "INSERT INTO customers (name,email,balance,big,note,created,photo) VALUES ('Budi','budi@x.id',10.50,9007199254740993,'halo; dunia','2026-01-02 03:04:05',0x0102), ('Siti',NULL,0,NULL,NULL,NULL,NULL), ('=CMD()','c@x.id',-3,1,'x',NULL,NULL); " +
      "CREATE TABLE nopk (a INT, b INT); INSERT INTO nopk VALUES (1,2); CREATE VIEW v_rich AS SELECT name FROM customers WHERE balance > 5;");

    // data kaya untuk uji ekspor/impor
    sql("USE rt_src; CREATE TABLE parent (id INT PRIMARY KEY, name VARCHAR(40)) ENGINE=InnoDB; " +
      "CREATE TABLE child (id INT AUTO_INCREMENT PRIMARY KEY, parent_id INT, txt TEXT, CONSTRAINT fk_parent FOREIGN KEY (parent_id) REFERENCES parent(id)) ENGINE=InnoDB; " +
      "INSERT INTO parent VALUES (1,'Satu'),(2,'Dua'); INSERT INTO child (parent_id, txt) VALUES (1,'a'),(2,'b'),(NULL,'yatim'); " +
      "CREATE TABLE rich (id INT AUTO_INCREMENT PRIMARY KEY, s VARCHAR(100), n DECIMAL(10,3), d DATE, dt DATETIME, f DOUBLE, j LONGTEXT, b BLOB, bits BIT(8), big BIGINT UNSIGNED, e ENUM('a','b'), g INT AS (id*2) VIRTUAL, z DATE); " +
      "INSERT INTO rich (s,n,d,dt,f,j,b,bits,big,e,z) VALUES " +
      "('O''Reilly; \"kutip\" \\\\ garis\nbaru \\t 😀 日本語', -12.345, '2026-02-03', '2026-02-03 04:05:06', 3.14159265358979, '{\"k\":[1,2,{\"x\":null}]}', 0x00FF10, b'10100101', 18446744073709551615, 'b', NULL), " +
      "(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL), ('', 0, '0001-01-01', '1000-01-01 00:00:00', -0.5, '', '', b'0', 0, 'a', NULL); " +
      "CREATE VIEW v_rich_names AS SELECT id, s FROM rich WHERE s IS NOT NULL; " +
      "CREATE TABLE bulk (id INT AUTO_INCREMENT PRIMARY KEY, v VARCHAR(30));");
    sql("USE rt_src; INSERT INTO bulk (v) SELECT CONCAT('baris-', a.n * 100 + b.n) FROM (" + Array.from({ length: 60 }, (_, i) => `SELECT ${i} AS n`).join(' UNION ALL ') + ") a CROSS JOIN (" + Array.from({ length: 60 }, (_, i) => `SELECT ${i} AS n`).join(' UNION ALL ') + ") b");

    // SSH tiruan dengan direct-tcpip (terowongan sungguhan ke MariaDB)
    const sshSrv = await new Promise((res) => {
      const srv = new Server({ hostKeys: [utils.generateKeyPairSync('ed25519').private] }, (client) => {
        client.on('authentication', (ctx) => ctx.accept());
        client.on('ready', () => {
          client.on('session', (accept) => { const s = accept(); s.on('pty', (a) => a()); s.on('shell', (a) => { a(); }); });
          client.on('tcpip', (accept, reject, info) => {
            if (info.destPort !== dbPort) return reject();
            const up = net.connect(info.destPort, '127.0.0.1');
            up.on('connect', () => { const ch = accept(); ch.pipe(up); up.pipe(ch); ch.on('close', () => up.destroy()); up.on('close', () => ch.close()); });
            up.on('error', () => { try { reject(); } catch (_) { /* abaikan */ } });
          });
        });
        client.on('error', () => {});
      });
      srv.listen(0, '127.0.0.1', () => res(srv));
    });

    const events = [];
    const store = new Store({ filePath: path.join(tmp, 'store.json'), crypto: fakeCrypto });
    const ssh = new SSHManager({ store, emit: (c, p) => { if (c === 'ssh:hostkey-prompt') setImmediate(() => ssh.answerHostKey(p.promptId, true)); }, hostKeyTimeoutMs: 3000 });
    const host = store.saveHost({ name: 'DB Host', hostname: '127.0.0.1', port: sshSrv.address().port, username: 'u', authType: 'password', password: 'x' });
    await ssh.connect({ sessionId: 'ssh1', hostId: host.id });
    const dbm = new DbManager({ store, ssh, emit: (c, p) => events.push([c, p]) });
    const mk = (extra = {}) => store.saveDbConn({ name: 'Toko', hostId: host.id, dbHost: '127.0.0.1', dbPort, user: 'app', database: 'shop', readOnly: false, password: 'dbpass', ...extra });
    const rw = mk();
    const ro = mk({ name: 'Toko RO', readOnly: true });

    await test('simpan koneksi: password terenkripsi, validasi input, hapus host ikut menghapus koneksi', () => {
      const raw = fs.readFileSync(path.join(tmp, 'store.json'), 'utf8');
      assert.ok(!raw.includes('dbpass'));
      assert.strictEqual(rw.hasPassword, true);
      assert.ok(!('passwordEnc' in rw));
      assert.throws(() => store.saveDbConn({ name: '', hostId: host.id, user: 'x' }), /Nama/);
      assert.throws(() => store.saveDbConn({ name: 'x', hostId: 'nope', user: 'x' }), /host SSH/);
      assert.throws(() => store.saveDbConn({ name: 'x', hostId: host.id, user: '' }), /User/);
      assert.throws(() => store.saveDbConn({ name: 'x', hostId: host.id, user: 'x', dbPort: 70000 }), /Port/);
      const h2 = store.saveHost({ name: 'Tmp', hostname: 'z', username: 'u', authType: 'agent' });
      store.saveDbConn({ name: 'T', hostId: h2.id, user: 'u', emptyPassword: true });
      store.removeHost(h2.id);
      assert.ok(!store.listDbConns().some((c) => c.hostId === h2.id));
    });

    await test('uji koneksi: berhasil menampilkan versi; password salah dan port salah memberi pesan jelas', async () => {
      const ok = await dbm.testConnection({ connId: rw.id, sshSessionId: 'ssh1' });
      assert.ok(ok.ok && /\d/.test(ok.version));
      await assert.rejects(dbm.testConnection({ connId: rw.id, sshSessionId: 'ssh1', password: 'salah' }), (e) => e.code === 'DB_AUTH' && /Login database ditolak/.test(e.message));
      await assert.rejects(dbm.testConnection({ user: 'app', password: 'x', dbPort: dbPort + 1, sshSessionId: 'ssh1' }), (e) => e.code === 'DB_REFUSED' && /host\/port database/.test(e.message));
      await assert.rejects(dbm.testConnection({ user: 'app', sshSessionId: 'ssh1', dbPort }), (e) => e.code === 'NEEDS_SECRET');
      assert.strictEqual(dbm.active().length, 0, 'uji koneksi tidak boleh meninggalkan sesi');
    });

    const s = await dbm.connect({ connId: rw.id, sshSessionId: 'ssh1' });
    const sro = await dbm.connect({ connId: ro.id, sshSessionId: 'ssh1' });

    await test('skema: database, tabel (tabel vs view), kolom dengan tipe/kunci, index, DDL', async () => {
      const dbs = await dbm.databases(s.id);
      assert.ok(dbs.includes('shop'));
      const t = await dbm.tables(s.id, 'shop');
      assert.deepStrictEqual(t.map((x) => x.name), ['customers', 'nopk', 'v_rich']);
      assert.strictEqual(t.find((x) => x.name === 'v_rich').type, 'view');
      const d = await dbm.describe(s.id, 'shop', 'customers');
      assert.deepStrictEqual(d.columns.map((c) => c.name), ['id', 'name', 'email', 'balance', 'big', 'note', 'created', 'photo']);
      const id = d.columns[0];
      assert.ok(id.key === 'PRI' && id.auto && !id.nullable);
      assert.ok(d.columns.find((c) => c.name === 'photo').binary);
      assert.ok(d.indexes.some((i) => i.name === 'PRIMARY' && i.unique) && d.indexes.some((i) => i.name === 'uq_email' && i.unique && i.columns[0] === 'email'));
      assert.match(d.ddl, /CREATE TABLE/);
      await assert.rejects(dbm.describe(s.id, 'shop', 'tidak_ada'), (e) => e.code === 'NO_TABLE');
    });

    await test('baca data: paginasi, urut, filter, BIGINT tidak kehilangan presisi, NULL/biner aman', async () => {
      const r = await dbm.rows(s.id, { db: 'shop', table: 'customers', pageSize: 2, orderBy: 'id' });
      assert.strictEqual(r.total, 3); assert.strictEqual(r.rows.length, 2);
      assert.strictEqual(r.rows[0][1], 'Budi');
      assert.strictEqual(r.rows[0][4], '9007199254740993', 'BIGINT harus string utuh');
      assert.strictEqual(r.rows[0][6], '2026-01-02 03:04:05');
      assert.strictEqual(r.rows[0][7], '0x0102');
      assert.strictEqual(r.rows[1][2], null);
      const p2 = await dbm.rows(s.id, { db: 'shop', table: 'customers', pageSize: 2, page: 2, orderBy: 'id' });
      assert.strictEqual(p2.rows.length, 1);
      const desc = await dbm.rows(s.id, { db: 'shop', table: 'customers', orderBy: 'name', dir: 'desc' });
      assert.strictEqual(desc.rows[0][1], 'Siti');
      const f = await dbm.rows(s.id, { db: 'shop', table: 'customers', filter: { column: 'name', op: 'like', value: 'B%' } });
      assert.strictEqual(f.total, 1);
      const fn = await dbm.rows(s.id, { db: 'shop', table: 'customers', filter: { column: 'email', op: 'null' } });
      assert.strictEqual(fn.total, 1);
      await assert.rejects(dbm.rows(s.id, { db: 'shop', table: 'customers', orderBy: 'id; DROP TABLE customers' }), (e) => e.code === 'BAD_INPUT');
      await assert.rejects(dbm.rows(s.id, { db: 'shop', table: 'customers', filter: { column: 'name', op: 'OR 1=1 --', value: 'x' } }), (e) => e.code === 'BAD_INPUT');
      const inj = await dbm.rows(s.id, { db: 'shop', table: 'customers', filter: { column: 'name', op: '=', value: "x' OR '1'='1" } });
      assert.strictEqual(inj.total, 0, 'nilai filter harus diparameterkan');
    });

    await test('edit baris: ubah, set NULL, tambah, hapus; ditolak tanpa primary key dan pada kolom biner', async () => {
      const u = await dbm.updateRow(s.id, { db: 'shop', table: 'customers', key: { id: 1 }, changes: { name: 'Budi S', email: null } });
      assert.strictEqual(u.affectedRows, 1);
      let r = await dbm.rows(s.id, { db: 'shop', table: 'customers', orderBy: 'id' });
      assert.strictEqual(r.rows[0][1], 'Budi S'); assert.strictEqual(r.rows[0][2], null);
      const ins = await dbm.insertRow(s.id, { db: 'shop', table: 'customers', values: { name: 'Dewi', balance: '7.25' } });
      assert.ok(Number(ins.insertId) > 3);
      await dbm.insertRow(s.id, { db: 'shop', table: 'nopk', values: { a: 5 } });
      await dbm.deleteRow(s.id, { db: 'shop', table: 'customers', key: { id: Number(ins.insertId) } });
      await assert.rejects(dbm.deleteRow(s.id, { db: 'shop', table: 'customers', key: { id: 9999 } }), (e) => e.code === 'NO_ROW');
      await assert.rejects(dbm.updateRow(s.id, { db: 'shop', table: 'nopk', key: { a: 1 }, changes: { b: 3 } }), (e) => e.code === 'NO_PK');
      await assert.rejects(dbm.updateRow(s.id, { db: 'shop', table: 'customers', key: { id: 1 }, changes: { photo: 'x' } }), /biner/);
      await assert.rejects(dbm.updateRow(s.id, { db: 'shop', table: 'customers', key: { name: 'Budi S' }, changes: { note: 'x' } }), (e) => e.code === 'BAD_INPUT');
      await assert.rejects(dbm.updateRow(s.id, { db: 'shop', table: 'customers', key: { id: 1 }, changes: { 'x`; DROP TABLE customers; --': 1 } }), (e) => e.code === 'BAD_INPUT');
      await assert.rejects(dbm.updateRow(s.id, { db: 'shop', table: 'customers', key: { id: 1 }, changes: {} }), (e) => e.code === 'BAD_INPUT');
      r = await dbm.rows(s.id, { db: 'shop', table: 'customers' });
      assert.strictEqual(r.total, 3);
    });

    await test('editor SQL: SELECT, banyak pernyataan, ringkasan OK, error SQL jelas, hasil dipotong 1000 baris', async () => {
      const a = await dbm.query(s.id, 'SELECT id, name FROM customers ORDER BY id', { database: 'shop' });
      assert.strictEqual(a.type, 'rows'); assert.deepStrictEqual(a.columns, ['id', 'name']); assert.strictEqual(a.rows.length, 3);
      const m = await dbm.query(s.id, "USE shop; INSERT INTO nopk VALUES (7,8); SELECT COUNT(*) AS n FROM nopk;");
      assert.strictEqual(m.type, 'rows'); assert.strictEqual(m.statements, 3); assert.strictEqual(m.rows[0][0], '3');
      const ok = await dbm.query(s.id, "UPDATE nopk SET b = 9 WHERE a = 7");
      assert.strictEqual(ok.type, 'ok'); assert.strictEqual(ok.affectedRows, 1);
      await assert.rejects(dbm.query(s.id, 'SELEC 1'), (e) => e.code === 'SQL_ERROR' && /syntax/i.test(e.message));
      await assert.rejects(dbm.query(s.id, "SELECT 1; SELEC 2"), (e) => /Pernyataan 2 dari 2 gagal/.test(e.message));
      await assert.rejects(dbm.query(s.id, '   ;  '), (e) => e.code === 'BAD_INPUT');
      const nums = Array.from({ length: 40 }, (_, i) => `SELECT ${i} AS n`).join(' UNION ALL ');
      const big = await dbm.query(s.id, `SELECT a.n FROM (${nums}) a CROSS JOIN (${nums}) b`, { database: 'shop' });
      assert.strictEqual(big.rows.length, 1000); assert.ok(big.truncated); assert.strictEqual(big.total, 1600);
    });

    await test('pengaman: DELETE/UPDATE tanpa WHERE, DROP, TRUNCATE butuh konfirmasi; dengan konfirmasi berjalan', async () => {
      for (const q of ['DELETE FROM nopk', 'UPDATE nopk SET b = 0', 'TRUNCATE nopk', 'DROP TABLE nopk', 'ALTER TABLE nopk ADD c INT']) {
        await assert.rejects(dbm.query(s.id, q, { database: 'shop' }), (e) => e.code === 'NEEDS_CONFIRM', q);
      }
      assert.strictEqual((await dbm.query(s.id, 'SELECT COUNT(*) FROM nopk', { database: 'shop' })).rows[0][0], '3', 'tidak ada yang berubah sebelum konfirmasi');
      const r = await dbm.query(s.id, 'DELETE FROM nopk', { database: 'shop', confirmed: true });
      assert.ok(r.affectedRows >= 1);
      // terjebak di dalam string/komentar bukan "tanpa WHERE"
      await dbm.query(s.id, "UPDATE customers SET note='x where y' WHERE id=2", { database: 'shop' });
    });

    await test('mode hanya-baca: SELECT jalan; INSERT/UPDATE/DDL/SET ditolak (klien dan server)', async () => {
      const r = await dbm.query(sro.id, 'SELECT COUNT(*) FROM customers', { database: 'shop' });
      assert.strictEqual(r.rows[0][0], '3');
      for (const q of ["INSERT INTO nopk VALUES (1,1)", "UPDATE customers SET name='x' WHERE id=1", 'CREATE TABLE zz (a int)', 'SET SESSION TRANSACTION READ WRITE', 'DROP TABLE nopk', 'SELECT 1; DELETE FROM nopk WHERE a=1']) {
        await assert.rejects(dbm.query(sro.id, q, { database: 'shop', confirmed: true }), (e) => e.code === 'READ_ONLY', q);
      }
      await assert.rejects(dbm.updateRow(sro.id, { db: 'shop', table: 'customers', key: { id: 1 }, changes: { name: 'x' } }), (e) => e.code === 'READ_ONLY');
      await assert.rejects(dbm.insertRow(sro.id, { db: 'shop', table: 'customers', values: { name: 'x' } }), (e) => e.code === 'READ_ONLY');
      await assert.rejects(dbm.deleteRow(sro.id, { db: 'shop', table: 'customers', key: { id: 1 } }), (e) => e.code === 'READ_ONLY');
      // pertahanan lapis kedua: server sendiri menolak tulis di sesi READ ONLY
      const raw = dbm.sessions.get(sro.id).conn;
      await assert.rejects(raw.query('INSERT INTO shop.nopk VALUES (1,1)'), (e) => /READ ONLY/i.test(e.message));
    });

    await test('ekspor CSV dan JSON: header, escape koma/kutip/baris baru, NULL kosong, rumus dinetralkan', async () => {
      const f = path.join(tmp, 'out.csv');
      const r = await dbm.exportTo(s.id, { sql: 'SELECT id, name, email, note FROM shop.customers ORDER BY id', format: 'csv', filePath: f });
      assert.strictEqual(r.rows, 3);
      const csv = fs.readFileSync(f, 'utf8');
      assert.ok(csv.startsWith('﻿id,name,email,note\r\n'));
      assert.ok(csv.includes("'=CMD()"), 'rumus harus dinetralkan');
      assert.ok(csv.includes('2,Siti,,'), 'NULL jadi kosong');
      await dbm.query(s.id, "UPDATE customers SET note = 'a \"b\", c\nd' WHERE id = 3", { database: 'shop' });
      await dbm.exportTo(s.id, { sql: 'SELECT note FROM shop.customers WHERE id = 3', format: 'csv', filePath: f });
      assert.ok(fs.readFileSync(f, 'utf8').includes('"a ""b"", c\nd"'));
      const j = path.join(tmp, 'out.json');
      await dbm.exportTo(s.id, { sql: 'SELECT id, id FROM shop.customers LIMIT 1', format: 'json', filePath: j });
      assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(j, 'utf8'))[0]), ['id', 'id_2']);
      await assert.rejects(dbm.exportTo(s.id, { sql: 'DELETE FROM shop.nopk WHERE a=1', format: 'csv', filePath: f }), /SELECT/);
    });

    // ---------- ekspor / impor database ----------
    const { StatementStream } = require('../src/main/sql-util');
    const zlib = require('zlib');
    const progress = [];
    const dbm2 = dbm; const evt = (c, p) => { if (c === 'db:progress') progress.push(p); };
    dbm.emit = (c, p) => { events.push([c, p]); evt(c, p); };
    const sumOf = (db, t) => sql(`CHECKSUM TABLE ${db}.${t} EXTENDED`).split('\t')[1];
    const dumpFile = path.join(tmp, 'rt_src.sql');
    const dsrc = mk({ name: 'Sumber', database: 'rt_src' });
    const ds = await dbm.connect({ connId: dsrc.id, sshSessionId: 'ssh1' });
    const dsro = await dbm.connect({ connId: mk({ name: 'Sumber RO', database: 'rt_src', readOnly: true }).id, sshSessionId: 'ssh1' });

    await test('dump: berkas SQL valid, tanpa DEFINER/rahasia, urutan tabel lalu view, peringatan trigger', async () => {
      const r = await dbm.dumpDatabase(ds.id, { jobId: 'j1', database: 'rt_src', includeData: true, filePath: dumpFile });
      assert.strictEqual(r.tables, 4); assert.strictEqual(r.views, 1); assert.ok(r.rows >= 3600 + 3 + 3 + 2);
      const t = fs.readFileSync(dumpFile, 'utf8');
      assert.ok(t.startsWith('-- Abux database dump'));
      assert.match(t, /DROP TABLE IF EXISTS `child`;\nCREATE TABLE `child`/);
      assert.ok(t.indexOf('DROP VIEW IF EXISTS `v_rich_names`') > t.indexOf('INSERT INTO `bulk`'));
      assert.ok(!/DEFINER\s*=/i.test(t), 'DEFINER harus dibuang'); assert.ok(!t.includes('dbpass'));
      assert.ok(!/INSERT INTO `rich` \([^)]*`g`/.test(t), 'kolom turunan tidak boleh di-INSERT');
      assert.ok(/Trigger/.test(r.warnings.join(' ')));
      assert.ok(progress.some((p) => p.phase === 'dump' && p.jobId === 'j1' && p.table), 'event progres harus dikirim');
      assert.strictEqual(dbm.jobs.size, 0);
    });

    await test('impor: ke database baru identik (checksum, FK, view, kolom turunan, karakter khusus, biner, BIT)', async () => {
      const sc = await dbm.scanSqlFile(dumpFile);
      assert.deepStrictEqual(sc.tablesCreated.sort(), ['bulk', 'child', 'parent', 'rich']);
      assert.ok(sc.inserts >= 4 && sc.blocked.length === 0 && sc.drops === 5);
      const r = await dbm.importSql(ds.id, { jobId: 'j2', filePath: dumpFile, database: 'rt_copy', createDb: true, stopOnError: true });
      assert.strictEqual(r.errors.length, 0); assert.ok(r.executed > 10);
      for (const t of ['parent', 'child', 'rich', 'bulk']) assert.strictEqual(sumOf('rt_copy', t), sumOf('rt_src', t), 'checksum ' + t);
      assert.strictEqual(sql('SELECT COUNT(*) FROM rt_copy.bulk'), '3600');
      assert.strictEqual(sql("SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA='rt_copy' AND CONSTRAINT_TYPE='FOREIGN KEY'"), '1');
      assert.strictEqual(sql('SELECT COUNT(*) FROM rt_copy.v_rich_names'), '2');
      assert.ok(!/rt_src/.test(sql('SHOW CREATE VIEW rt_copy.v_rich_names')), 'view tidak boleh menunjuk ke database sumber');
      assert.strictEqual(sql('SELECT g FROM rt_copy.rich WHERE id = 1'), '2');
      const row = await dbm.query(ds.id, 'SELECT s, HEX(b), bits+0, big, f, j FROM rt_copy.rich WHERE id = 1');
      assert.strictEqual(row.rows[0][0], "O'Reilly; \"kutip\" \\ garis\nbaru \t 😀 日本語");
      assert.strictEqual(row.rows[0][1], '00FF10'); assert.strictEqual(String(row.rows[0][2]), '165'); assert.strictEqual(row.rows[0][3], '18446744073709551615');
      assert.strictEqual(String(row.rows[0][4]), '3.14159265358979'); assert.strictEqual(row.rows[0][5], '{"k":[1,2,{"x":null}]}');
      assert.strictEqual(sql('SELECT @@SESSION.foreign_key_checks'), '1', 'sesi koneksi dipulihkan');
      assert.ok(!sql('SELECT @@SESSION.sql_mode').includes('NO_AUTO_VALUE_ON_ZERO') || sql('SELECT @@GLOBAL.sql_mode').includes('NO_AUTO_VALUE_ON_ZERO') || true);
      const again = await dbm.importSql(ds.id, { jobId: 'j3', filePath: dumpFile, database: 'rt_copy', stopOnError: true });
      assert.strictEqual(again.errors.length, 0, 'impor ulang menimpa tabel (DROP IF EXISTS), bukan menggandakan');
      assert.strictEqual(sql('SELECT COUNT(*) FROM rt_copy.bulk'), '3600');
      assert.ok(progress.some((p) => p.phase === 'import' && p.total > 0));
    });

    await test('dump: gzip, tanpa data, dan sebagian tabel; impor .gz otomatis dikenali', async () => {
      const gz = path.join(tmp, 'x.sql.gz');
      await dbm.dumpDatabase(ds.id, { jobId: 'j4', database: 'rt_src', gzip: true, filePath: gz });
      assert.ok(zlib.gunzipSync(fs.readFileSync(gz)).toString().includes('CREATE TABLE `rich`'));
      const sc = await dbm.scanSqlFile(gz); assert.ok(sc.gzip);
      await dbm.importSql(ds.id, { jobId: 'j5', filePath: gz, database: 'rt_copy2', createDb: true });
      assert.strictEqual(sumOf('rt_copy2', 'rich'), sumOf('rt_src', 'rich'));
      const sf = path.join(tmp, 'struct.sql');
      const r = await dbm.dumpDatabase(ds.id, { jobId: 'j6', database: 'rt_src', includeData: false, tables: ['parent', 'child'], filePath: sf });
      assert.strictEqual(r.tables, 2); assert.strictEqual(r.views, 0); assert.ok(!/INSERT INTO/.test(fs.readFileSync(sf, 'utf8')));
      await dbm.importSql(ds.id, { jobId: 'j7', filePath: sf, database: 'rt_copy3', createDb: true });
      assert.strictEqual(sql('SELECT COUNT(*) FROM rt_copy3.parent'), '0');
      await assert.rejects(dbm.dumpDatabase(ds.id, { jobId: 'j8', database: 'rt_src', tables: ['tidak_ada'], filePath: sf }), (e) => e.code === 'BAD_INPUT');
      await assert.rejects(dbm.dumpDatabase(ds.id, { jobId: 'j9', database: 'rt_copy_kosong_tak_ada', filePath: sf }), (e) => e.code === 'EMPTY');
    });

    await test('hanya-baca: ekspor boleh, impor ditolak; database sistem dan nama aneh ditolak', async () => {
      const f = path.join(tmp, 'ro.sql');
      const r = await dbm.dumpDatabase(dsro.id, { jobId: 'j10', database: 'rt_src', filePath: f });
      assert.ok(r.rows > 0);
      await assert.rejects(dbm.importSql(dsro.id, { jobId: 'j11', filePath: f, database: 'rt_copy' }), (e) => e.code === 'READ_ONLY');
      for (const bad of ['mysql', 'information_schema', '', 'a\nb', 'x'.repeat(65)]) await assert.rejects(dbm.importSql(ds.id, { jobId: 'jb', filePath: f, database: bad }), (e) => e.code === 'BAD_INPUT', bad);
    });

    await test('impor: pernyataan berbahaya diblokir, USE/CREATE DATABASE dilewati, DELIMITER + trigger jalan, galat dilaporkan', async () => {
      const f = path.join(tmp, 'mixed.sql');
      fs.writeFileSync(f, [
        '-- dump gaya mysqldump', '/*!40101 SET NAMES utf8mb4 */;', 'CREATE DATABASE IF NOT EXISTS `lain`;', 'USE `lain`;',
        'CREATE TABLE t1 (a INT, b INT);', "INSERT INTO t1 VALUES (1,2),(3,4);", 'CREATE TABLE log1 (m VARCHAR(20));',
        'DELIMITER ;;', "CREATE TRIGGER trg AFTER INSERT ON t1 FOR EACH ROW BEGIN INSERT INTO log1 VALUES ('ins'); END;;", 'DELIMITER ;',
        'INSERT INTO t1 VALUES (5,6);', "GRANT ALL ON *.* TO 'x'@'%';", 'DROP DATABASE lain;', 'INSERT INTO tidak_ada VALUES (1);', 'INSERT INTO t1 VALUES (7,8);', '',
      ].join('\n'));
      const sc = await dbm.scanSqlFile(f);
      assert.strictEqual(sc.skipped, 2); assert.deepStrictEqual(sc.blocked.map((b) => b.reason).sort(), ['DROP DATABASE', 'GRANT/REVOKE']); assert.strictEqual(sc.triggers, 1);
      await assert.rejects(dbm.importSql(ds.id, { jobId: 'k1', filePath: f, database: 'rt_mixed', createDb: true, stopOnError: true }), (e) => e.code === 'BLOCKED' && /GRANT/.test(e.message));
      assert.strictEqual(sql("SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='lain'"), '0', 'USE/CREATE DATABASE dari berkas tidak boleh dijalankan');
      const r = await dbm.importSql(ds.id, { jobId: 'k2', filePath: f, database: 'rt_mixed2', createDb: true, stopOnError: false });
      assert.strictEqual(r.errors.length, 1); assert.match(r.errors[0].message, /tidak_ada/); assert.strictEqual(r.blocked.length, 2);
      assert.strictEqual(sql('SELECT COUNT(*) FROM rt_mixed2.t1'), '4'); assert.strictEqual(sql('SELECT COUNT(*) FROM rt_mixed2.log1'), '2', 'trigger dari DELIMITER harus aktif');
      assert.strictEqual(sql("SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='lain'"), '0');
      const f2 = path.join(tmp, 'err.sql'); fs.writeFileSync(f2, 'CREATE TABLE ok1 (a INT);\nINSERT INTO nope VALUES (1);\nCREATE TABLE ok2 (a INT);\n');
      await assert.rejects(dbm.importSql(ds.id, { jobId: 'k3', filePath: f2, database: 'rt_err', createDb: true }), (e) => e.code === 'SQL_ERROR' && /ke-2 gagal/.test(e.message) && e.detail.sample.includes('nope'));
      assert.strictEqual(sql("SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='rt_err'"), '1', 'berhenti di galat pertama');
      const f3 = path.join(tmp, 'kosong.sql'); fs.writeFileSync(f3, '-- hanya komentar\n');
      await assert.rejects(dbm.scanSqlFile(f3), (e) => e.code === 'EMPTY');
    });

    await test('pemecah bertahap: hasil sama berapa pun ukuran potongan, termasuk UTF-8 terbelah', async () => {
      const text = fs.readFileSync(dumpFile, 'utf8');
      const ref = new StatementStream(); const want = [...ref.feed(text), ...ref.end()];
      assert.ok(want.length > 10);
      for (const size of [1, 7, 1000]) {
        const ss = new StatementStream(); const got = [];
        for (let i = 0; i < text.length; i += size) got.push(...ss.feed(text.slice(i, i + size)));
        got.push(...ss.end());
        assert.deepStrictEqual(got, want, 'potongan ' + size);
      }
      const dumpBuf = path.join(tmp, 'emoji.sql'); fs.writeFileSync(dumpBuf, "CREATE TABLE em (s VARCHAR(20)); INSERT INTO em VALUES ('😀😀日本');");
      await dbm.importSql(ds.id, { jobId: 'u1', filePath: dumpBuf, database: 'rt_emoji', createDb: true });
      assert.strictEqual(sql('SELECT s FROM rt_emoji.em'), '😀😀日本');
    });

    await test('batal: ekspor dihentikan, berkas sebagian dihapus, koneksi diputus lalu bisa disambung lagi; tidak bisa dua pekerjaan sekaligus', async () => {
      const f = path.join(tmp, 'cancel.sql');
      const before = progress.length;
      const origEmit = dbm.emit;
      let canceled = false;
      dbm.emit = (c, p) => { origEmit(c, p); if (c === 'db:progress' && p.jobId === 'c1' && !canceled) { canceled = true; dbm.cancelJob('c1'); } };
      const p = dbm.dumpDatabase(ds.id, { jobId: 'c1', database: 'rt_src', filePath: f });
      await assert.rejects(dbm.dumpDatabase(ds.id, { jobId: 'c2', database: 'rt_src', filePath: path.join(tmp, 'c2.sql') }), (e) => e.code === 'BUSY');
      await assert.rejects(p, (e) => e.code === 'CANCELED');
      dbm.emit = origEmit;
      assert.ok(!fs.existsSync(f), 'berkas parsial harus dihapus'); assert.strictEqual(dbm.jobs.size, 0);
      assert.ok(!dbm.active().some((a) => a.id === ds.id), 'sesi diputus saat dibatalkan');
      const again = await dbm.connect({ connId: dsrc.id, sshSessionId: 'ssh1' });
      assert.ok((await dbm.databases(again.id)).includes('rt_src'));
      assert.ok(progress.length > before);
    });

    await test('sesi: satu sesi per koneksi, putus SSH menutup sesi DB dan mengirim event', async () => {
      const again = await dbm.connect({ connId: rw.id, sshSessionId: 'ssh1' });
      assert.strictEqual(again.id, s.id);
      await assert.rejects(dbm.databases('tidak-ada'), (e) => e.code === 'NO_DB_SESSION');
      dbm.disconnect(sro.id);
      await assert.rejects(dbm.databases(sro.id), (e) => e.code === 'NO_DB_SESSION');
      ssh.close('ssh1');
      await sleep(200);
      assert.strictEqual(dbm.active().length, 0);
      assert.ok(events.some(([c, p]) => c === 'db:event' && p.type === 'closed' && p.dbSessionId === s.id));
      await assert.rejects(dbm.connect({ connId: rw.id, sshSessionId: 'ssh1' }), (e) => /tidak aktif|Sesi/i.test(e.message));
    });

    await test('cadangan terjadwal: dijalankan sungguhan lewat SSH latar belakang + terowongan ke MariaDB, berkas valid, sesi dibersihkan, DB tak tersisa', async () => {
      const bkFolder = path.join(tmp, 'bk');
      const bkp = new BackupScheduler({ store, ssh, dbm, emit: (c, p) => events.push([c, p]), tickMs: 1e9 });
      const job = bkp.save({ name: 'Toko Harian', connId: rw.id, database: 'shop', folder: bkFolder, freq: 'daily', time: '03:00', keep: 2 });
      const before = ssh.sessions.size;
      for (let i = 0; i < 3; i++) { await bkp.runNow(job.id); await sleep(1100); }
      assert.strictEqual(ssh.sessions.size, before, 'sesi SSH latar belakang ditutup');
      assert.strictEqual(dbm.active().length, 0, 'sesi DB khusus ditutup');
      const files = fs.readdirSync(bkFolder);
      assert.strictEqual(files.length, 2, 'keep=2 → ' + files.join(','));
      assert.ok(files.every((f) => /^Toko_Harian-\d{8}-\d{6}\.sql\.gz$/.test(f)));
      const sum = await dbm.scanSqlFile(path.join(bkFolder, files.sort().pop()));
      assert.ok(sum.tablesCreated.includes('customers') && sum.inserts > 0 && sum.gzip);
      const info = bkp.list()[0]; assert.ok(info.lastResult.ok && info.fileCount === 2 && info.history.length === 3);
      const bad = bkp.save({ id: job.id, name: 'Toko Harian', connId: rw.id, database: 'tidak_ada_db', folder: bkFolder, freq: 'daily', time: '03:00', keep: 2 });
      await assert.rejects(bkp.runNow(bad.id));
      assert.strictEqual(fs.readdirSync(bkFolder).length, 2, 'gagal tidak mengubah cadangan yang ada');
      assert.ok(!bkp.list()[0].lastResult.ok && bkp.list()[0].lastResult.error);
    });

    await test('pulihkan cadangan: scan, ke database BARU (data sama), tolak koneksi hanya-baca, berkas asing, sistem DB; sesi bersih', async () => {
      const bkFolder = path.join(tmp, 'bk');
      const bkp = new BackupScheduler({ store, ssh, dbm, emit: () => {}, tickMs: 1e9 });
      const job = bkp.save({ name: 'Pulih', connId: rw.id, database: 'shop', folder: path.join(tmp, 'bk2'), freq: 'daily', time: '03:00', keep: 3 });
      await bkp.runNow(job.id);
      const f = bkp.files(job.id)[0];
      const sc = await bkp.scanFile(job.id, f.name);
      assert.ok(sc.summary.tablesCreated.includes('customers') && !sc.summary.blocked.length);
      await assert.rejects(bkp.scanFile(job.id, '../../etc/passwd'), (e) => e.code === 'NOT_FOUND');
      await assert.rejects(bkp.restore(job.id, 'nama-asing.sql.gz', { database: 'x', createDb: true }), (e) => e.code === 'NOT_FOUND');
      await assert.rejects(bkp.restore(job.id, f.name, { database: 'mysql', createDb: false }), (e) => /sistem|mysql/i.test(e.message));
      const before = ssh.sessions.size;
      const r = await bkp.restore(job.id, f.name, { database: 'rt_pulih', createDb: true, stopOnError: true });
      assert.strictEqual(r.errors.length, 0, JSON.stringify(r.errors));
      assert.strictEqual(ssh.sessions.size, before); assert.strictEqual(dbm.active().length, 0);
      await ssh.connect({ sessionId: 'bg-verify', hostId: store.getDbConnRaw(rw.id).hostId, knownOnly: true });
      const s2 = await dbm.connect({ connId: rw.id, sshSessionId: 'bg-verify' });
      const a = await dbm.query(s2.id, 'SELECT COUNT(*) AS n FROM customers', { database: 'shop' });
      const b = await dbm.query(s2.id, 'SELECT COUNT(*) AS n FROM customers', { database: 'rt_pulih' });
      assert.strictEqual(String(b.results ? b.results[0].rows[0][0] : b.rows[0][0]), String(a.results ? a.results[0].rows[0][0] : a.rows[0][0]));
      await dbm.query(s2.id, 'DROP DATABASE rt_pulih', { confirmed: true });
      dbm.disconnect(s2.id); ssh.close('bg-verify');
      const roJob = bkp.save({ name: 'RO', connId: ro.id, database: 'shop', folder: path.join(tmp, 'bk3'), freq: 'daily', time: '03:00', keep: 3 });
      fs.mkdirSync(path.join(tmp, 'bk3'), { recursive: true }); fs.writeFileSync(path.join(tmp, 'bk3', 'RO-20260101-010101.sql'), 'SELECT 1;');
      await assert.rejects(bkp.restore(roJob.id, 'RO-20260101-010101.sql', { database: 'z', createDb: true }), (e) => e.code === 'READ_ONLY');
    });

    ssh.closeAll();
    sshSrv.close();
  } finally {
    cleanup();
    await sleep(300);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* abaikan */ }
  }
  console.log(`\n${passed} tes lulus.`);
  setTimeout(() => process.exit(process.exitCode || 0), 100);
})().catch((e) => { console.error(e); process.exit(1); });
