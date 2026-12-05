// The v2 → v3 import. Without --apply it is a dry run: it reads a v2 data
// folder and shows what v3 would carry over, writing nothing. With --apply it
// writes it into v3's data folder (src/import/apply.js): rules, machines,
// secrets, upload accounts, sign-in states, Rojo projects, upload requests
// and ledger, after backing the folder up, with a report beside them. A second
// --apply changes nothing and says so. v2's folder is only read; secret values
// are never shown.
//
//   node scripts/import-v2.mjs --from "%APPDATA%/roblox-agent-gateway" [--json]
//   node scripts/import-v2.mjs --apply --to <v3 data folder> [--from <v2 folder>] [--secrets memory] [--json]
//
// --from defaults to v2's folder on this PC (src/import/firstRun.js defaultV2Folder).
// --secrets memory keeps secrets in this process only (to try an import on a
// copy). By default they go to the OS keychain, which only the desktop app
// can reach: from plain node they are listed as waiting, and the app's
// first-run step carries them on its next start.
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { importV2 } from '../src/import/v2.js';
import { applyImport } from '../src/import/apply.js';
import { defaultV2Folder } from '../src/import/firstRun.js';
import { createSecretStore } from '../src/secrets/index.js';
import { SECRETS_STORE } from '../src/constants/accounts.js';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const apply = args.includes('--apply');
const dir = opt('--from') ?? (apply ? defaultV2Folder() : null);
const to = opt('--to');
if (!dir || (apply && !to)) {
  console.error([
    'Usage: node scripts/import-v2.mjs --from <v2 data folder> [--json]                        (dry run)',
    '       node scripts/import-v2.mjs --apply --to <v3 data folder> [--from <v2 data folder>] [--secrets memory] [--json]',
    '(The v2 hub keeps its data in %APPDATA%/roblox-agent-gateway.)',
  ].join('\n'));
  process.exit(2);
}

let result;
try {
  result = importV2(path.resolve(dir), createRegistry());
} catch (e) {
  console.error(`Import failed: ${e.message}`);
  process.exit(1);
}

if (apply) {
  const dataDir = path.resolve(to);
  const kind = opt('--secrets') === 'memory' ? 'memory' : SECRETS_STORE;
  let outcome;
  try {
    outcome = await applyImport(result, { dataDir, secrets: createSecretStore({ kind, dataDir }) });
  } catch (e) {
    console.error(`Import failed: ${e.message}`);
    process.exit(1);
  }
  if (args.includes('--json')) {
    console.log(JSON.stringify(outcome, null, 2));
    process.exit(0);
  }
  const c = outcome.counts;
  const lines = [outcome.summary];
  if (outcome.changed) {
    lines.push(
      `  settings carried ${c.settings}, already in v3 ${c.settingsAlready}, kept v3's ${c.settingsKept}`,
      `  machines ${c.machines}, accounts ${c.accounts}, secrets ${c.secrets} carried${c.secretsWaiting ? `, ${c.secretsWaiting} waiting` : ''}`,
      `  Rojo projects ${c.rojoProjects}, upload requests ${c.requests}, ledger entries ${c.ledger}; not carried ${c.unmapped}`,
      `  backup: ${outcome.backup ?? 'none (the folder was empty)'}`,
      `  report: ${outcome.reportFile}`,
    );
  }
  for (const s of outcome.secrets.filter((x) => x.status === 'waiting')) lines.push(`  waiting: ${s.name}: ${s.why}`);
  if (outcome.reenter.length) lines.push(`  If they never arrive (the desktop app's first start opens them), re-enter in v3: ${outcome.reenter.join('; ')}`);
  console.log(lines.join('\n'));
  process.exit(0);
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
for (const r of result.report.filter((x) => !x.changed && 'v2' in x)) lines.push(`  ${r.from} = ${show(r.v2)}: ${r.note}`);

lines.push('', `Secrets (${result.secrets.length}), values never shown, each → OS keychain`);
for (const s of result.secrets) lines.push(`  ${s.what}  (${s.source})  → ${s.name}${s.ref.kind === 'deviceTokenHashes' ? '<hash>' : ''}`);

const { accounts, devices, signIn } = result.records;
lines.push('', 'Records carried as data, not rules');
lines.push(`  Accounts: ${accounts.map((a) => `${a.label}${a.active ? ' (active)' : ''}, ${a.keys.length} key(s)`).join('; ') || 'none'}`);
lines.push(`  Paired devices: ${devices.map((d) => `${d.name}${d.enabled ? '' : ' (off)'}`).join(', ') || 'none'}`);
lines.push(`  Sign-in states: ${signIn.map((s) => `${s.machine} ${s.state}`).join(', ') || 'none saved'}`);
for (const f of result.files) lines.push(`  ${f.what}: ${f.count} (${f.file} → ${f.to})${f.note ? `; ${f.note}` : ''}`);

lines.push('', `Skipped on purpose (${result.skipped.length})`);
for (const k of result.skipped) lines.push(`  ${k.key}: ${k.reason}`);

lines.push('', `Unmapped (${result.unmapped.length})`);
for (const u of result.unmapped) lines.push(`  ${u.key}${u.value === undefined ? '' : ` = ${show(u.value)}`}: ${u.reason}`);

if (result.notRead.length) {
  lines.push('', `Other files left alone (${result.notRead.length})`);
  for (const f of result.notRead) lines.push(`  ${f.file}: ${f.reason}`);
}
console.log(lines.join('\n'));
