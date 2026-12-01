'use strict';

/**
 * Pemindai keamanan server (HANYA-BACA). Satu skrip sh mengumpulkan fakta; analisis dilakukan di sini
 * dengan fungsi murni (mudah dites). Tidak ada perubahan di server: tidak memasang apa pun, tidak menulis berkas.
 * Opsi sudo (sudo -n) hanya dipakai untuk membaca (sshd -T, ufw status, /etc/shadow, iptables -S, proses di port).
 */
const { shq } = require('./server-tools');

const SEV_ORDER = { critical: 0, high: 1, medium: 2, low: 3, info: 4, ok: 5 };
const SEV_PENALTY = { critical: 30, high: 15, medium: 7, low: 2, info: 0, ok: 0 };

function buildScript(sudo) {
  const S = sudo ? "S='sudo -n'" : "S=''";
  return `${S}
echo '##os'; (. /etc/os-release 2>/dev/null; echo "$PRETTY_NAME"); uname -r 2>/dev/null; id -un; id -u
echo '##sshd'
for f in /etc/ssh/sshd_config.d/*.conf /etc/ssh/sshd_config; do [ -r "$f" ] && { echo "#file $f"; grep -v '^[[:space:]]*#' "$f"; }; done 2>/dev/null
echo '##sshd_t'; { $S sshd -T 2>/dev/null || $S /usr/sbin/sshd -T 2>/dev/null; }
echo '##ports'; { $S ss -tlnp 2>/dev/null || ss -tln 2>/dev/null || netstat -tln 2>/dev/null; }
echo '##firewall'
for u in ufw firewalld nftables; do echo "$u $(systemctl is-active $u 2>/dev/null)"; done
echo "ufwstatus $($S ufw status 2>/dev/null | head -n 1)"
echo "iptables $($S iptables -S 2>/dev/null | grep -c '^-A')"
echo '##bruteforce'
for u in fail2ban crowdsec sshguard; do echo "$u $(systemctl is-active $u 2>/dev/null)"; done
echo '##updates'
if command -v apt-get >/dev/null 2>&1; then
  o=$(apt-get -s -o Debug::NoLocking=1 upgrade 2>/dev/null | grep '^Inst')
  echo "mgr apt"; echo "pending $(printf '%s\\n' "$o" | grep -c .)"; echo "security $(printf '%s\\n' "$o" | grep -ci security)"
  echo "unattended $(dpkg -s unattended-upgrades 2>/dev/null | grep -c 'Status: install ok installed')"
elif command -v dnf >/dev/null 2>&1; then echo "mgr dnf"; echo "unattended $(systemctl is-enabled dnf-automatic.timer 2>/dev/null)"
else echo "mgr none"; fi
if [ -f /var/run/reboot-required ]; then echo "reboot yes"; else echo "reboot no"; fi
echo '##users'
awk -F: '$3==0{print "uid0 "$1}' /etc/passwd 2>/dev/null
$S awk -F: '($2==""){print "emptypw "$1}' /etc/shadow 2>/dev/null
echo '##authlog'
for f in /var/log/auth.log /var/log/secure; do if [ -r "$f" ]; then echo "file $f"; echo "total $(grep -c 'Failed password' "$f")"; grep 'Failed password' "$f" | tail -n 5000 | grep -oE 'from [0-9a-fA-F:.]+' | sort | uniq -c | sort -rn | head -n 5 | sed 's/^/top /'; fi; done
echo '##files'
find /var/www /srv /home /opt -maxdepth 4 -name .env -type f -perm /o+r 2>/dev/null | head -n 20 | sed 's/^/envperm /'
find /var/www /srv -maxdepth 3 -type d -perm -0002 ! -perm -1000 2>/dev/null | head -n 20 | sed 's/^/wwdir /'
find /var/www /srv -maxdepth 6 \\( -path '*/public/*' -o -path '*/public_html/*' -o -path '*/html/*' \\) \\( -type f \\( -name '.env' -o -name '*.sql' -o -name '*.sql.gz' -o -name '*.bak' -o -name 'id_rsa' -o -name '.git-credentials' \\) -o -type d -name .git \\) 2>/dev/null | head -n 20 | sed 's/^/exposed /'
echo '##end'`;
}

const scanCommand = (sudo) => `sh -c ${shq(buildScript(!!sudo))}`;

