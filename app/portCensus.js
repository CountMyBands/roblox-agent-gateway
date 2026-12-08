// @ts-check
// A port census for the log when this PC runs out of ephemeral ports (NETWORK_LOCAL_PORTS_GONE_CODES): how many TCP
// sockets are in each state, which remote ports hold the most TIME_WAIT sockets, and which processes own the most open
// connections, so the next exhaustion names its source. Windows only (netstat -ano, tasklist); read only.
import { execFile } from 'node:child_process';
import { NETWORK_DOORWAY_STOP_WAIT_MS, NETWORK_PORT_CENSUS_TOP } from '../src/constants/network.js';

/** @param {string} cmd @param {string[]} args @returns {Promise<string>} */
const textOf = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { windowsHide: true, timeout: NETWORK_DOORWAY_STOP_WAIT_MS, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => resolve(error ? '' : String(stdout))); // not-a-rule: bytes in a MB
});

/** @param {Map<string, number>} counts @param {number} top */
const most = (counts, top) => [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, top);

/**
 * The census as one line, from `netstat -ano -p tcp` and `tasklist /FO CSV /NH` output.
 * @param {string} netstat @param {string} tasklist @param {number} [top]
 */
export function censusLine(netstat, tasklist, top = NETWORK_PORT_CENSUS_TOP) {
  /** @type {Map<string, number>} */ const states = new Map();
  /** @type {Map<string, number>} */ const waits = new Map();
  /** @type {Map<string, number>} */ const owners = new Map();
  for (const line of netstat.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols[0] !== 'TCP' || cols.length < 5) continue; // not-a-rule: netstat -ano's columns
    const [, , remote, state, pid] = cols;
    states.set(state, (states.get(state) ?? 0) + 1);
    if (state === 'TIME_WAIT') { const port = remote.slice(remote.lastIndexOf(':') + 1); waits.set(port, (waits.get(port) ?? 0) + 1); }
    else if (state !== 'LISTENING' && pid !== '0') owners.set(pid, (owners.get(pid) ?? 0) + 1);
  }
  /** @type {Map<string, string>} */ const names = new Map();
  for (const line of tasklist.split(/\r?\n/)) {
    const m = /^"([^"]+)","(\d+)"/.exec(line.trim());
    if (m) names.set(m[2], m[1]);
  }
  const total = [...states.values()].reduce((a, b) => a + b, 0);
  const byState = most(states, states.size).map(([s, n]) => `${n} ${s}`).join(', ');
  const waitsTo = most(waits, top).map(([p, n]) => `${p} (${n})`).join(', ');
  const ownedBy = most(owners, top).map(([pid, n]) => `${names.get(pid) ?? '?'} pid ${pid} (${n})`).join(', ');
  return `Port census: ${total} TCP sockets (${byState || 'none'}); most TIME_WAIT to ports ${waitsTo || 'none'}; most open connections: ${ownedBy || 'none'}.`;
}

/** The census now, or null off Windows or when netstat gives nothing. @returns {Promise<string|null>} */
export async function portCensus() {
  if (process.platform !== 'win32') return null;
  const [netstat, tasklist] = await Promise.all([textOf('netstat', ['-ano', '-p', 'tcp']), textOf('tasklist', ['/FO', 'CSV', '/NH'])]);
  return netstat ? censusLine(netstat, tasklist) : null;
}
