'use strict';

/**
 * Dashboard semua server: untuk tiap host tersimpan, sambung di latar belakang (hanya ke host yang host key-nya
 * sudah dikenal dan kredensialnya tersimpan), jalankan satu skrip hanya-baca, lalu nilai kesehatannya.
 */
const crypto = require('crypto');

const SNAPSHOT_SCRIPT = String.raw`
echo "HOSTNAME=$(hostname 2>/dev/null)"
if [ -r /etc/os-release ]; then . /etc/os-release 2>/dev/null; echo "OS=$PRETTY_NAME"; fi
echo "UPTIME=$(cut -d' ' -f1 /proc/uptime 2>/dev/null)"
echo "LOAD=$(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null)"
echo "CORES=$(nproc 2>/dev/null || grep -c '^processor' /proc/cpuinfo 2>/dev/null)"
a=$(head -n1 /proc/stat 2>/dev/null); sleep 1; b=$(head -n1 /proc/stat 2>/dev/null)
echo "CPU=$(printf '%s\n%s\n' "$a" "$b" | awk 'NR==1{for(k=2;k<=NF;k++)t1+=$k;i1=$5+$6}NR==2{for(k=2;k<=NF;k++)t2+=$k;i2=$5+$6}END{d=t2-t1;if(d>0)printf "%.0f",(1-(i2-i1)/d)*100}')"
awk '/^MemTotal/{t=$2}/^MemAvailable/{a=$2}END{print "MEM="t" "a}' /proc/meminfo 2>/dev/null
df -P -k / 2>/dev/null | awk 'NR==2{gsub("%","",$5);print "DISK="$2" "$3" "$5}'
if command -v apt-get >/dev/null 2>&1; then echo "UPDATES=$(apt-get -s -o Debug::NoLocking=1 upgrade 2>/dev/null | grep -c '^Inst ')"; fi
if [ -f /var/run/reboot-required ]; then echo "REBOOT=1"; else echo "REBOOT=0"; fi
if command -v systemctl >/dev/null 2>&1; then echo "FAILED=$(systemctl --failed --no-legend --plain 2>/dev/null | grep -c .)"; fi
`;

const numOrNull = (v) => { const n = Number(v); return v !== undefined && v !== '' && Number.isFinite(n) ? n : null; };

/** Uraikan keluaran SNAPSHOT_SCRIPT. Bidang yang tidak tersedia bernilai null. */
function parseSnapshot(stdout) {
  const kv = {};
  for (const line of String(stdout).split('\n')) { const i = line.indexOf('='); if (i > 0) kv[line.slice(0, i)] = line.slice(i + 1).trim(); }
  const load = (kv.LOAD || '').split(/\s+/).map(Number).filter(Number.isFinite);
  const mem = (kv.MEM || '').split(/\s+/).map(Number);
  const disk = (kv.DISK || '').split(/\s+/).map(Number);
  return {
    hostname: kv.HOSTNAME || null, os: kv.OS || null,
    uptime: numOrNull(kv.UPTIME), load: load.length === 3 ? load : null, cores: numOrNull(kv.CORES), cpu: numOrNull(kv.CPU),
    mem: mem.length === 2 && mem[0] > 0 && Number.isFinite(mem[1]) ? { total: mem[0] * 1024, available: mem[1] * 1024 } : null,
    disk: disk.length === 3 && disk[0] > 0 ? { total: disk[0] * 1024, used: disk[1] * 1024, pct: disk[2] } : null,
    updates: numOrNull(kv.UPDATES), reboot: kv.REBOOT === '1', failedUnits: numOrNull(kv.FAILED),
  };
}

