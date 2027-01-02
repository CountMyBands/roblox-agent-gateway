// @ts-check
// Blender jobs, the hub's end: each takes its test slots on a machine (testCopies claimBlender), has its files sent there,
// is followed to its end, and leaves its results and log on the hub in <data>/blender/<job>/ (out/, log.txt, job.json;
// data.blender.keepDays). The machine's end is devices/blenderHost.js: a paired machine's over its app link, the hub's own
// in this process, both through the same methods.
//   waiting → sending → running → done | failed | stopped
// A link that drops while the files are sent starts the job over; one that drops while Blender runs is waited for, since
// Blender goes on there and its results are kept.
// A job of open_blender (kept) has no script: Blender stays open and runs the steps use_blender gives it (step), each
// step's files brought back as it ends, until its agent closes it, leaves it unused (testCopies.idleCloseMinutes, as a test
// copy), or someone stops it, or an update waits for nothing else (letGo). The gateway saves its scene to the hub before it
// closes one. One on_screen works in the Blender a person has open there: it takes no slots, and its end only lets go of it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { errorText, fill } from '../../core/text.js';
import { writeFileAtomic } from '../../core/files.js';
import { sleep as realSleep } from '../../core/sleep.js';
import { refusalFault } from '../../core/fault.js';
import { safeRelative } from '../../devices/blenderHost.js';
import { SAVE_SCENE } from '../../devices/blenderSession.js';
import { isInside } from '../transfer/insert.js';
import { inTheWay, pickBlenderMachines } from './pick.js';
import { APP_UPDATE_WAIT_MAX_MS } from '../../constants/app.js';
import { DEVICES_LINK_CHUNK_BYTES } from '../../constants/devices.js';
import {
  BLENDER_AWAY_TEXT, BLENDER_ANSWER_LINE_CHARS, BLENDER_ANSWER_LOG_LINES, BLENDER_CLOSED_SCENE, BLENDER_FIND_EVERY_MS, BLENDER_IDLE_TEXT, BLENDER_LIVE_METHODS, BLENDER_METHODS, BLENDER_OPEN_METHOD, BLENDER_OUT_FOLDER, BLENDER_RESULTS_FOLDER,
  BLENDER_SAVE_AGAIN_MS, BLENDER_SCENE_LOST_TEXT, BLENDER_SCENE_REOPEN_TEXT, BLENDER_SCENE_SAVED_TEXT, BLENDER_STATUS_POLL_MS, BLENDER_UPDATE_TEXT, BLENDER_VERSION_TIMEOUT_MS, BLENDER_WAITING_ENDS_ON_UPDATE_TEXT,
} from '../../constants/blender.js';

