// @ts-check
// Blender on the machines that may open it: run_blender sends a script and its files to one with room, runs it there in
// the background and brings the results back; blender_result waits for a job, reads it or ends it. A job takes test slots
// (blender.slots) in the same line as test copies. jobs.js runs them, pick.js says where, files.js what is sent,
// installs.js is the Install button, and devices/blenderHost.js is the machine's end.
import path from 'node:path';
import { createBlenderHost } from '../../devices/blenderHost.js';
import { createJobs, ENDED } from './jobs.js';
import { createInstalls } from './installs.js';
import { filesOf } from './files.js';
import { errorText } from '../../core/text.js';
import { refusalFault } from '../../core/fault.js';
import { HEALTH_STATUS_CHECK_EVERY_MS } from '../../constants/health.js';
import { TEST_COPIES_PURPOSE_MAX_CHARS } from '../../constants/testCopies.js';
import { purposeFrom } from '../../core/testCopy.js';
import {
  BLENDER_ANSWER_FILES, BLENDER_DEVICE_AGENTS_SEND_TEXT_ONLY, BLENDER_DEVICE_AGENTS_SEND_TEXT_ONLY_TEXT, BLENDER_OUT_ENV, BLENDER_OUT_FOLDER, BLENDER_WAIT_MAX_SECONDS, BLENDER_WAIT_SECONDS,
} from '../../constants/blender.js';

const SECOND = 1000;
const MINUTE_SECONDS = 60;

/**
 * @typedef {import('./jobs.js').Job} Job
 * @typedef {import('./jobs.js').Live} Live
 * @typedef {{intent?: string, rawArgs?: Record<string, *>, session?: string, progress?: (text: string) => void, signal?: AbortSignal}} CallCtx
 * @typedef {{id: string, machine: string, slots: number, state: string, purpose: string|null, since: string, startedAt: string|null, version: string|null}} JobRow
 *
 * @typedef {object} Deps
 * @property {import('../testCopies/copies.js').TestCopies} copies   the line for test slots (claimBlender)
 * @property {import('../../machines/deviceLink.js').DeviceLink} devices
 * @property {() => void} [roomChanged]                    a job gave its slots back: run_playtest's own line looks again
 * @property {import('../../devices/blenderHost.js').BlenderHost} [local]  the hub's own Blender (tests pass a fake)
 * @property {typeof fetch} [fetch]                         the network, for what is newest (tests pass a fake)
 * @property {number} [chunkBytes]
 * @property {number} [pollMs]
 */

/** @param {Record<string, *>} value @param {boolean} [isError] */
const json = (value, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError });

/**
 * @param {{rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity, router: *, dataDir: string, now?: () => number, deps: Deps}} ctx
 */
