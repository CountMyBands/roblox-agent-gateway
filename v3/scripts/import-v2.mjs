// Dry run of the v2 → v3 config import: reads a v2 data folder and shows
// what v3 would carry over. Writes nothing. Secret values are never shown.
//
//   node scripts/import-v2.mjs --from "%APPDATA%/roblox-agent-gateway" [--json]
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { importV2 } from '../src/import/v2.js';

const args = process.argv.slice(2);
const fromAt = args.indexOf('--from');
const dir = fromAt >= 0 ? args[fromAt + 1] : null;
if (!dir) {
  console.error('Usage: node scripts/import-v2.mjs --from <v2 data folder> [--json]\n(The v2 hub keeps it in %APPDATA%/roblox-agent-gateway.)');
  process.exit(2);
}

let result;
try {
  result = importV2(path.resolve(dir), createRegistry());
} catch (e) {
  console.error(`Import failed: ${e.message}`);
  process.exit(1);
}

if (args.includes('--json')) {
  console.log(JSON.stringify(result, null, 2));
  process.exit(0);
}

const show = (v) => (typeof v === 'string' ? `"${v}"` : JSON.stringify(v));
const lines = [];
lines.push(`v2 import, dry run (nothing written) from ${path.resolve(dir)}`, '');

lines.push(`Machines (${result.machines.length})`);
for (const m of result.machines) {
  lines.push(`  ${m.id}  "${m.label || m.id}"  ${m.transport.kind} (${path.basename(m.transport.command.replace(/\\/g, '/'))})${m.enabled ? '' : '  turned off'}`);
}

const changed = result.report.filter((r) => r.changed);
const count = Object.keys(result.values.global).length + Object.values(result.values.machines).reduce((n, m) => n + Object.keys(m).length, 0);
lines.push('', `Different from the default (${changed.length} lines, ${count} values)`);
for (const r of changed) {
  const where = r.scope === 'machine' ? `machine ${r.target}` : 'everywhere';
  lines.push(`  ${r.title} [${where}]: ${show(r.value)}  (default ${show(r.default)}; v2 ${r.from})${r.note ? `\n      ${r.note}` : ''}`);
}

const same = result.report.length - changed.length;
lines.push('', `Set in v2 but same as the default: ${same} (left at the default)`);

lines.push('', `Secrets (${result.secrets.length}), values never shown, each → OS keychain`);
for (const s of result.secrets) lines.push(`  ${s.what}  (${s.source})`);

const { accounts, devices, signIn } = result.records;
lines.push('', 'Records carried as data, not rules');
lines.push(`  Accounts: ${accounts.map((a) => `${a.label}${a.active ? ' (active)' : ''}, ${a.keys.length} key(s)`).join('; ') || 'none'}`);
lines.push(`  Paired devices: ${devices.map((d) => `${d.name}${d.enabled ? '' : ' (off)'}`).join(', ') || 'none'}`);
lines.push(`  Sign-in states: ${signIn.map((s) => `${s.machine} ${s.state}`).join(', ') || 'none saved'}`);

lines.push('', `Unmapped (${result.unmapped.length})`);
for (const u of result.unmapped) lines.push(`  ${u.key}${u.value === undefined ? '' : ` = ${show(u.value)}`}: ${u.reason}`);

if (result.notRead.length) {
  lines.push('', `Other files left alone (${result.notRead.length})`);
  for (const f of result.notRead) lines.push(`  ${f.file}: ${f.reason}`);
}
console.log(lines.join('\n'));