function sections(stdout) {
  const s = {}; let cur = null;
  for (const line of String(stdout).split('\n')) {
    const m = /^##(\w+)$/.exec(line.trim());
    if (m) { cur = m[1]; s[cur] = []; } else if (cur !== null && line.trim() !== '') s[cur].push(line.replace(/\r$/, ''));
  }
  return s;
}

// ---------- SSH ----------
function parseSshdFiles(lines) {
  const cfg = {}; let skip = false;
  for (const raw of lines) {
    if (raw.startsWith('#file ')) { skip = false; continue; }
    const m = /^\s*([A-Za-z]+)\s+(.+?)\s*$/.exec(raw);
    if (!m) continue;
    const k = m[1].toLowerCase();
    if (k === 'match') { skip = true; continue; }
    if (skip) continue;
    if (!(k in cfg)) cfg[k] = m[2].replace(/^"|"$/g, '').toLowerCase();
  }
  return cfg;
}
function parseSshdT(lines) {
  const cfg = {};
  for (const raw of lines) { const m = /^([a-z0-9]+)\s+(.*)$/i.exec(raw.trim()); if (m && !(m[1].toLowerCase() in cfg)) cfg[m[1].toLowerCase()] = m[2].toLowerCase(); }
  return cfg;
}

// ---------- port ----------
const LOOPBACK = (a) => /^(127\.|::1$|\[::1\]$|localhost$)/.test(a);
function parsePorts(lines) {
  const out = []; const seen = new Set();
  for (const line of lines) {
    const t = line.trim().split(/\s+/);
    let local = null;
    if (t[0] === 'LISTEN' && t.length >= 5) local = t[3];
    else if (/^tcp/.test(t[0]) && t.length >= 4) local = t[3];
    if (!local) continue;
    const i = local.lastIndexOf(':'); if (i < 0) continue;
    const port = Number(local.slice(i + 1));
    let addr = local.slice(0, i).replace(/%.*$/, '');
    if (!Number.isInteger(port) || port <= 0) continue;
    if (addr === '*' || addr === '') addr = '0.0.0.0';
    const pm = /\(\("([^"]+)"/.exec(line);
    const key = addr + ':' + port;
    if (seen.has(key)) continue; seen.add(key);
    out.push({ addr, port, public: !LOOPBACK(addr), proc: pm ? pm[1] : '' });
  }
  return out.sort((a, b) => a.port - b.port);
}

const RISKY_PORTS = {
  23: ['critical', 'Telnet (tanpa enkripsi)'], 2375: ['critical', 'Docker API tanpa TLS (kendali penuh server)'],
  3306: ['high', 'MySQL/MariaDB'], 5432: ['high', 'PostgreSQL'], 6379: ['high', 'Redis'], 27017: ['high', 'MongoDB'], 11211: ['high', 'Memcached'],
  9200: ['high', 'Elasticsearch'], 5900: ['high', 'VNC'], 3389: ['high', 'RDP'], 445: ['high', 'SMB'], 139: ['high', 'NetBIOS'], 1433: ['high', 'MS SQL Server'],
  5984: ['medium', 'CouchDB'], 21: ['medium', 'FTP (tanpa enkripsi)'], 2376: ['medium', 'Docker API (TLS)'],
};

const kv = (lines) => { const m = {}; for (const l of lines || []) { const i = l.indexOf(' '); if (i > 0) m[l.slice(0, i)] = l.slice(i + 1).trim(); } return m; };