export function createFeature({ rules, activity, router, dataDir, now, deps }) {
  const local = deps.local ?? createBlenderHost({ dataDir, log: (line, o) => activity.event({ type: 'blender', machine: router.hub() ?? undefined, message: line, ...(o?.serious ? { serious: o.serious } : {}) }) });
  const jobs = createJobs({
    rules, activity, router, dataDir, local, copies: deps.copies, devices: deps.devices, roomChanged: deps.roomChanged,
    ...(now ? { now } : {}), ...(deps.chunkBytes ? { chunkBytes: deps.chunkBytes } : {}), ...(deps.pollMs ? { pollMs: deps.pollMs } : {}),
  });
  const installs = createInstalls({ activity, router, jobs, devices: deps.devices, ...(deps.fetch ? { get: deps.fetch } : {}), ...(now ? { now } : {}), ...(deps.pollMs ? { pollMs: deps.pollMs } : {}) });
  const look = () => jobs.look().then(() => installs.look());
  /** @type {Map<string, string>} the MCP session that started each live job */
  const sessions = new Map();
  /** @type {NodeJS.Timeout|null} */
  let timer = null;

  /** A failed answer in the agent's hands. @param {string} error @param {string} [fault] */
  const refused = (error, fault = 'yours') => json({ ok: false, error, fault }, true);

  /** What a job says to its agent. @param {Job} job */
  function answer(job) {
    const ended = ENDED.includes(job.state);
    const out = path.join(jobs.folderOf(job.id), BLENDER_OUT_FOLDER);
    const failed = job.state === 'failed';
    return json({
      ok: !failed, job: job.id, state: job.state, machine: job.machine, ...(job.startedAt ? { blender: job.version } : {}),
      ...(job.waitingFor ? { waiting_for: job.waitingFor } : {}),
      ...(job.startedAt ? { seconds: Math.round((Date.parse(job.endedAt ?? new Date((now ?? Date.now)()).toISOString()) - Date.parse(job.startedAt)) / SECOND) } : {}),
      ...(job.error && job.state !== 'stopped' ? { error: job.error } : {}),
      ...(job.exitCode !== null ? { exit_code: job.exitCode } : {}),
      ...(ended ? {
        folder: out, files: job.outputs.slice(0, BLENDER_ANSWER_FILES).map((f) => ({ path: path.join(out, ...f.name.split('/')), bytes: f.size })),
        ...(job.outputs.length > BLENDER_ANSWER_FILES ? { more_files: job.outputs.length - BLENDER_ANSWER_FILES } : {}),
      } : {}),
      ...(job.startedAt ? { log: jobs.logTail(job.id), log_file: jobs.logFileOf(job.id) } : {}),
      ...(ended ? {} : { next: `It goes on by itself: blender_result { job: "${job.id}" } waits for it.` }),
      // A script that threw is its agent's; a job that never ran, or was cut off, is what stopped it.
      ...(failed ? { fault: job.fault ?? (job.exitCode ? 'yours' : 'gateway') } : {}),
    }, failed);
  }

  /** Waits for a job to end, up to seconds, saying how it goes. @param {Live} l @param {number} seconds @param {CallCtx} callCtx */
  async function waitFor(l, seconds, { progress, signal }) {
    const { job } = l;
    /** @type {NodeJS.Timeout|undefined} */
    let up;
    let said = '';
    const say = () => {
      const text = job.state === 'waiting' ? `Blender job ${job.id} waits for room: ${job.waitingFor ?? 'looking for a machine'}` : `Blender job ${job.id} ${job.state} on '${job.machine}'`;
      if (text !== said) { said = text; progress?.(text); }
    };
    const telling = setInterval(say, SECOND);
    try {
      await Promise.race([
        l.ended,
        new Promise((resolve) => { up = setTimeout(resolve, seconds * SECOND); }),
        new Promise((resolve) => { if (signal?.aborted) resolve(undefined); else signal?.addEventListener('abort', resolve, { once: true }); }),
      ]);
    } finally { clearInterval(telling); clearTimeout(up); }
  }

  /** wait_seconds, or the default. @param {*} given */
  const waitSeconds = (given) => Math.min(BLENDER_WAIT_MAX_SECONDS, Math.max(0, given == null || !Number.isFinite(Number(given)) ? BLENDER_WAIT_SECONDS : Number(given)));

  /** @param {Record<string, *>} args @param {CallCtx} callCtx */
  async function run(args, callCtx) {
    const via = router.clients.deviceOf(callCtx.session);
    if (via && BLENDER_DEVICE_AGENTS_SEND_TEXT_ONLY && (args.script_file || args.blend_file || args.files?.length)) {
      const d = activity.decide({ constant: 'blender.BLENDER_DEVICE_AGENTS_SEND_TEXT_ONLY', action: 'refuse', machine: via, summary: `Refused a Blender job from an agent on '${via}': it named files on the hub`, agentText: BLENDER_DEVICE_AGENTS_SEND_TEXT_ONLY_TEXT });
      return refused(d.forAgent(), refusalFault(d, d.forAgent()));
    }
    /** @type {ReturnType<typeof filesOf>} */
    let files;
    try { files = filesOf(args); } catch (e) { return refused(errorText(e)); }
    // A machine just paired, or just given Blender, counts from its first job on.
    await jobs.look();
    await Promise.all(router.enabled().filter((/** @type {{id: string}} */ b) => rules.get('blender.allowed', { machine: b.id }) === true && !jobs.versionsOn(b.id)?.length).map((/** @type {{id: string}} */ b) => jobs.findOn(b.id)));
    const minutes = Number(args.timeout_minutes);
    const l = jobs.start({
      work: { ...files, args: (args.args ?? []).map(String), timeoutSeconds: Number.isFinite(minutes) && minutes > 0 ? minutes * MINUTE_SECONDS : 0 },
      asked: String(args.machine ?? '').trim() || null, via, version: String(args.version ?? '').trim(),
      purpose: purposeFrom({ ...args, intent: callCtx.intent ?? callCtx.rawArgs?.intent }, TEST_COPIES_PURPOSE_MAX_CHARS),
    });
    if (callCtx.session) sessions.set(l.job.id, callCtx.session);
    void l.ended.then(() => sessions.delete(l.job.id));
    await waitFor(l, waitSeconds(args.wait_seconds), callCtx);
    return answer(l.job);
  }

  /** Ends a live job. @param {Live} l */
  function cancel(l) {
    l.cancelled = true;
    // One waiting for room looks again now, and leaves the line.
    deps.copies.wakeWaiters();
  }

  /** @param {Record<string, *>} args @param {CallCtx} callCtx */
  async function result(args, callCtx) {
    const id = String(args.job ?? '').trim();
    const via = router.clients.deviceOf(callCtx.session);
    const job = jobs.get(id);
    // An agent on a paired device sees its own machine's jobs only.
    if (!job || (via && job.via !== via)) return refused(`There is no Blender job '${id}': run_blender answers each job's id, and results are kept for ${rules.get('data.blender.keepDays')} days.`);
    const l = jobs.liveOf(id);
    if (!l) return answer(job);
    if (args.cancel === true) {
      const owner = sessions.get(id);
      if (owner && owner !== callCtx.session && router.clients.sessions.has(owner)) return refused(`Only the agent that started Blender job ${id} may end it.`);
      cancel(l);
    }
    await waitFor(l, waitSeconds(args.wait_seconds), callCtx);
    return answer(l.job);
  }

  const wait = { type: 'number', minimum: 0, maximum: BLENDER_WAIT_MAX_SECONDS, description: `Seconds to wait for the job to end before answering how it goes. Default ${BLENDER_WAIT_SECONDS}.` };
  return {
    name: 'blender',
    tools: [{
      name: 'run_blender',
      description: `Run a Blender Python script (an export, a render, a bake, a mesh fix) on a machine that may open Blender and has room, and bring its results back to the hub. Use it instead of starting Blender yourself: a job takes test slots there, so Blender and playtests never overfill a machine. Blender runs in the background with factory settings and no window. The script, blend_file and files all land in one folder, which is Blender's working folder: open them by plain name. Write results into the folder '${BLENDER_OUT_FOLDER}' there (its full path is in the environment variable ${BLENDER_OUT_ENV}); only that folder comes back, and the answer lists each file's path on the hub with the end of the log. A full machine queues the job. A longer job goes on by itself: collect it with blender_result.`,
      inputSchema: {
        type: 'object',
        properties: {
          script: { type: 'string', description: 'The Python script itself. Or script_file.' },
          script_file: { type: 'string', description: 'Full path of the script on the hub. Or script.' },
          blend_file: { type: 'string', description: 'Full path on the hub of a .blend to open before the script runs.' },
          files: { type: 'array', items: { type: 'string' }, description: 'Full paths on the hub of what else the script needs (models, textures, its own modules); a folder is sent with everything in it.' },
          args: { type: 'array', items: { type: 'string' }, description: "The script's arguments: sys.argv after '--'." },
          purpose: { type: 'string', description: 'What the job is for, in a few words; names it for the user. Default: your intent.' },
          machine: { type: 'string', description: 'Machine to run it on. Leave it out: the gateway picks one with room.' },
          version: { type: 'string', description: "Blender version, e.g. '5.2'. Default: the newest there." },
          timeout_minutes: { type: 'number', exclusiveMinimum: 0, description: 'Stop the job when it runs longer than this. Default: no limit.' },
          wait_seconds: wait,
        },
        additionalProperties: false,
      },
      readOnly: false,
      /** @param {Record<string, *>} args @param {CallCtx} [callCtx] */
      handler: (args, callCtx) => run(args ?? {}, callCtx ?? {}),
    }, {
      name: 'blender_result',
      description: "A run_blender job's answer: waits for it to end (up to wait_seconds), then gives its files on the hub and the end of its log, or how it goes. cancel: true ends your job. Never poll it in a loop.",
      inputSchema: {
        type: 'object',
        properties: {
          job: { type: 'string', description: 'The job id run_blender answered.' },
          wait_seconds: wait,
          cancel: { type: 'boolean', description: 'End the job instead: it leaves the line, or its Blender stops.' },
        },
        required: ['job'],
        additionalProperties: false,
      },
      readOnly: false,
      /** @param {Record<string, *>} args @param {CallCtx} [callCtx] */
      handler: (args, callCtx) => result(args ?? {}, callCtx ?? {}),
    }],
    jobs, installs,
    /** The Blenders a machine has, newest first; null while it has not said. @param {string} machine */
    versionsOn: (machine) => jobs.versionsOn(machine),
    /** What Devices and list_devices say of Blender on a machine. @param {string} machine */
    machineOf: (machine) => ({ allowed: rules.get('blender.allowed', { machine }) === true, slots: Number(rules.get('blender.slots', { machine })), versions: jobs.lastSaidOn(machine)?.versions ?? null, ...installs.of(machine) }),
    /** The jobs that have room on a machine, for Devices; one still in line is on none. @returns {JobRow[]} */
    rows: () => deps.copies.blenders().flatMap((slot) => {
      const job = jobs.liveOf(slot.id)?.job;
      return job ? [{ id: job.id, machine: slot.machine, slots: slot.slots, state: job.state, purpose: job.purpose, since: slot.since, startedAt: job.startedAt, version: job.startedAt ? job.version : null }] : [];
    }),
    /** The live jobs and installs in a few words each, for an update that waits for them; on one machine, for its app's update. @param {string} [machine] @returns {string[]} */
    running: (machine) => [...installs.running(machine), ...jobs.list().filter(({ job }) => !machine || job.machine === machine).map(({ job }) => `Blender job ${job.id}${job.machine ? ` on ${job.machine}` : ''}${job.purpose ? ` (${job.purpose})` : ''}`)],
    /** Ends a job from Devices. @param {string} id @returns {boolean} whether there was one */
    stopJob(id) {
      const l = jobs.liveOf(id);
      if (l) cancel(l);
      return Boolean(l);
    },
    start() {
      if (timer) return;
      jobs.begin();
      void look();
      timer = setInterval(() => { void look(); }, HEALTH_STATUS_CHECK_EVERY_MS);
      timer.unref?.();
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = null;
      installs.stop();
      await jobs.stop();
    },
  };
}

/** @typedef {ReturnType<typeof createFeature>} BlenderFeature */
