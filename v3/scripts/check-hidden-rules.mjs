// Fails when code holds a behaviour number outside the two places behaviour
// lives: the rule catalog (src/rules/, settings a person can change) and the
// constants (src/constants/, values fixed in code). A literal that is not
// behaviour (an array index, a protocol constant, a format width) may stay if
// its line carries `// not-a-rule: <reason>`.
//
// It also fails when an exported constant in src/constants/ has no /** */
// comment right above it: a constant nobody can change must at least say what
// it is and why it has this value.
//
//   node scripts/check-hidden-rules.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const HOMES = [path.join(root, 'rules'), path.join(root, 'constants')];
const ALLOWED = new Set(['0', '1', '-1', '2', '100', '1000', '60', '24']); // counting, percent, unit conversions
const NUMBER = /(?<![\w.$])-?(?:\d[\d_]*\.?\d*(?:e\d+)?|0x[0-9a-f]+)(?![\w$])/gi;

/** @param {string} dir @param {(dir: string) => boolean} [skip] @returns {string[]} */
function files(dir, skip = () => false) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return skip(p) ? [] : files(p, skip);
    return /\.(m?js)$/.test(e.name) ? [p] : [];
  });
}

/**
 * Exported constants in a file that lack a /** *\/ comment directly above.
 * @param {string} text @returns {{line: number, name: string}[]}
 */
export function undocumentedExports(text) {
  const lines = text.split(/\r?\n/); // CRLF-safe: git checkouts on Windows may use CRLF
  /** @type {{line: number, name: string}[]} */
  const bad = [];
  lines.forEach((raw, i) => {
    const m = /^export\s+const\s+([A-Za-z_$][\w$]*)/.exec(raw);
    if (!m) return;
    let j = i - 1;
    while (j >= 0 && !lines[j].trim()) j--;
    if (j < 0 || !lines[j].trim().endsWith('*/')) { bad.push({ line: i + 1, name: m[1] }); return; }
    while (j >= 0 && !lines[j].trim().startsWith('/*')) j--;
    if (j < 0 || !lines[j].trim().startsWith('/**')) bad.push({ line: i + 1, name: m[1] });
  });
  return bad;
}

/** Every problem in src/, as printable lines. @returns {{numbers: string[], undocumented: string[]}} */
export function check() {
  const numbers = [];
  for (const file of files(root, (p) => HOMES.includes(p))) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/); // CRLF-safe, else `//` comments are not stripped
    lines.forEach((raw, i) => {
      if (raw.includes('not-a-rule:')) return;
      const code = raw.replace(/\/\/.*$/, '').replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""'); // drop comments and strings
      for (const m of code.matchAll(NUMBER)) {
        if (!ALLOWED.has(m[0].replace(/_/g, ''))) numbers.push(`${path.relative(root, file)}:${i + 1}  ${m[0]}  ${raw.trim()}`);
      }
    });
  }
  const undocumented = files(path.join(root, 'constants')).flatMap((file) =>
    undocumentedExports(fs.readFileSync(file, 'utf8')).map((u) => `${path.relative(root, file)}:${u.line}  ${u.name}`));
  return { numbers, undocumented };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { numbers, undocumented } = check();
  if (numbers.length) {
    console.error(`Hidden rules: ${numbers.length} behaviour number(s) outside src/rules/ and src/constants/.\nA value a person may change belongs in src/rules/catalog (read it with rules.get); one nobody changes is a documented constant in src/constants/<area>.js. Or mark the line "// not-a-rule: <reason>".\n`);
    console.error(numbers.join('\n'));
  }
  if (undocumented.length) {
    console.error(`${numbers.length ? '\n' : ''}Undocumented constants: ${undocumented.length} export(s) in src/constants/ without a /** */ comment saying what it is and why.\n`);
    console.error(undocumented.join('\n'));
  }
  if (numbers.length || undocumented.length) process.exit(1);
  console.log('No hidden rules outside src/rules/ and src/constants/, and every constant is documented.');
}