const ID_BYTES = 6; // not-a-rule: width of a job id
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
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
 * @property {string} [fault]            whose fault it is that it was refused or failed (src/core/fault.js), when known
 * @property {boolean} [kept]            open_blender's: Blender stays open for steps
 * @property {boolean} [onScreen]        ... in the one a person has open there
 * @property {string[]} [renderedOn]     what Cycles rendered on: its graphics card, or the processor and why
 * @property {string[]} [advice]         how its agent could send it better (advice.js)
 * @property {boolean} [runsOn]          it ended here while its machine was away: its Blender is still to be ended there
 * @property {string} [note]             why a kept one was closed for its agent
 * @property {string|null} [waitingFor]  why it waits (not saved)
 *
 * @typedef {{files: import('./files.js').SentFile[], script: string, blend: string|null, args: string[], timeoutSeconds: number}} Work
 * @typedef {{ok: boolean, result: *, printed: string, error: string|null, renderedOn: string[]}} StepAnswer
 * @typedef {{n: number, answer: StepAnswer|null, files: JobFile[], broke: boolean, told: boolean, going: Promise<void>, sends: import('./files.js').SentFile[]}} Step  sends: the hub's files it takes along; told: its agent has its answer; files: those it made or changed; broke: it never ran to its end (the link, the machine), so its error is not its agent's
 * @typedef {{job: Job, work: Work, cancelled: boolean, closing: string|null, usedAt: number, step: Step|null, steps: number, leaving: {why: string, update: boolean, save: Step}|null, unsaved: {why: string, at: number}|null, awaySince: number|null, fetched: Map<string, string>, ended: Promise<void>, finish: () => void}} Live
 *   closing: a kept one is to be closed, and why ('' for its agent's own wish); usedAt: its last call; step: its agent's newest,
 *   steps: how many it got; leaving: its scene is being saved, then it closes; unsaved: why that failed last, for an update; awaySince: since when its machine is not connected;
 *   fetched: the results on the hub already, by their sha256
 *
 * @typedef {{id: string, version: string|null, blend: string|null, background: boolean, startedAt: string|null}} OpenThere  a Blender open on a machine that no job started
 */

/** What a machine says Cycles rendered on; an app from before it says nothing. @param {*} v @returns {string[]} */
const onOf = (v) => (Array.isArray(v) ? v.map(String) : []);

export const ENDED = Object.freeze(['done', 'failed', 'stopped']);

/** The link is away or slow, not the job: asked again later. @param {*} e */
const passing = (e) => e?.name === 'NotConnected' || /did not answer/.test(errorText(e));

/**
 * @param {{
 *   rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity, router: *, dataDir: string,
 *   copies: Pick<import('../testCopies/copies.js').TestCopies, 'claimBlender'|'openCount'>, now?: () => number, sleep?: (ms: number) => Promise<void>,
 *   devices: Pick<import('../../machines/deviceLink.js').DeviceLink, 'call'|'offers'|'describe'|'updateOf'>, local: import('../../devices/blenderHost.js').BlenderHost,
 *   loadOf?: import('../deviceLoad/index.js').DeviceLoad['loadOf'], roomChanged?: () => void, chunkBytes?: number, pollMs?: number,
 * }} o  local: the hub's own Blender host; roomChanged: told when a job gives its slots back; loadOf: how busy a machine is; chunkBytes, pollMs: tests
 */
export function createJobs({ rules, activity, router, dataDir, copies, devices, local, loadOf = () => null, roomChanged = () => {}, now = Date.now, sleep = realSleep, chunkBytes = DEVICES_LINK_CHUNK_BYTES, pollMs = BLENDER_STATUS_POLL_MS }) {
  const folder = path.join(dataDir, BLENDER_RESULTS_FOLDER);
  const folderOf = (/** @type {string} */ id) => path.join(folder, id);
  const logFileOf = (/** @type {string} */ id) => path.join(folderOf(id), 'log.txt');
  /** @type {Map<string, Live>} jobs not ended yet */
  const live = new Map();
  /** @type {Map<string, {versions: string[], mcp: string|null, canInstall: boolean, install: import('../../devices/blenderInstall.js').InstallStatus|null, link: string, at: number}>} what each machine said it has, on which link */
  const found = new Map();
  /** @type {Map<string, {open: OpenThere[], link: string}>} the Blenders open on each machine that no job started */
  const others = new Map();
  /** @type {{id: string, machine: string}[]} jobs left on machines, by a gateway that crashed or stopped while the machine was away: ended there once their app is back */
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
  /** Which Blenders are open on a machine that no job started. @param {string} machine */
  async function lookOpen(machine) {
    const link = linkOf(machine);
    if (!link || !versionsOn(machine)?.length || (!isHub(machine) && !devices.offers(machine, BLENDER_OPEN_METHOD).ok)) { others.delete(machine); return; }
    try {
      const { open } = await ask(machine, BLENDER_OPEN_METHOD, {});
      others.set(machine, { link, open: (Array.isArray(open) ? open : []).map((o) => ({ id: String(o?.id ?? ''), version: o?.version ? String(o.version) : null, blend: o?.blend ? String(o.blend) : null, background: o?.background === true, startedAt: Number.isFinite(Date.parse(o?.startedAt)) ? String(o.startedAt) : null })) });
    } catch { /* what it said last stays until the next look */ }
  }
  /** A job that ended here while its Blender ran on is ended there too: the next start need not see to it. @param {string} id */
  function endedThere(id) {
    const job = get(id);
    if (!job?.runsOn) return;
    delete job.runsOn;
    try { save(job); } catch { /* it is only asked for once more */ }
  }
  /** Asks every machine that is new on the line, or not asked for BLENDER_FIND_EVERY_MS; and which Blenders are open on each. */
  async function look() {
    await Promise.all(router.enabled().map(async (/** @type {{id: string}} */ b) => {
      if (!versionsOn(b.id) || now() - (found.get(b.id)?.at ?? 0) >= BLENDER_FIND_EVERY_MS) await findOn(b.id);
      await lookOpen(b.id);
    }));
    const back = leftBehind.filter((l) => router.backends.has(l.machine) && linkOf(l.machine));
    leftBehind = leftBehind.filter((l) => !back.includes(l));
    for (const l of back) void ask(l.machine, 'blender.drop', { job: l.id }).then(() => endedThere(l.id), (e) => { if (passing(e)) leftBehind.push(l); });
  }

  /** Where a job may run now. @param {{asked: string|null, via: string|null, version: string, kept?: boolean}} o */
  const pick = ({ asked, via, version, kept = false }) => pickBlenderMachines({ rules, asked, via, version, tool: kept ? 'open_blender' : 'run_blender', machines: machinesFor(kept) });
  /** The enabled machines as pick.js looks at them. @param {boolean} kept @returns {import('./pick.js').BlenderMachine[]} */
  function machinesFor(kept) {
    return router.enabled().map((/** @type {{id: string}} */ b) => {
      const offers = isHub(b.id) ? null : [...BLENDER_METHODS, ...(kept ? BLENDER_LIVE_METHODS : [])].map((m) => devices.offers(b.id, m)).find((o) => !o.ok);
      const limit = rules.get('testCopies.maxPerMachine', { machine: b.id });
      return {
        id: b.id, connected: offers ? offers.connected : true, problem: offers?.connected ? offers.problem : null, versions: versionsOn(b.id),
        updating: isHub(b.id) ? null : devices.updateOf(b.id), free: limit === null ? Infinity : Number(limit) - copies.openCount(b.id),
        overloaded: loadOf(b.id)?.overloaded?.what ?? null, inUse: loadOf(b.id)?.inUse ?? null,
      };
    });
  }
  /** Whether the machine an agent named is busy now, and which others would take its job at once with less in the way. @param {Parameters<typeof pick>[0]} o @returns {{asked: {id: string, why: string}|null, others: string[]}} */
  function busy({ asked, via, version, kept = false }) {
    const machines = machinesFor(kept);
    const room = (/** @type {import('./pick.js').BlenderMachine} */ m) => m.free >= Number(rules.get('blender.slots', { machine: m.id }));
    const named = machines.find((m) => m.id === asked);
    const why = !named ? null : named.overloaded ? `is overloaded (${named.overloaded})` : !room(named) ? 'has no room now' : named.inUse ? `is in use (${named.inUse})` : null;
    if (!asked || !named || !why) return { asked: null, others: [] };
    const can = pick({ asked: null, via, version, kept }).candidates;
    return { asked: { id: asked, why }, others: can.filter((id) => machines.some((m) => m.id === id && m.id !== asked && room(m) && (inTheWay(m) < inTheWay(named) || (!room(named) && !m.overloaded)))) };
  }

  // ------------------------------------------------------------ one job

  /** @param {Job} job */
  const save = (job) => { const { waitingFor: _, ...kept } = job; writeFileAtomic(path.join(folderOf(job.id), 'job.json'), JSON.stringify(kept)); };

  /** Files into the job's folder on its machine; null when it was given up meanwhile. @param {Live} l @param {string} machine @param {import('./files.js').SentFile[]} files @returns {Promise<JobFile[]|null>} */
  async function sendFiles({ job }, machine, files) {
    /** @type {JobFile[]} */
    const sent = [];
    for (const f of files) {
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
          if (closing || !live.has(job.id) || live.get(job.id)?.cancelled) return null;
        }
      } finally { if (fd !== null) fs.closeSync(fd); }
      sent.push({ name: f.name, size, sha256: hash.digest('hex') });
    }
    return sent;
  }

  /** The job's files, then Blender started. @param {Live} l @param {string} machine */
  async function send(l, machine) {
    const { job, work } = l;
    const sent = await sendFiles(l, machine, work.files);
    if (!sent) return;
    const cpuPercent = Number(rules.get('blender.cpuPercent', { machine }));
    const { version } = job.kept ? await ask(machine, 'blender.open', { job: job.id, files: sent, blend: work.blend, version: job.version, onScreen: job.onScreen === true, cpuPercent }, BLENDER_VERSION_TIMEOUT_MS * 2) : await ask(machine, 'blender.start', {
      job: job.id, files: sent, script: work.script, blend: work.blend, args: work.args, version: job.version, timeoutSeconds: work.timeoutSeconds, cpuPercent,
    }, BLENDER_VERSION_TIMEOUT_MS * 2);
    job.version = version;
  }

  /** One result file, into the job's out folder on the hub, unless it is there already. @param {Live} l @param {string} machine @param {JobFile} f */
  async function fetchOutput({ job, fetched }, machine, f) {
    if (fetched.get(f.name) === f.sha256) return;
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
    fetched.set(f.name, f.sha256);
  }

  /**
   * One step in a kept-open Blender, to its answer. A link that drops is waited for: the step goes on there, and a step
   * asked twice runs once. Never throws: a step that could not run says why. @param {Live} l @param {Step} step
   * @param {{code: string, picture: string|null, files: import('./files.js').SentFile[]}} o
   */
  async function carryStep(l, step, { code, picture, files }) {
    const { job } = l;
    const machine = /** @type {string} */ (job.machine);
    /** @template T @param {() => Promise<T>} work @returns {Promise<T>} */
    const insist = async (work) => {
      for (;;) {
        try { return await work(); } catch (e) {
          if (!passing(e) || closing || !live.has(job.id)) throw e;
          await sleep(pollMs);
        }
      }
    };
    try {
      await insist(async () => {
        const sent = await sendFiles(l, machine, files);
        if (sent) await ask(machine, 'blender.step', { job: job.id, step: step.n, code, picture, files: sent });
      });
      for (;;) {
        const s = await insist(() => ask(machine, 'blender.stepAnswer', { job: job.id, step: step.n }));
        if (s.state === 'ended' || s.state === 'unknown') throw new Error('this Blender ended before the step did');
        if (s.state !== 'done') { job.waitingFor = s.state === 'starting' ? 'Blender is still starting' : null; continue; }
        job.waitingFor = null;
        const changed = (Array.isArray(s.outputs) ? s.outputs : []).filter((/** @type {JobFile} */ f) => l.fetched.get(f.name) !== f.sha256);
        for (const f of changed) await insist(() => fetchOutput(l, machine, f));
        step.files = changed;
        const a = s.answer ?? {};
        step.answer = { ok: a.ok === true, result: a.result ?? null, printed: String(a.printed ?? ''), error: a.error ? String(a.error) : null, renderedOn: onOf(s.renderedOn) };
        return;
      }
    } catch (e) {
      step.broke = true;
      step.answer = { ok: false, result: null, printed: '', error: errorText(e), renderedOn: [] };
    }
  }

  /** @param {Live} l @param {{code: string, picture: string|null, files: import('./files.js').SentFile[]}} o @returns {Step} */
  function nextStep(l, o) {
    l.steps += 1;
    /** @type {Step} */
    const step = { n: l.steps, answer: null, files: [], broke: false, told: false, going: Promise.resolve(), sends: o.files };
    step.going = carryStep(l, step, o);
    return step;
  }

  // ------------------------------------------------------------ closing a kept one for its agent

  /** How a live job is named to a person or an update that waits for it. @param {Job} job */
  const nameOf = (job) => `Blender job ${job.id}`;
  /** Whether a kept one is open and its agent waits for nothing in it: no step runs, and the last one's answer was read. @param {Live} l */
  const quiet = (l) => l.job.kept === true && l.job.state === 'running' && (!l.step || (l.step.answer !== null && (l.step.told || l.step.n === 1)));

  /** Whether an update, the gateway's or the app's on its machine, waits for nothing but quiet open Blenders (BLENDER_UPDATE_TEXT). @param {string} machine */
  function updateWaitsForQuiet(machine) {
    const names = [...live.values()].filter(quiet).map((l) => nameOf(l.job));
    return [router.updateHold(), isHub(machine) ? null : devices.updateOf(machine)].some((u) => u && u.waitingFor.length > 0 && u.waitingFor.every((/** @type {string} */ w) => names.some((n) => w.startsWith(n))));
  }

  /**
   * Closes a kept one that is unused, or that an update waits for: its scene is saved to the hub first. One that can't be
   * saved stays open for an update, which goes on waiting and says why. Called at every look at it. @param {Live} l @param {string} machine
   */
  function letGo(l, machine) {
    const { job } = l;
    if (l.closing !== null || l.cancelled) return;
    if (!l.leaving) {
      if (!quiet(l) && !(l.step?.answer)) return;
      const minutes = Number(rules.get('testCopies.idleCloseMinutes', { machine }));
      const unused = minutes > 0 && now() - l.usedAt >= minutes * MINUTE_MS;
      const update = !unused && quiet(l) && !(l.unsaved && now() - l.unsaved.at < BLENDER_SAVE_AGAIN_MS) && updateWaitsForQuiet(machine);
      if (!unused && !update) return;
      const why = unused ? fill(BLENDER_IDLE_TEXT, { minutes }) : BLENDER_UPDATE_TEXT;
      if (unused) activity.decide({ rule: 'testCopies.idleCloseMinutes', action: 'other', machine, summary: `Closed a Blender no agent used for ${minutes} min: ${job.purpose ?? job.id}`, detail: { minutes } });
      // A person's own Blender is theirs to save: it is only let go of.
      if (job.onScreen) { l.closing = why; return; }
      l.leaving = { why, update, save: nextStep(l, { code: SAVE_SCENE, picture: null, files: [] }) };
      return;
    }
    const { why, update, save: { answer } } = l.leaving;
    if (!answer) return;
    l.leaving = null;
    const saved = answer.ok && l.fetched.has(BLENDER_CLOSED_SCENE);
    const failed = saved ? '' : (answer.error ?? 'the file did not come').trim().split('\n').at(-1) ?? '';
    if (!saved && update) {
      l.unsaved = { why: failed, at: now() };
      activity.event({ type: 'blender', machine, message: `An update waits for ${nameOf(job)}: ${fill(BLENDER_SCENE_LOST_TEXT, { why: failed })}` });
      return;
    }
    const file = path.join(folderOf(job.id), BLENDER_OUT_FOLDER, BLENDER_CLOSED_SCENE);
    l.closing = `${why}; ${saved ? fill(BLENDER_SCENE_SAVED_TEXT, { file }) + BLENDER_SCENE_REOPEN_TEXT : fill(BLENDER_SCENE_LOST_TEXT, { why: failed })}`;
    if (update) activity.event({ type: 'blender', machine, message: `Closed ${nameOf(job)} for an update: ${job.purpose ?? job.id}` });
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
    let closed = false;
    for (;;) {
      if (closing) return 'ended';
      /** @type {*} */
      let s;
      try {
        if (l.cancelled && !told) { await ask(machine, 'blender.stop', { job: job.id }); told = true; }
        if (l.closing !== null && !closed) { await ask(machine, 'blender.end', { job: job.id }); closed = true; }
        s = await ask(machine, 'blender.status', { job: job.id, offset });
      } catch (e) {
        if (!passing(e)) throw e;
        if (e?.name === 'NotConnected') l.awaySince ??= now();
        // It never started, and nobody waits for it: its files there go when the app starts again.
        if (l.cancelled && !running) { Object.assign(job, { state: 'stopped', error: 'stopped' }); return 'ended'; }
        // Nobody waits for it, and nothing says when that machine is back: it ends here now, and there once it is (look).
        if (e?.name === 'NotConnected' && (l.cancelled || l.closing !== null)) {
          leftBehind.push({ id: job.id, machine });
          job.runsOn = true;
          if (l.closing) job.note = l.closing;
          Object.assign(job, l.cancelled ? { state: 'stopped', error: 'stopped' } : { state: 'done' });
          return 'ended';
        }
        job.waitingFor = fill(BLENDER_AWAY_TEXT, { machine });
        await sleep(pollMs);
        continue;
      }
      l.awaySince = null;
      if ((!l.step || l.step.answer) && !l.leaving) job.waitingFor = null;
      if (s.state === 'receiving' || (s.state === 'unknown' && !running)) return 'again';
      if (s.state === 'unknown') throw new Error(`the app on '${machine}' restarted while it ran: run it again`);
      if (!running) {
        running = true;
        job.state = 'running';
        job.startedAt = new Date(now()).toISOString();
        save(job);
        activity.event({ type: 'blender', machine, message: `Blender ${job.version} ${job.onScreen ? 'on screen, an agent works in it' : job.kept ? 'opened' : 'started'}: ${job.purpose ?? job.id}` });
        l.usedAt = now();
      }
      const log = Buffer.from(String(s.log ?? ''), 'base64');
      if (log.length) fs.appendFileSync(logFileOf(job.id), log);
      offset = Number(s.next) || offset;
      if (onOf(s.renderedOn).length) job.renderedOn = onOf(s.renderedOn);
      if (s.more) continue;
      if (s.state === 'running') {
        if (job.kept) letGo(l, machine);
        if (l.closing !== null && !closed) continue;
        await sleep(pollMs);
        continue;
      }
      // Its last step hears that it ended, and lets go of the files.
      await Promise.all([l.step?.going, l.leaving?.save.going]);
      if (l.closing) job.note = l.closing;
      const outputs = Array.isArray(s.outputs) ? s.outputs : [];
      for (const f of outputs) await fetchOutput(l, machine, f);
      Object.assign(job, { state: s.state, error: s.state === 'done' ? null : s.error ?? null, exitCode: s.exitCode ?? null, outputs, ...(s.state === 'failed' && s.yours === true ? { fault: 'yours' } : {}) });
      return 'ended';
    }
  }

  /** The machine whose open Blender a job works in: that one takes its room already, so no slots and no line. @param {Job} job */
  function onScreen(job) {
    const { candidates, refusal } = pick(job);
    if (candidates.length) return { machine: candidates[0], slots: 0, release: () => {} };
    const d = activity.decide({ action: 'refuse', ...(refusal ?? { rule: 'blender.allowed', summary: 'Refused to work in an open Blender' }) });
    return { refusal: { error: d.forAgent(), fault: refusalFault(d, d.forAgent()) } };
  }

  /** Runs a job from its place in line to its end; never throws (the job says how it went). @param {Live} l */
  async function carry(l) {
    const { job } = l;
    /** @type {{machine: string, slots: number, release: () => void}|null} */
    let room = null;
    const leave = () => { if (!room) return; room.release(); room = null; roomChanged(); };
    try {
      for (let again = false; ; again = true) {
        const got = job.onScreen ? onScreen(job) : await copies.claimBlender({
          id: job.id, asked: job.asked, purpose: job.purpose, patient: again,
          machines: () => pick(job), weight: (machine) => Number(rules.get('blender.slots', { machine })),
          giveUp: () => {
            if (l.cancelled || l.closing !== null || closing) return 'stopped';
            const hold = router.updateHold();
            // One to work in would only open to be closed again.
            return hold && (job.kept || !hold.drain) ? BLENDER_WAITING_ENDS_ON_UPDATE_TEXT : null;
          },
          onWait: (why) => { job.waitingFor = why; },
        });
        if ('refusal' in got) {
          Object.assign(job, { state: l.cancelled || l.closing !== null ? 'stopped' : 'failed', error: got.refusal.error, fault: got.refusal.fault });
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
      if (job.startedAt) activity.event({ type: 'blender', ...(job.machine ? { machine: job.machine } : {}), message: `Blender ${job.state === 'done' ? (job.kept ? 'closed' : 'finished') : job.state === 'stopped' ? 'was stopped' : `failed (${job.error})`}: ${job.purpose ?? job.id}` });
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
    look, findOn, versionsOn, saidOn, lastSaidOn, ask, isHub, passing, pick, busy, get, prune, folderOf, logFileOf,
    /** The Blenders open on a machine that no job started. @param {string} machine @returns {OpenThere[]} */
    othersOn: (machine) => { const o = others.get(machine); return o && o.link === linkOf(machine) ? o.open : []; },
    /** Whether a job or step still sends files from this folder of the hub. @param {string} folder */
    readsFrom: (folder) => [...live.values()].some((l) => [...(['waiting', 'sending'].includes(l.job.state) ? l.work.files : []), ...(l.step && !l.step.answer ? l.step.sends : [])].some((f) => f.file !== undefined && isInside(folder, f.file))),
    /** Gives a kept-open Blender its next step. @param {Live} l @param {{code: string, picture: string|null, files: import('./files.js').SentFile[]}} o picture: the name its picture gets @returns {Step} */
    step(l, o) {
      l.usedAt = now();
      const step = nextStep(l, o);
      l.step = step;
      step.going = step.going.then(() => { l.usedAt = now(); });
      return step;
    },
    /** Starts a job; it goes on by itself. @param {{work: Work, asked: string|null, via: string|null, purpose: string|null, version: string, kept?: boolean, onScreen?: boolean, advice?: string[]}} o @returns {Live} */
    start({ work, asked, via, purpose, version, kept: open = false, onScreen: screen = false, advice = [] }) {
      const id = crypto.randomBytes(ID_BYTES).toString('hex');
      /** @type {Job} */
      const job = { id, state: 'waiting', asked, machine: null, via, purpose, version, createdAt: new Date(now()).toISOString(), startedAt: null, endedAt: null, exitCode: null, error: null, outputs: [], ...(open ? { kept: true } : {}), ...(screen ? { onScreen: true } : {}), ...(advice.length ? { advice } : {}) };
      fs.mkdirSync(path.join(folderOf(id), BLENDER_OUT_FOLDER), { recursive: true });
      let finish = () => {};
      const ended = /** @type {Promise<void>} */ (new Promise((resolve) => { finish = () => resolve(); }));
      /** @type {Live} */
      const l = { job, work, cancelled: false, closing: null, usedAt: now(), step: null, steps: 0, leaving: null, unsaved: null, awaySince: null, fetched: new Map(), ended, finish };
      live.set(id, l);
      void carry(l);
      return l;
    },
    /**
     * The live jobs in a few words each, for an update that waits for them; on one machine, for its app's. The gateway's
     * own update does not wait for one whose machine has been away as long as it waits for anything
     * (APP_UPDATE_WAIT_MAX_MS): nothing says when that machine is back. The restart ends the job, as a crash does (begin).
     * @param {string} [machine] @returns {string[]}
     */
    running: (machine) => [...live.values()].filter(({ job, awaySince }) => (machine ? job.machine === machine : awaySince === null || now() - awaySince < APP_UPDATE_WAIT_MAX_MS))
      .map(({ job, unsaved }) => `${nameOf(job)}${job.machine ? ` on ${job.machine}` : ''}${job.purpose ? ` (${job.purpose})` : ''}${unsaved ? `: ${fill(BLENDER_SCENE_LOST_TEXT, { why: unsaved.why })}` : ''}`),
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
          return (ENDED.includes(job.state) && !job.runsOn) || !job.machine ? [] : [{ id: k.id, machine: job.machine }];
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