/** @returns {{score:number,label:string,findings:object[],facts:object}} */
function analyze(stdout, { sudo = false } = {}) {
  const s = sections(stdout);
  if (!s.end) throw new Error('Pemindaian tidak selesai (output tidak lengkap).');
  const F = []; const add = (id, severity, title, detail, fix) => F.push({ id, severity, title, detail: detail || '', fix: fix || '' });
  const facts = {};

  // OS
  const os = s.os || [];
  facts.os = os[0] || ''; facts.kernel = os[1] || ''; facts.user = os[2] || ''; facts.isRoot = os[3] === '0';

  // SSH
  const eff = s.sshd_t && s.sshd_t.length ? parseSshdT(s.sshd_t) : null;
  const files = s.sshd && s.sshd.length ? parseSshdFiles(s.sshd) : null;
  const cfg = eff || files;
  facts.sshSource = eff ? 'sshd -T' : files ? 'berkas konfigurasi' : 'tidak terbaca';
  if (!cfg) {
    add('ssh-unreadable', 'info', 'Konfigurasi SSH tidak terbaca', 'Tanpa akses baca ke /etc/ssh/sshd_config.', sudo ? '' : 'Aktifkan opsi "sudo" lalu pindai ulang.');
  } else {
    const g = (k, d) => (k in cfg ? cfg[k] : d);
    const root = g('permitrootlogin', 'prohibit-password'); const pw = g('passwordauthentication', 'yes');
    facts.ssh = { permitRootLogin: root, passwordAuthentication: pw, port: g('port', '22'), maxAuthTries: g('maxauthtries', '6') };
    if (g('permitemptypasswords', 'no') === 'yes') add('ssh-empty', 'critical', 'SSH mengizinkan password kosong', 'PermitEmptyPasswords yes.', 'Set PermitEmptyPasswords no di sshd_config lalu reload sshd.');
    if (root === 'yes' && pw === 'yes') add('ssh-root-pw', 'critical', 'Root boleh login dengan password lewat SSH', 'PermitRootLogin yes dan PasswordAuthentication yes: sasaran utama brute force.', 'Set PermitRootLogin no (atau prohibit-password) dan PasswordAuthentication no; pakai SSH key.');
    else if (root === 'yes') add('ssh-root', 'high', 'Login root lewat SSH diizinkan', 'PermitRootLogin yes.', 'Gunakan user biasa + sudo, set PermitRootLogin no.');
    else if (root === 'no') add('ssh-root', 'ok', 'Login root lewat SSH dimatikan');
    else add('ssh-root', 'low', 'Root boleh login dengan key', `PermitRootLogin ${root}.`, 'Pertimbangkan user biasa + sudo dan PermitRootLogin no.');
    if (pw === 'yes' && root !== 'yes') add('ssh-pw', 'medium', 'Login SSH dengan password aktif', 'PasswordAuthentication yes.', 'Setelah key terpasang, set PasswordAuthentication no.');
    else if (pw === 'no') add('ssh-pw', 'ok', 'Login SSH hanya dengan key');
    if (Number(g('maxauthtries', '6')) > 6) add('ssh-tries', 'low', 'MaxAuthTries terlalu longgar', `MaxAuthTries ${g('maxauthtries', '6')}.`, 'Set MaxAuthTries 3–4.');
    if (g('x11forwarding', 'no') === 'yes') add('ssh-x11', 'low', 'X11 forwarding aktif', 'Jarang dibutuhkan di server.', 'Set X11Forwarding no.');
    if (g('port', '22') === '22') add('ssh-port', 'info', 'SSH memakai port standar 22', 'Port ini paling sering dipindai; bukan celah, tetapi mengurangi derau log bila dipindah.', '');
  }

  // Port
  const ports = parsePorts(s.ports || []);
  facts.ports = ports; facts.publicPorts = [...new Set(ports.filter((p) => p.public).map((p) => p.port))];
  if (!ports.length) add('ports-unreadable', 'info', 'Daftar port tidak terbaca', 'Perintah ss/netstat tidak tersedia.', '');
  for (const p of ports.filter((x) => x.public)) {
    const r = RISKY_PORTS[p.port];
    if (!r) continue;
    const viaDocker = /docker/.test(p.proc);
    add('port-' + p.port, r[0], `Port ${p.port} (${r[1]}) terbuka ke jaringan`, `Mendengarkan di ${p.addr}:${p.port}${p.proc ? ' (' + p.proc + ')' : ''}.${viaDocker ? ' Port yang dipublikasikan Docker melewati aturan ufw.' : ''}`,
      p.port === 2375 ? 'Matikan API TCP Docker, atau pakai TLS (2376).' : 'Ikat ke 127.0.0.1 (atau batasi dengan firewall) dan akses lewat terowongan SSH seperti yang dipakai Abux.');
  }
  if (ports.length && !F.some((f) => f.id.startsWith('port-') && f.severity !== 'low')) add('ports-ok', 'ok', 'Tidak ada layanan sensitif yang terbuka ke jaringan', `Port publik: ${facts.publicPorts.join(', ') || '(tidak ada)'}.`);

  // Firewall
  const fw = kv(s.firewall);
  const ufwActive = fw.ufw === 'active' || /status:\s*active/i.test(fw.ufwstatus || '');
  const fwActive = ufwActive || fw.firewalld === 'active' || Number(fw.iptables) > 3;
  facts.firewall = { ufw: fw.ufw || '', firewalld: fw.firewalld || '', iptablesRules: Number(fw.iptables) || 0 };
  if (fwActive) add('fw', 'ok', 'Firewall aktif', ufwActive ? 'ufw aktif.' : fw.firewalld === 'active' ? 'firewalld aktif.' : `iptables: ${fw.iptables} aturan.`);
  else if (/inactive/i.test(fw.ufwstatus || '')) add('fw', 'medium', 'ufw terpasang tetapi tidak aktif', '', 'Izinkan port yang dibutuhkan (22/80/443) lalu jalankan: ufw enable.');
  else add('fw', 'medium', 'Tidak ada firewall aktif yang terdeteksi', sudo ? 'ufw/firewalld/iptables tidak menunjukkan aturan aktif.' : 'Tanpa sudo, aturan iptables/ufw tidak bisa dibaca.', 'Abaikan bila Anda memakai firewall dari penyedia cloud (security group). Jika tidak, pasang ufw.');

  // Brute force
  const bf = kv(s.bruteforce);
  const guard = ['fail2ban', 'crowdsec', 'sshguard'].find((k) => bf[k] === 'active');
  if (guard) add('bf', 'ok', 'Perlindungan brute force aktif', guard + ' berjalan.');
  else add('bf', cfg && facts.ssh && facts.ssh.passwordAuthentication === 'yes' ? 'medium' : 'low', 'Tidak ada fail2ban/crowdsec yang aktif', 'Percobaan login berulang tidak diblokir otomatis.', 'apt install fail2ban (aktif otomatis untuk SSH).');

  // Pembaruan
  const up = kv(s.updates);
  facts.updates = { manager: up.mgr || 'none', pending: Number(up.pending) || 0, security: Number(up.security) || 0 };
  if (up.mgr === 'apt') {
    const pend = Number(up.pending) || 0; const sec = Number(up.security) || 0;
    if (sec > 0) add('upd', 'high', `${sec} pembaruan keamanan belum dipasang`, `Total ${pend} paket dapat diperbarui (berdasar cache apt terakhir).`, 'apt update && apt upgrade');
    else if (pend >= 20) add('upd', 'medium', `${pend} paket belum diperbarui`, 'Berdasar cache apt terakhir.', 'apt update && apt upgrade');
    else if (pend > 0) add('upd', 'low', `${pend} paket belum diperbarui`, 'Berdasar cache apt terakhir.', 'apt update && apt upgrade');
    else add('upd', 'ok', 'Paket sudah terbaru (menurut cache apt)');
    if (Number(up.unattended) < 1) add('upd-auto', 'low', 'Pembaruan keamanan otomatis belum aktif', 'unattended-upgrades tidak terpasang.', 'apt install unattended-upgrades');
  } else add('upd', 'info', 'Status pembaruan tidak dapat diperiksa', 'Hanya apt yang diperiksa saat ini.', '');
  if (up.reboot === 'yes') add('reboot', 'medium', 'Server perlu di-restart', 'Pembaruan kernel/library menunggu restart.', 'Jadwalkan reboot di jam sepi.');

  // Pengguna
  const us = (s.users || []);
  const uid0 = us.filter((l) => l.startsWith('uid0 ')).map((l) => l.slice(5)).filter((n) => n !== 'root');
  const emptypw = us.filter((l) => l.startsWith('emptypw ')).map((l) => l.slice(8));
  if (uid0.length) add('uid0', 'critical', 'Ada akun selain root dengan UID 0', uid0.join(', '), 'Hapus atau ubah UID akun tersebut.');
  if (emptypw.length) add('emptypw', 'critical', 'Ada akun tanpa password', emptypw.join(', '), 'Kunci akun: passwd -l <nama>, atau beri password.');
  if (!uid0.length && !emptypw.length) add('users', sudo ? 'ok' : 'info', sudo ? 'Tidak ada akun UID 0 tambahan atau akun tanpa password' : 'Tidak ada akun UID 0 tambahan', sudo ? '' : 'Akun tanpa password hanya bisa diperiksa dengan sudo.');

  // Log autentikasi
  const al = s.authlog || [];
  const total = Number((al.find((l) => l.startsWith('total ')) || '').slice(6)) || 0;
  const tops = al.filter((l) => l.startsWith('top ')).map((l) => { const m = /^top\s+(\d+)\s+from\s+(\S+)/.exec(l); return m ? { count: Number(m[1]), ip: m[2] } : null; }).filter(Boolean);
  facts.failedLogins = { total, top: tops };
  if (al.length) {
    if (total > 1000) add('authlog', 'medium', `${total} percobaan login gagal di log saat ini`, 'Server sedang dipindai/diserang. Teratas: ' + tops.map((t) => `${t.ip} (${t.count})`).join(', '), 'Pastikan login password dimatikan dan fail2ban aktif.');
    else if (total > 100) add('authlog', 'low', `${total} percobaan login gagal di log saat ini`, tops.map((t) => `${t.ip} (${t.count})`).join(', '), '');
    else add('authlog', 'ok', `Percobaan login gagal sedikit (${total})`);
  } else add('authlog', 'info', 'Log autentikasi tidak terbaca', 'Butuh akses baca ke /var/log/auth.log.', sudo ? '' : 'Coba opsi sudo.');

  // Berkas
  const fl = s.files || [];
  const pick = (p) => fl.filter((l) => l.startsWith(p + ' ')).map((l) => l.slice(p.length + 1));
  const envp = pick('envperm'); const wwd = pick('wwdir'); const exposed = pick('exposed');
  if (exposed.length) add('exposed', 'critical', `${exposed.length} berkas sensitif berada di folder publik web`, exposed.join('\n'), 'Pindahkan keluar dari folder public/ dan ganti rahasia yang mungkin sudah terbaca orang lain.');
  if (envp.length) add('envperm', 'high', `${envp.length} berkas .env dapat dibaca semua user di server`, envp.join('\n'), 'chmod 640 (atau 600) dan pastikan pemilik/grupnya tepat. Pengelola .env Abux memberi 600 pada berkas baru.');
  if (wwd.length) add('wwdir', 'medium', `${wwd.length} folder web dapat ditulis semua user (777)`, wwd.join('\n'), 'Ganti dengan 755/775 dan pemilik yang tepat (mis. chown -R www-data).');
  if (!exposed.length && !envp.length && !wwd.length) add('files', 'ok', 'Tidak ditemukan .env terbuka, folder 777, atau berkas sensitif di folder publik', 'Dicari di /var/www, /srv, /home, /opt.');

  F.sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity]);
  let score = 100;
  for (const f of F) score -= SEV_PENALTY[f.severity] || 0;
  score = Math.max(0, score);
  const label = score >= 90 ? 'Baik' : score >= 70 ? 'Cukup' : score >= 50 ? 'Perlu perhatian' : 'Berisiko';
  const counts = {}; for (const f of F) counts[f.severity] = (counts[f.severity] || 0) + 1;
  return { score, label, findings: F, facts, counts, sudo: !!sudo, checkedAt: Date.now() };
}

