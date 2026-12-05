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
// And it fails when a documented constant is read by nothing outside
// src/constants/: an unread constant is a rule that silently does nothing. Read
// means its name appears in code (comments do not count) in src/ (outside
// src/constants/), bin/, dashboard/, electron/ or scripts/, either imported or named as a
// reason ('area.NAME' in a Decision); the v2 import's mapping to 'area.NAME'
// does not count, since it only reports values. A constant another constant is
// built from is read when that one is; a NAME_TEXT companion is read when its
// NAME is named as a reason (constant() hands agents the text). A constant
// that documents a fact no code acts on (a platform fact kept for people) says
// so with a `Doc-only: <reason>` line in its /** */ comment.
//
//   node scripts/check-hidden-rules.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const v3 = path.dirname(root);
const HOMES = [path.join(root, 'rules'), path.join(root, 'constants')];
/** Where code that reads constants lives (src/ minus src/constants/ is added in unreadConstants). */
const READERS = ['app', 'bin', 'dashboard', 'electron', 'scripts'].map((d) => path.join(v3, d));
/** The desktop app (app/): its numbers are checked like src/'s. */
const APP = path.join(v3, 'app');
const SELF = fileURLToPath(import.meta.url);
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

/**
 * Code without its comments; strings and template literals are kept as they
 * are (a '//' or '/*' inside one is not a comment). Regular expression
 * literals are not recognised; none in this repo hold comment markers.
 * @param {string} text
 */
export function stripComments(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '/' && next === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && next === '*') { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 2; out += ' '; continue; }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/**
 * Every exported constant in a constants file: its doc comment and the names
 * its value is built from.
 * @param {string} text @returns {{name: string, doc: string, uses: string[]}[]}
 */
export function exportedConstants(text) {
  const lines = text.split(/\r?\n/);
  /** @type {{name: string, doc: string, uses: string[], line: number}[]} */
  const found = [];
  lines.forEach((raw, i) => {
    const m = /^export\s+const\s+([A-Za-z_$][\w$]*)/.exec(raw);
    if (!m) return;
    let j = i - 1;
    while (j >= 0 && !lines[j].trim()) j--;
    let doc = '';
    if (j >= 0 && lines[j].trim().endsWith('*/')) {
      let k = j;
      while (k >= 0 && !lines[k].trim().startsWith('/*')) k--;
      if (k >= 0) doc = lines.slice(k, j + 1).join('\n');
    }
    found.push({ name: m[1], doc, uses: [], line: i });
  });
  // A value runs from its export to the next export (or the end of the file).
  found.forEach((c, n) => {
    const end = n + 1 < found.length ? found[n + 1].line : lines.length;
    const value = stripComments(lines.slice(c.line, end).join('\n')).replace(/^export\s+const\s+[\w$]+/, '');
    c.uses = [...new Set(value.match(/\b[A-Z][A-Z0-9_]*\b/g) ?? [])];
  });
  return found.map(({ name, doc, uses }) => ({ name, doc, uses }));
}

/** A `Doc-only: <reason>` line in a doc comment. @param {string} doc */
export const docOnly = (doc) => /^\s*\*\s*Doc-only:\s*\S/m.test(doc);

/**
 * The names code reads: every UPPER_SNAKE word outside comments, plus the
 * NAMEs it names as a reason ('area.NAME').
 * @param {string} text @param {{importMap?: boolean}} [o]
 *   importMap: the v2 import, whose 'area.NAME' mapping strings only report values and do not count
 */
export function namesRead(text, { importMap = false } = {}) {
  let code = stripComments(text);
  if (importMap) code = code.replace(/(['"`])[a-z][a-zA-Z0-9]*\.[A-Z][A-Z0-9_]*\1/g, "''");
  const words = new Set(code.match(/\b[A-Z][A-Z0-9_]*\b/g) ?? []);
  const reasons = new Set([...code.matchAll(/\b[a-z][a-zA-Z0-9]*\.([A-Z][A-Z0-9_]*)\b/g)].map((m) => m[1]));
  return { words, reasons };
}

/**
 * Documented constants that nothing outside src/constants/ reads and that are
 * not marked Doc-only. @returns {string[]} 'file  NAME' lines
 */
export function unreadConstants() {
  const constantsDir = path.join(root, 'constants');
  const readers = [
    ...files(root, (p) => p === constantsDir),
    ...READERS.filter((d) => fs.existsSync(d)).flatMap((d) => files(d, (p) => path.basename(p) === 'node_modules')),
  ].filter((f) => f !== SELF);
  const words = new Set();
  const reasons = new Set();
  for (const file of readers) {
    const read = namesRead(fs.readFileSync(file, 'utf8'), { importMap: file.startsWith(path.join(root, 'import') + path.sep) });
    for (const w of read.words) words.add(w);
    for (const r of read.reasons) reasons.add(r);
  }
  const all = files(constantsDir).filter((f) => path.basename(f) !== 'index.js')
    .flatMap((file) => exportedConstants(fs.readFileSync(file, 'utf8')).map((c) => ({ ...c, file })));
  const byName = new Map(all.map((c) => [c.name, c]));
  /** @type {Set<string>} */
  const read = new Set();
  const queue = all.filter((c) => words.has(c.name) || reasons.has(c.name)
    || (c.name.endsWith('_TEXT') && reasons.has(c.name.slice(0, -'_TEXT'.length)))).map((c) => c.name);
  while (queue.length) {
    const name = /** @type {string} */ (queue.pop());
    if (read.has(name)) continue;
    read.add(name);
    for (const u of byName.get(name)?.uses ?? []) if (byName.has(u) && !read.has(u)) queue.push(u);
  }
  return all.filter((c) => c.doc && !read.has(c.name) && !docOnly(c.doc))
    .map((c) => `${path.relative(root, c.file)}  ${c.name}`);
}

/** Every problem in src/, as printable lines. @returns {{numbers: string[], undocumented: string[], unread: string[]}} */
export function check() {
  const numbers = [];
  for (const file of [...files(root, (p) => HOMES.includes(p)), ...(fs.existsSync(APP) ? files(APP) : [])]) {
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
  return { numbers, undocumented, unread: unreadConstants() };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { numbers, undocumented, unread } = check();
  if (numbers.length) {
    console.error(`Hidden rules: ${numbers.length} behaviour number(s) outside src/rules/ and src/constants/.\nA value a person may change belongs in src/rules/catalog (read it with rules.get); one nobody changes is a documented constant in src/constants/<area>.js. Or mark the line "// not-a-rule: <reason>".\n`);
    console.error(numbers.join('\n'));
  }
  if (undocumented.length) {
    console.error(`${numbers.length ? '\n' : ''}Undocumented constants: ${undocumented.length} export(s) in src/constants/ without a /** */ comment saying what it is and why.\n`);
    console.error(undocumented.join('\n'));
  }
  if (unread.length) {
    console.error(`${numbers.length || undocumented.length ? '\n' : ''}Unread constants: ${unread.length} documented constant(s) that nothing outside src/constants/ reads, so the rule they describe does nothing.\nWire each where its comment says it applies, remove it if it is obsolete, or, for a fact no code acts on, add a "Doc-only: <reason>" line to its /** */ comment.\n`);
    console.error(unread.join('\n'));
  }
  if (numbers.length || undocumented.length || unread.length) process.exit(1);
  console.log('No hidden rules outside src/rules/ and src/constants/, every constant is documented, and every constant is read.');
}
