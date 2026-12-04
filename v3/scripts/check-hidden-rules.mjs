// Fails when code outside src/rules/ holds a behaviour number of its own.
// Behaviour belongs in the rule catalog, where the user can see and change it.
// A literal that is not behaviour (an array index, a protocol constant, a
// format width) may stay if its line carries `// not-a-rule: <reason>`.
//
//   node scripts/check-hidden-rules.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const ALLOWED = new Set(['0', '1', '-1', '2', '100', '1000', '60', '24']); // counting, percent, unit conversions
const NUMBER = /(?<![\w.$])-?(?:\d[\d_]*\.?\d*(?:e\d+)?|0x[0-9a-f]+)(?![\w$])/gi;

/** @param {string} dir @returns {string[]} */
function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return p === path.join(root, 'rules') ? [] : files(p);
    return /\.(m?js)$/.test(e.name) ? [p] : [];
  });
}

const problems = [];
for (const file of files(root)) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((raw, i) => {
    if (raw.includes('not-a-rule:')) return;
    const code = raw.replace(/\/\/.*$/, '').replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""'); // drop comments and strings
    for (const m of code.matchAll(NUMBER)) {
      if (!ALLOWED.has(m[0].replace(/_/g, ''))) problems.push(`${path.relative(root, file)}:${i + 1}  ${m[0]}  ${raw.trim()}`);
    }
  });
}

if (problems.length) {
  console.error(`Hidden rules: ${problems.length} behaviour number(s) outside the rule catalog.\nMove each into src/rules/catalog (and read it with rules.get), or mark the line "// not-a-rule: <reason>".\n`);
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('No hidden rules outside src/rules/.');
