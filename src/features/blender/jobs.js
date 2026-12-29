// @ts-check
// Blender jobs, the hub's end: each takes its test slots on a machine (testCopies claimBlender), has its files sent there,
// is followed to its end, and leaves its results and log on the hub in <data>/blender/<job>/ (out/, log.txt, job.json;
// data.blender.keepDays). The machine's end is devices/blenderHost.js: a paired machine's over its app link, the hub's own
// in this process, both through the same methods.
//   waiting → sending → running → done | failed | stopped
// A link that drops while the files are sent starts the job over; one that drops while Blender runs is waited for, since
// Blender goes on there and its results are kept.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { errorText } from '../../core/text.js';
import { writeFileAtomic } from '../../core/files.js';
import { sleep as realSleep } from '../../core/sleep.js';
import { safeRelative } from '../../devices/blenderHost.js';
import { pickBlenderMachines } from './pick.js';
import { DEVICES_LINK_CHUNK_BYTES } from '../../constants/devices.js';
import {
  BLENDER_ANSWER_LINE_CHARS, BLENDER_ANSWER_LOG_LINES, BLENDER_FIND_EVERY_MS, BLENDER_METHODS, BLENDER_OUT_FOLDER, BLENDER_RESULTS_FOLDER,
  BLENDER_STATUS_POLL_MS, BLENDER_VERSION_TIMEOUT_MS, BLENDER_WAITING_ENDS_ON_UPDATE_TEXT,
} from '../../constants/blender.js';

const ID_BYTES = 6; // not-a-rule: width of a job id
const DAY_MS = 24 * 60 * 60 * 1000;
const RESTARTED = 'the gateway restarted while it ran: run it again';

/**
 * @typedef {import('../../devices/blenderHost.js').JobFile} JobFile
 * @typedef {'waiting'|'sending'|'running'|'done'|'failed'|'stopped'} JobState
 * @typedef {object} Job
 * @property {string} id
 * @property {JobState} state
 * @property {string|null} asked       the machine the agent named
 * @property {string|null} machine     where it runs or ran
 * @property {string|null} via         the paired device its agent is on; null for the hub's agents
 * @property {string|null} purpose
 * @property {string} version          the Blender asked for ('' for the newest), then the one it ran in
 * @property {string} createdAt
 * @property {string|null} startedAt   Blender started
 * @property {string|null} endedAt
 * @property {number|null} exitCode
 * @property {string|null} error
 * @property {JobFile[]} outputs
 * @property {string} [fault]            whose fault a refused job is (src/core/fault.js)
 * @property {string|null} [waitingFor]  why it waits (not saved)
 *
 * @typedef {{files: import('./files.js').SentFile[], script: string, blend: string|null, args: string[], timeoutSeconds: number}} Work
 * @typedef {{job: Job, work: Work, cancelled: boolean, ended: Promise<void>, finish: () => void}} Live
 */

export const ENDED = Object.freeze(['done', 'failed', 'stopped']);

/** The link is away or slow, not the job: asked again later. @param {*} e */
const passing = (e) => e?.name === 'NotConnected' || /did not answer/.test(errorText(e));

/**
 * @param {{
 *   rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity, router: *, dataDir: string,
 *   copies: Pick<import('../testCopies/copies.js').TestCopies, 'claimBlender'|'openCount'>, now?: () => number, sleep?: (ms: number) => Promise<void>,
 *   devices: Pick<import('../../machines/deviceLink.js').DeviceLink, 'call'|'offers'|'describe'|'updateOf'>, local: import('../../devices/blenderHost.js').BlenderHost,
 *   roomChanged?: () => void, chunkBytes?: number, pollMs?: number,
 * }} o  local: the hub's own Blender host; roomChanged: told when a job gives its slots back; chunkBytes, pollMs: tests
 */
