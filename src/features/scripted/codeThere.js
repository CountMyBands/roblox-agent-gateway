// @ts-check
// A run's code from a project or checkout on a paired PC (docs/EVERY-PC.md step 2): its app freezes it there
// (devices/codeHost.js, code.*), and sources.js puts what it froze into a run's export on the hub. This is the hub's end of
// the link: it starts the freeze, passes on what the run's place in line says, and reads the files in pieces.
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { safeRelative } from '../../devices/blenderHost.js';
import { errorText, fill } from '../../core/text.js';
import { each, sourceError } from './layers.js';
import { DEVICES_CODE_APP_TOO_OLD_TEXT, DEVICES_CODE_FAILED_TEXT, DEVICES_CODE_READS_AT_ONCE, DEVICES_CODE_RULES, DEVICES_LINK_CHUNK_BYTES } from '../../constants/devices.js';
import { PLAYTESTS_SCRIPTED_EXPORT_LATE_PAUSE_MS, PLAYTESTS_SCRIPTED_KEPT_FORMAT, PLAYTESTS_SCRIPTED_STAGED_MODELS_SUBDIR } from '../../constants/playtests.js';

const unpack = promisify(gunzip);
const HASH = /^[0-9a-f]{64}$/; // not-a-rule: a sha256 in hex

/** @typedef {import('../../devices/codeHost.js').About} About */

/** Why a paired PC's code could not be taken. @param {string} machine @param {string} why */
export const codeProblem = (machine, why) => fill(DEVICES_CODE_FAILED_TEXT, { machine, why });