/** Nilai kesehatan: ok / warn / crit beserta alasannya. Murni. */
function assess(s) {
  const reasons = []; let level = 0;
  const bump = (lv, text) => { reasons.push({ level: lv === 2 ? 'crit' : lv === 1 ? 'warn' : 'info', text }); level = Math.max(level, lv); };
  if (s.disk) { if (s.disk.pct >= 95) bump(2, `Disk hampir penuh (${s.disk.pct}%)`); else if (s.disk.pct >= 85) bump(1, `Disk menipis (${s.disk.pct}%)`); }
  if (s.mem) {
    const used = Math.round((1 - s.mem.available / s.mem.total) * 100);
    if (used >= 95) bump(2, `RAM hampir habis (${used}%)`); else if (used >= 90) bump(1, `RAM tinggi (${used}%)`);
  }
  if (s.load && s.cores) {
    const r = s.load[0] / s.cores;
    if (r >= 2) bump(2, `Beban sangat tinggi (${s.load[0].toFixed(2)} pada ${s.cores} core)`); else if (r >= 1.2) bump(1, `Beban tinggi (${s.load[0].toFixed(2)} pada ${s.cores} core)`);
  }
  if (s.cpu != null && s.cpu >= 95) bump(1, `CPU ${s.cpu}%`);
  if (s.failedUnits) bump(1, `${s.failedUnits} service gagal`);
  if (s.reboot) bump(1, 'Perlu restart server (pembaruan kernel/sistem)');
  if (s.updates) bump(0, `${s.updates} pembaruan tertunda`);
  return { status: level === 2 ? 'crit' : level === 1 ? 'warn' : 'ok', reasons };
}

function classifyError(e) {
  const code = e && e.code;
  const msg = (e && e.message) || String(e);
  if (code === 'NEEDS_SECRET') return { status: 'nocred', error: 'Password/passphrase belum tersimpan, jadi tidak bisa dipantau otomatis.' };
  if (code === 'HOSTKEY_UNKNOWN') return { status: 'unverified', error: msg };
  if (code === 'HOSTKEY_CHANGED') return { status: 'error', error: msg };
  return { status: 'offline', error: msg };
}

class FleetManager {
  constructor({ store, ssh, now = () => Date.now(), timeoutMs = 45000 }) { this.store = store; this.ssh = ssh; this.now = now; this.timeoutMs = timeoutMs; this.cache = new Map(); this.busy = false; }

  list() {
    return this.store.listHosts().filter((h) => h.id !== this.store.data.demoHostId).map((h) => ({ host: { id: h.id, name: h.name, hostname: h.hostname, color: h.color || '', group: h.group || '' }, result: this.cache.get(h.id) || null }));
  }

  async check(hostId) {
    const h = this.store.getHostRaw(hostId);
    if (!h) return null;
    const at = this.now();
    const sessionId = 'bg-' + crypto.randomUUID();
    let res;
    let timer;
    try {
      await this.ssh.connect({ sessionId, hostId, knownOnly: true });
      const run = this.ssh.exec(sessionId, SNAPSHOT_SCRIPT);
      const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('Server tidak menjawab (waktu habis).')), this.timeoutMs); });
      const r = await Promise.race([run, timeout]);
      const snap = parseSnapshot(r.stdout);
      if (!snap.mem && !snap.disk && snap.uptime == null) throw new Error('Server tidak mengembalikan data (bukan Linux?).');
      res = { at, ...assess(snap), snapshot: snap, error: null };
    } catch (e) {
      res = { at, snapshot: null, reasons: [], ...classifyError(e) };
    } finally {
      if (timer) clearTimeout(timer);
      try { this.ssh.close(sessionId); } catch (_) { /* abaikan */ }
    }
    this.cache.set(hostId, res);
    return res;
  }

  /** Periksa beberapa host (bawaan: semua) dengan paralelisme terbatas. */
  async refresh(ids, { concurrency = 4, onResult } = {}) {
    const all = this.store.listHosts().filter((h) => h.id !== this.store.data.demoHostId).map((h) => h.id);
    const todo = (ids && ids.length ? ids.filter((i) => all.includes(i)) : all).slice();
    const workers = Array.from({ length: Math.min(concurrency, todo.length) }, async () => {
      while (todo.length) {
        const id = todo.shift();
        const r = await this.check(id);
        if (onResult && r) onResult(id, r);
      }
    });
    await Promise.all(workers);
    return this.list();
  }
}

module.exports = { FleetManager, parseSnapshot, assess, classifyError, SNAPSHOT_SCRIPT };