/** Laporan Markdown untuk disimpan/dibagikan. */
function toMarkdown(res, hostName) {
  const sev = { critical: 'KRITIS', high: 'TINGGI', medium: 'SEDANG', low: 'RENDAH', info: 'INFO', ok: 'OK' };
  const lines = [`# Laporan keamanan: ${hostName || 'server'}`, '', `Tanggal: ${new Date(res.checkedAt).toISOString()}`, `Skor: ${res.score}/100 (${res.label})`, res.facts.os ? `Sistem: ${res.facts.os}, kernel ${res.facts.kernel}` : '', '', '_Pemindaian hanya-baca; tidak ada yang diubah di server._', ''];
  for (const f of res.findings) {
    lines.push(`## [${sev[f.severity]}] ${f.title}`);
    if (f.detail) lines.push('', f.detail.split('\n').map((l) => (f.detail.includes('\n') ? '- ' + l : l)).join('\n'));
    if (f.fix) lines.push('', `Saran: ${f.fix}`);
    lines.push('');
  }
  return lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
}

class ScanManager {
  constructor({ ssh }) { this.ssh = ssh; this.busy = new Set(); }

  async scan(sessionId, { sudo = false } = {}) {
    if (this.busy.has(sessionId)) throw new Error('Pemindaian sedang berjalan.');
    this.busy.add(sessionId);
    try {
      const r = await this.ssh.exec(sessionId, scanCommand(sudo));
      return analyze(r.stdout, { sudo });
    } finally { this.busy.delete(sessionId); }
  }
}

module.exports = { ScanManager, analyze, buildScript, scanCommand, parsePorts, parseSshdFiles, parseSshdT, toMarkdown, sections, RISKY_PORTS };