/** What the app says it froze, checked before any of it is written. @param {*} v @param {string} machine @returns {About} */
function checked(v, machine) {
  const wrong = (/** @type {string} */ what) => sourceError(codeProblem(machine, what), 'gateway');
  if (v?.format !== PLAYTESTS_SCRIPTED_KEPT_FORMAT) throw sourceError(fill(DEVICES_CODE_APP_TOO_OLD_TEXT, { machine }), 'user');
  if (!Array.isArray(v.files) || !Array.isArray(v.models) || !Array.isArray(v.scripts) || !v.code) throw wrong('its app sent no list of files');
  const seen = new Set();
  for (const [rel, hash, size] of v.files) {
    // Names this PC cannot keep, or that lead out of the run's folder.
    try { safeRelative(rel); } catch { throw sourceError(codeProblem(machine, `${rel} has a name that not every PC can keep`), 'yours'); }
    if (!/^(files|[\w-]+)\//.test(rel) || !(rel.startsWith('files/') || rel.startsWith(`${PLAYTESTS_SCRIPTED_STAGED_MODELS_SUBDIR}/`)) || !HASH.test(hash) || !Number.isSafeInteger(size) || size < 0) throw wrong(`its app sent ${rel}, which is no file of a run`);
    const name = process.platform === 'linux' ? rel : rel.toLowerCase();
    if (seen.has(name)) throw sourceError(codeProblem(machine, `two files differ only in upper and lower case: ${rel}`), 'yours');
    seen.add(name);
  }
  for (const rel of [v.repoDir, v.projectFile, ...v.models.map((/** @type {*} */ m) => m.kept)]) safeRelative(rel);
  return v;
}

/** @param {{rules: import('../../rules/registry.js').Registry, devices: Pick<import('../../machines/deviceLink.js').DeviceLink, 'call'|'offers'>, now?: () => number}} o */
export function createCodeThere({ rules, devices, now = Date.now }) {
  /** An app that is away says so itself when it is called. @param {string} machine */
  const needApp = (machine) => { const has = devices.offers(machine, 'code.start'); if (!has.ok && has.connected) throw sourceError(fill(DEVICES_CODE_APP_TOO_OLD_TEXT, { machine }), 'user'); };
  /** @param {string} machine @param {string} method @param {*} params @returns {Promise<*>} */
  const call = async (machine, method, params) => {
    try { return await devices.call(machine, method, params); } catch (e) { throw sourceError(codeProblem(machine, errorText(e)), 'gateway'); }
  };

  /**
   * Freezes code there. What it answers is complete; read() brings the files, and drop() deletes them there.
   * @param {{machine: string, id: string, ask: Record<string, *>, halt: () => void, say: (text: string) => void, line: import('./sources.js').InLine|null, began: () => void}} o
   */
  async function freeze({ machine, id, ask, halt, say, line, began }) {
    needApp(machine);
    const drop = async () => { await devices.call(machine, 'code.drop', { code: id }, { quiet: true }).catch(() => {}); }; // its app gives it up by itself
    /** @param {{file: number, offset: number, length: number}[]} parts @returns {Promise<Buffer>} */
    const partsOf = async (parts) => unpack(Buffer.from(String((await call(machine, 'code.read', { code: id, parts })).data ?? ''), 'base64'), { maxOutputLength: DEVICES_LINK_CHUNK_BYTES });
    await call(machine, 'code.start', { code: id, ...Object.fromEntries(Object.entries(ask).filter(([, v]) => v !== null && v !== undefined)), rules: Object.fromEntries(DEVICES_CODE_RULES.map((r) => [r, rules.get(r)])) });
    try {
      let version = 0;
      let told = false;
      let doing = '';
      /** Whether the run has its place in line, and when its turn may come. @type {number|null} */
      let readyAt = null;
      let size = 0;
      for (;;) {
        halt();
        const s = await call(machine, 'code.state', { code: id, version, turn: !line || (readyAt !== null && line.up()) });
        halt();
        if (s.began && !told) { told = true; began(); }
        if (s.error) throw sourceError(String(s.error), String(s.fault ?? 'gateway'));
        if (s.doing && s.doing !== doing) { doing = s.doing; say(doing); }
        if (s.done) { size = s.done.size; break; }
        version = s.version;
        if (s.late && line) {
          readyAt = now() + Number(s.late.inMs);
          line.join(String(s.late.why), readyAt);
          // Its turn may come now: the line is asked for it here, and the app looks again once it has.
          if (now() >= readyAt && !line.up()) await line.rest(PLAYTESTS_SCRIPTED_EXPORT_LATE_PAUSE_MS);
        }
      }
      /** @type {Buffer[]} */
      const all = [];
      for (let offset = 0; offset < size; offset += DEVICES_LINK_CHUNK_BYTES) all.push(await partsOf([{ file: 0, offset, length: Math.min(DEVICES_LINK_CHUNK_BYTES, size - offset) }]));
      const about = checked(JSON.parse(Buffer.concat(all).toString('utf8')), machine);
      return {
        about, drop,
        /**
         * Files of it, by their number in about.files (from 1), each whole.
         * @param {{n: number, size: number}[]} wanted @param {(n: number, bytes: Buffer) => Promise<void>} take
         */
        async read(wanted, take) {
          /** Small files share a request; a big one takes several. @type {{n: number, size: number}[][]} */
          const batches = [];
          let room = 0;
          for (const w of wanted) {
            if (w.size > room || !batches.length) { batches.push([]); room = DEVICES_LINK_CHUNK_BYTES; }
            batches[batches.length - 1].push(w);
            room -= w.size;
          }
          let next = 0;
          /** @type {{error: unknown}|null} */
          let failed = null;
          await Promise.all(Array.from({ length: Math.min(DEVICES_CODE_READS_AT_ONCE, batches.length) }, async () => {
            while (!failed && next < batches.length) {
              const batch = batches[next++];
              try {
                halt();
                if (batch.length === 1 && batch[0].size > DEVICES_LINK_CHUNK_BYTES) {
                  const [{ n, size: whole }] = batch;
                  /** @type {Buffer[]} */
                  const pieces = [];
                  for (let offset = 0; offset < whole; offset += DEVICES_LINK_CHUNK_BYTES) { halt(); pieces.push(await partsOf([{ file: n, offset, length: Math.min(DEVICES_LINK_CHUNK_BYTES, whole - offset) }])); }
                  await take(n, Buffer.concat(pieces));
                  continue;
                }
                const bytes = await partsOf(batch.map((w) => ({ file: w.n, offset: 0, length: w.size })));
                let at = 0;
                await each(batch.map((w) => ({ n: w.n, bytes: bytes.subarray(at, at += w.size) })), (w) => take(w.n, w.bytes));
              } catch (error) { failed ??= { error }; }
            }
          }));
          if (failed) throw /** @type {{error: unknown}} */ (failed).error;
        },
      };
    } catch (e) { await drop(); throw e; }
  }

  return {
    freeze,
    /** The game's own file for run_playtest beside a project there, or null. @param {string} machine @param {string} project @returns {Promise<string|null>} */
    async game(machine, project) { needApp(machine); return (await call(machine, 'code.game', { project })).text ?? null; },
    /** Whether a project there names a place file of its own (placeFile.js). @param {string} machine @param {string} project @returns {Promise<boolean>} */
    async namesPlace(machine, project) { needApp(machine); return (await call(machine, 'code.game', { project })).place === true; },
    /** The state of the checkout a project there is in; null when it can't be read. @param {string} machine @param {string} project @returns {Promise<{commit: string|null, uncommitted: number|null}|null>} */
    async git(machine, project) { return devices.offers(machine, 'code.git').ok ? devices.call(machine, 'code.git', { project }).catch(() => null) : null; },
  };
}

/** @typedef {ReturnType<typeof createCodeThere>} CodeThere */