export function createJobs({ rules, activity, router, dataDir, copies, devices, local, roomChanged = () => {}, now = Date.now, sleep = realSleep, chunkBytes = DEVICES_LINK_CHUNK_BYTES, pollMs = BLENDER_STATUS_POLL_MS }) {
  const folder = path.join(dataDir, BLENDER_RESULTS_FOLDER);
  const folderOf = (/** @type {string} */ id) => path.join(folder, id);
  const logFileOf = (/** @type {string} */ id) => path.join(folderOf(id), 'log.txt');
  /** @type {Map<string, Live>} jobs not ended yet */
  const live = new Map();
  /** @type {Map<string, {versions: string[], mcp: string|null, canInstall: boolean, install: import('../../devices/blenderInstall.js').InstallStatus|null, link: string, at: number}>} what each machine said it has, on which link */
  const found = new Map();
  /** @type {{id: string, machine: string}[]} jobs a crashed gateway left on machines: ended there once their app is back */
  let leftBehind = [];
  let closing = false;

  const isHub = (/** @type {string} */ machine) => !router.backends.get(machine)?.remote;
  /** @param {string} machine @param {string} method @param {*} params @param {number} [timeoutMs] @returns {Promise<*>} */
  const ask = async (machine, method, params, timeoutMs) => (isHub(machine) ? local.methods[method](params) : devices.call(machine, method, params, timeoutMs ? { timeoutMs } : {}));
  /** Which link a machine is on: another one means its app restarted or reconnected. @param {string} machine */
  const linkOf = (machine) => (isHub(machine) ? 'local' : devices.describe(machine).connectedAt ?? '');

  // ------------------------------------------------------------ which machines have Blender

  /** Asks a machine which Blenders it has, and remembers it. @param {string} machine */
  async function findOn(machine) {
    const link = linkOf(machine);
    if (!link || (!isHub(machine) && !devices.offers(machine, 'blender.find').ok)) return;
    try {
      const { versions, mcp, canInstall, install } = await ask(machine, 'blender.find', {}, BLENDER_VERSION_TIMEOUT_MS * 2);
      found.set(machine, { versions: (Array.isArray(versions) ? versions : []).map(String), mcp: mcp ? String(mcp) : null, canInstall: canInstall === true, install: install ?? null, link, at: now() });
    } catch { /* asked again at the next look */ }
  }
  /** What a machine said of its Blender; null while it has not said on this link. @param {string} machine */
  const saidOn = (machine) => { const f = found.get(machine); return f && f.link === linkOf(machine) ? f : null; };
  /** What it last said, on this link or the one before: for showing, while it is on the line and asked again. @param {string} machine */
  const lastSaidOn = (machine) => (linkOf(machine) ? found.get(machine) ?? null : null);
  /** The Blenders a machine has, newest first; null while it has not said on this link. @param {string} machine @returns {string[]|null} */
  const versionsOn = (machine) => saidOn(machine)?.versions ?? null;
  /** Asks every machine that is new on the line, or not asked for BLENDER_FIND_EVERY_MS. */
  async function look() {
    await Promise.all(router.enabled().map(async (/** @type {{id: string}} */ b) => {
      if (!versionsOn(b.id) || now() - (found.get(b.id)?.at ?? 0) >= BLENDER_FIND_EVERY_MS) await findOn(b.id);
    }));
    const back = leftBehind.filter((l) => router.backends.has(l.machine) && linkOf(l.machine));
    leftBehind = leftBehind.filter((l) => !back.includes(l));
    for (const l of back) void ask(l.machine, 'blender.drop', { job: l.id }).catch(() => {});
  }

  /** Where a job may run now. @param {{asked: string|null, via: string|null, version: string}} o */
  const pick = ({ asked, via, version }) => pickBlenderMachines({
    rules, asked, via, version,
    machines: router.enabled().map((/** @type {{id: string}} */ b) => {
      const offers = isHub(b.id) ? null : BLENDER_METHODS.map((m) => devices.offers(b.id, m)).find((o) => !o.ok);
      const limit = rules.get('testCopies.maxPerMachine', { machine: b.id });
      return {
        id: b.id, connected: offers ? offers.connected : true, problem: offers?.connected ? offers.problem : null, versions: versionsOn(b.id),
        updating: isHub(b.id) ? null : devices.updateOf(b.id), free: limit === null ? Infinity : Number(limit) - copies.openCount(b.id),
      };
    }),
  });

  // ------------------------------------------------------------ one job

  /** @param {Job} job */
  const save = (job) => { const { waitingFor: _, ...kept } = job; writeFileAtomic(path.join(folderOf(job.id), 'job.json'), JSON.stringify(kept)); };

  /** The job's files, then Blender started. @param {Live} l @param {string} machine */
  async function send({ job, work }, machine) {
    /** @type {JobFile[]} */
    const sent = [];
    for (const f of work.files) {
      const hash = crypto.createHash('sha256');
      const fd = f.file ? fs.openSync(f.file, 'r') : null;
      let size = 0;
      try {
        for (let index = 0; ; index++) {
          const piece = Buffer.alloc(chunkBytes);
          const data = fd === null ? /** @type {Buffer} */ (f.bytes).subarray(size, size + chunkBytes) : piece.subarray(0, fs.readSync(fd, piece, 0, chunkBytes, size));
          // An empty file still sends its one, empty, piece.
          if (!data.length && index > 0) break;
          hash.update(data);
          size += data.length;
          await ask(machine, 'blender.put', { job: job.id, file: f.name, index, data: data.toString('base64') });
          if (closing || live.get(job.id)?.cancelled) return;
        }
      } finally { if (fd !== null) fs.closeSync(fd); }
      sent.push({ name: f.name, size, sha256: hash.digest('hex') });
    }
    const { version } = await ask(machine, 'blender.start', {
      job: job.id, files: sent, script: work.script, blend: work.blend, args: work.args, version: job.version, timeoutSeconds: work.timeoutSeconds,
    }, BLENDER_VERSION_TIMEOUT_MS * 2);
    job.version = version;
  }

  /** One result file, into the job's out folder on the hub. @param {Job} job @param {string} machine @param {JobFile} f */
  async function fetchOutput(job, machine, f) {
    // The name comes from another machine: only a plain one is written here.
    const to = path.join(folderOf(job.id), BLENDER_OUT_FOLDER, ...safeRelative(f.name).split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(to, 'w');
    try {
      for (let offset = 0; offset < f.size;) {
        let data;
        try { ({ data } = await ask(machine, 'blender.read', { job: job.id, file: f.name, offset })); } catch (e) {
          if (!passing(e) || closing) throw e;
          await sleep(pollMs);
          continue;
        }
        const piece = Buffer.from(String(data ?? ''), 'base64');
        if (!piece.length) throw new Error(`${f.name} from '${machine}' ended at ${offset} of ${f.size} bytes`);
        fs.writeSync(fd, piece);
        hash.update(piece);
        offset += piece.length;
      }
    } finally { fs.closeSync(fd); }
    if (hash.digest('hex') !== f.sha256) throw new Error(`${f.name} changed on the way from '${machine}'`);
  }

  /**
   * Follows a started job to its end: its log as it comes, then its results. 'again' when it never started there (the link
   * dropped just then). @param {Live} l @param {string} machine @returns {Promise<'ended'|'again'>}
   */
  async function follow(l, machine) {
    const { job } = l;
    let offset = 0;
    let running = false;
    let told = false;
    for (;;) {
      if (closing) return 'ended';
      /** @type {*} */
      let s;
      try {
        if (l.cancelled && !told) { await ask(machine, 'blender.stop', { job: job.id }); told = true; }
        s = await ask(machine, 'blender.status', { job: job.id, offset });
      } catch (e) {
        if (!passing(e)) throw e;
        // It never started, and nobody waits for it: its files there go when the app starts again.
        if (l.cancelled && !running) { Object.assign(job, { state: 'stopped', error: 'stopped' }); return 'ended'; }
        job.waitingFor = `'${machine}' is away; Blender goes on there`;
        await sleep(pollMs);
        continue;
      }
      job.waitingFor = null;
      if (s.state === 'receiving' || (s.state === 'unknown' && !running)) return 'again';
      if (s.state === 'unknown') throw new Error(`the app on '${machine}' restarted while it ran: run it again`);
      if (!running) {
        running = true;
        job.state = 'running';
        job.startedAt = new Date(now()).toISOString();
        save(job);
        activity.event({ type: 'blender', machine, message: `Blender ${job.version} started: ${job.purpose ?? job.id}` });
      }
      const log = Buffer.from(String(s.log ?? ''), 'base64');
      if (log.length) fs.appendFileSync(logFileOf(job.id), log);
      offset = Number(s.next) || offset;
      if (s.more) continue;
      if (s.state === 'running') { await sleep(pollMs); continue; }
      const outputs = Array.isArray(s.outputs) ? s.outputs : [];
      for (const f of outputs) await fetchOutput(job, machine, f);
      Object.assign(job, { state: s.state, error: s.state === 'done' ? null : s.error ?? null, exitCode: s.exitCode ?? null, outputs });
      return 'ended';
    }
  }

  /** Runs a job from its place in line to its end; never throws (the job says how it went). @param {Live} l */
  async function carry(l) {
    const { job } = l;
    /** @type {{machine: string, slots: number, release: () => void}|null} */
    let room = null;
    const leave = () => { if (!room) return; room.release(); room = null; roomChanged(); };
    try {
      for (let again = false; ; again = true) {
        const got = await copies.claimBlender({
          id: job.id, asked: job.asked, purpose: job.purpose, patient: again,
          machines: () => pick(job), weight: (machine) => Number(rules.get('blender.slots', { machine })),
          giveUp: () => {
            if (l.cancelled || closing) return 'stopped';
            const hold = router.updateHold();
            return hold && !hold.drain ? BLENDER_WAITING_ENDS_ON_UPDATE_TEXT : null;
          },
          onWait: (why) => { job.waitingFor = why; },
        });
        if ('refusal' in got) {
          Object.assign(job, { state: l.cancelled ? 'stopped' : 'failed', error: got.refusal.error, fault: got.refusal.fault });
          return;
        }
        room = got;
        Object.assign(job, { machine: got.machine, state: 'sending', waitingFor: null });
        save(job);
        try { await send(l, got.machine); } catch (e) { if (!passing(e)) throw e; }
        if (l.cancelled && job.state === 'sending') { Object.assign(job, { state: 'stopped', error: 'stopped' }); return; }
        if (await follow(l, got.machine) === 'ended') return;
        leave();
        Object.assign(job, { machine: null, state: 'waiting' });
      }
    } catch (e) {
      Object.assign(job, { state: 'failed', error: errorText(e) });
    } finally {
      const { machine } = job;
      if (machine) await ask(machine, 'blender.drop', { job: job.id }).catch(() => {});
      leave();
      end(l);
    }
  }

  /** @param {Live} l */
  function end(l) {
    const { job } = l;
    // The gateway is stopping: what is left on disk says "running", which its next start reads as cut off (get).
    if (!closing || ENDED.includes(job.state)) {
      job.endedAt = new Date(now()).toISOString();
      job.waitingFor = null;
      try { save(job); } catch (e) { activity.event({ type: 'blender', message: `could not save Blender job ${job.id}: ${errorText(e)}` }); }
      if (job.startedAt) activity.event({ type: 'blender', ...(job.machine ? { machine: job.machine } : {}), message: `Blender ${job.state === 'done' ? 'finished' : job.state === 'stopped' ? 'was stopped' : `failed (${job.error})`}: ${job.purpose ?? job.id}` });
    }
    live.delete(job.id);
    l.finish();
  }

  // ------------------------------------------------------------ what is kept on the hub

  /** A job by its id: a live one, or one kept on disk. @param {string} id @returns {Job|null} */
  function get(id) {
    const l = live.get(id);
    if (l) return l.job;
    if (!/^[\da-f]+$/.test(id)) return null;
    try {
      const job = JSON.parse(fs.readFileSync(path.join(folderOf(id), 'job.json'), 'utf8'));
      return ENDED.includes(job.state) ? job : { ...job, state: 'failed', error: RESTARTED };
    } catch { return null; }
  }

  /** The kept jobs' folders with when each was last written. @returns {{id: string, at: number}[]} */
  const kept = () => {
    try { return fs.readdirSync(folder).map((id) => ({ id, at: fs.statSync(path.join(folder, id)).mtimeMs })); } catch { return []; }
  };
  /** data.blender.keepDays: old jobs' results are deleted. */
  function prune() {
    const days = Number(rules.get('data.blender.keepDays'));
    if (!(days > 0)) return;
    const gone = kept().filter((k) => !live.has(k.id) && now() - k.at > days * DAY_MS);
    for (const k of gone) fs.rmSync(folderOf(k.id), { recursive: true, force: true });
    if (gone.length) activity.decide({ rule: 'data.blender.keepDays', action: 'other', summary: `Deleted the results of ${gone.length} Blender job${gone.length === 1 ? '' : 's'} older than ${days} days`, detail: { deleted: gone.length } });
  }

  return {
    look, findOn, versionsOn, saidOn, lastSaidOn, ask, isHub, passing, pick, get, prune, folderOf, logFileOf,
    /** Starts a job; it goes on by itself. @param {{work: Work, asked: string|null, via: string|null, purpose: string|null, version: string}} o @returns {Live} */
    start({ work, asked, via, purpose, version }) {
      const id = crypto.randomBytes(ID_BYTES).toString('hex');
      /** @type {Job} */
      const job = { id, state: 'waiting', asked, machine: null, via, purpose, version, createdAt: new Date(now()).toISOString(), startedAt: null, endedAt: null, exitCode: null, error: null, outputs: [] };
      fs.mkdirSync(path.join(folderOf(id), BLENDER_OUT_FOLDER), { recursive: true });
      let finish = () => {};
      const ended = /** @type {Promise<void>} */ (new Promise((resolve) => { finish = () => resolve(); }));
      /** @type {Live} */
      const l = { job, work, cancelled: false, ended, finish };
      live.set(id, l);
      void carry(l);
      return l;
    },
    /** The live jobs, oldest first. @returns {Live[]} */
    list: () => [...live.values()],
    liveOf: (/** @type {string} */ id) => live.get(id) ?? null,
    /** The last lines of a job's log, each cut to BLENDER_ANSWER_LINE_CHARS. @param {string} id @returns {string[]} */
    logTail(id) {
      const file = logFileOf(id);
      if (!fs.existsSync(file)) return [];
      const { size } = fs.statSync(file);
      // Every character may take four bytes.
      const bytes = Math.min(size, BLENDER_ANSWER_LOG_LINES * BLENDER_ANSWER_LINE_CHARS * 2 * 2);
      const buf = Buffer.alloc(bytes);
      const fd = fs.openSync(file, 'r');
      try { fs.readSync(fd, buf, 0, bytes, size - bytes); } finally { fs.closeSync(fd); }
      return buf.toString('utf8').split(/[\r\n]+/).filter((line) => line.trim()).slice(-BLENDER_ANSWER_LOG_LINES)
        .map((line) => (line.length > BLENDER_ANSWER_LINE_CHARS ? `${line.slice(0, BLENDER_ANSWER_LINE_CHARS)}…` : line));
    },
    /** At the gateway's start: jobs its last run left going are ended on their machines, and old results deleted. */
    begin() {
      leftBehind = kept().flatMap((k) => {
        try {
          const job = JSON.parse(fs.readFileSync(path.join(folderOf(k.id), 'job.json'), 'utf8'));
          return ENDED.includes(job.state) || !job.machine ? [] : [{ id: k.id, machine: job.machine }];
        } catch { return []; }
      });
      prune();
    },
    /** The gateway stops: every job ends, here and on its machine (the link is still up). */
    async stop() {
      closing = true;
      await Promise.all([...live.values()].map(({ job }) => (job.machine ? ask(job.machine, 'blender.drop', { job: job.id }).catch(() => {}) : undefined)));
      await local.close();
    },
  };
}

/** @typedef {ReturnType<typeof createJobs>} Jobs */
