'use strict';

/** Pengelola service systemd lewat SSH exec. Perintah dibangun murni (mudah dites) dan nama unit divalidasi ketat. */
const { shq } = require('./server-tools');

class ServiceError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

const UNIT_RE = /^[A-Za-z0-9][A-Za-z0-9:_.@\\-]{0,100}\.service$/;
const ACTIONS = { start: ['start'], stop: ['stop'], restart: ['restart'], reload: ['reload'], enable: ['enable'], disable: ['disable'], 'enable-now': ['enable', '--now'], 'disable-now': ['disable', '--now'] };
// Menghentikan/menonaktifkan ini bisa mengunci Anda dari server.
const PROTECTED = /^(ssh|sshd|dbus|dbus-broker|networking|network|NetworkManager|systemd-networkd|systemd-logind|systemd-resolved|getty@.*|serial-getty@.*|user@.*|systemd-.*)\.service$/;
const sudoPrefix = (sudo) => (sudo ? 'sudo -n ' : '');

function checkUnit(u) {
  const s = String(u || '');
  if (!UNIT_RE.test(s)) throw new ServiceError('Nama service tidak valid.', 'BAD_UNIT');
  return s;
}

const LIST_CMD = "systemctl list-units --type=service --all --no-pager --plain --no-legend 2>/dev/null; echo '__FILES__'; systemctl list-unit-files --type=service --no-pager --plain --no-legend 2>/dev/null";

/** Gabungkan list-units dan list-unit-files. */
function parseList(stdout) {
  const [a, b = ''] = stdout.split(/^__FILES__$/m);
  const map = new Map();
  for (const line of a.split('\n')) {
    const m = /^[●*\s]*(\S+\.service)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/.exec(line);
    if (!m || m[1].includes('@.')) continue;
    map.set(m[1], { unit: m[1], load: m[2], active: m[3], sub: m[4], description: m[5].trim(), enabled: '' });
  }
  for (const line of b.split('\n')) {
    const m = /^(\S+\.service)\s+(\S+)/.exec(line);
    if (!m || m[1].includes('@.')) continue;
    const u = map.get(m[1]) || { unit: m[1], load: 'loaded', active: 'inactive', sub: 'dead', description: '', enabled: '' };
    u.enabled = m[2];
    map.set(m[1], u);
  }
  const rank = (u) => (u.active === 'failed' ? 0 : u.active === 'active' ? 1 : 2);
  return [...map.values()].filter((u) => u.load !== 'not-found').sort((x, y) => rank(x) - rank(y) || x.unit.localeCompare(y.unit));
}

function actionCmd(action, unit, sudo) {
  const a = ACTIONS[action];
  if (!a) throw new ServiceError('Aksi tidak dikenal.', 'BAD_ACTION');
  const u = checkUnit(unit);
  if ((action.startsWith('stop') || action.startsWith('disable')) && PROTECTED.test(u)) throw new ServiceError(`${u} dilindungi: menghentikan atau menonaktifkannya bisa mengunci Anda dari server. Lakukan manual lewat terminal bila memang perlu.`, 'PROTECTED');
  return `${sudoPrefix(sudo)}systemctl ${a.join(' ')} -- ${shq(u)} 2>&1; echo "__RC=$?"; systemctl is-active -- ${shq(u)} 2>/dev/null; true`;
}
const statusCmd = (unit, sudo) => `${sudoPrefix(sudo)}systemctl status --no-pager -n 0 -- ${shq(checkUnit(unit))} 2>&1`;
function logsCmd(unit, { lines = 200, sudo = false } = {}) {
  const n = Math.min(1000, Math.max(20, Math.floor(Number(lines)) || 200));
  return `${sudoPrefix(sudo)}journalctl -u ${shq(checkUnit(unit))} -n ${n} --no-pager 2>&1`;
}

class ServiceManager {
  constructor({ ssh }) { this.ssh = ssh; }
  async list(sessionId) {
    const r = await this.ssh.exec(sessionId, LIST_CMD);
    const items = parseList(r.stdout);
    if (!items.length) throw new ServiceError('Tidak ada data systemd. Server ini mungkin tidak memakai systemd.', 'NO_SYSTEMD');
    return items;
  }
  async action(sessionId, { unit, action, sudo }) {
    const r = await this.ssh.exec(sessionId, actionCmd(action, unit, sudo));
    const out = r.stdout.replace(/__RC=\d+\n?/, '');
    const rc = /__RC=(\d+)/.exec(r.stdout);
    const lines = out.trim().split('\n');
    const active = lines.length ? lines[lines.length - 1].trim() : '';
    const msg = lines.slice(0, -1).join('\n').trim();
    return { ok: rc ? Number(rc[1]) === 0 : false, message: msg, active };
  }
  async status(sessionId, unit, sudo) { return { text: (await this.ssh.exec(sessionId, statusCmd(unit, sudo))).stdout.slice(-6000) }; }
  async logs(sessionId, unit, opts) { return { text: (await this.ssh.exec(sessionId, logsCmd(unit, opts))).stdout.slice(-200000) }; }
}

module.exports = { ServiceManager, ServiceError, parseList, actionCmd, statusCmd, logsCmd, checkUnit, PROTECTED, LIST_CMD };
