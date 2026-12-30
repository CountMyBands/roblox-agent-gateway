// @ts-check
// Blender on the machines that may open it: run_blender sends a script and its files to one with room, runs it there in
// the background and brings the results back; blender_result waits for a job, reads it or ends it. open_blender keeps one
// open instead, and use_blender runs steps in it. Each takes test slots (blender.slots) in the same line as test copies. jobs.js runs them, pick.js says where, files.js what is sent,
// installs.js is the Install button, and devices/blenderHost.js is the machine's end.
import fs from 'node:fs';
import path from 'node:path';
import { createBlenderHost } from '../../devices/blenderHost.js';
import { createJobs, ENDED } from './jobs.js';
import { createInstalls } from './installs.js';
import { filesOf } from './files.js';
import { adviceFor } from './advice.js';
import { errorText, fill } from '../../core/text.js';
import { refusalFault } from '../../core/fault.js';
import { HEALTH_STATUS_CHECK_EVERY_MS } from '../../constants/health.js';
import { TEST_COPIES_PURPOSE_MAX_CHARS } from '../../constants/testCopies.js';
import { purposeFrom } from '../../core/testCopy.js';
import { sleep } from '../../core/sleep.js';
import {
  BLENDER_ANSWER_FILES, BLENDER_ANSWER_LOOK_MS, BLENDER_CLOSING_TEXT, BLENDER_NOT_OPEN_TEXT, BLENDER_UPDATE_TEXT, BLENDER_PICTURE_NAME, BLENDER_SCREEN_NEEDS_MACHINE_TEXT, BLENDER_SCREEN_NO_FILE_TEXT, BLENDER_STEP_RUNS_TEXT, BLENDER_DEVICE_AGENTS_SEND_TEXT_ONLY, BLENDER_DEVICE_AGENTS_SEND_TEXT_ONLY_TEXT, BLENDER_OUT_ENV, BLENDER_OUT_FOLDER, BLENDER_WAIT_MAX_SECONDS, BLENDER_WAIT_SECONDS,
} from '../../constants/blender.js';

const SECOND = 1000;
const MINUTE_SECONDS = 60;
/** What an open Blender says of itself first: that it is ready, and what is in it. */
const FIRST_LOOK = "result = {'file': bpy.data.filepath or None, 'scene': bpy.context.scene.name, 'objects': [o.name for o in bpy.context.scene.objects][:50], 'object_count': len(bpy.context.scene.objects)}"; // not-a-rule: enough names to know the file

/**
 * @typedef {import('./jobs.js').Job} Job
 * @typedef {import('./jobs.js').Live} Live
 * @typedef {{intent?: string, rawArgs?: Record<string, *>, session?: string, progress?: (text: string) => void, signal?: AbortSignal}} CallCtx
 * @typedef {{id: string, machine: string, slots: number, state: string, purpose: string|null, since: string, startedAt: string|null, version: string|null, kept: boolean}} JobRow  kept: open for its agent's steps
 *
 * @typedef {object} Deps
 * @property {import('../testCopies/copies.js').TestCopies} copies   the line for test slots (claimBlender)
 * @property {import('../../machines/deviceLink.js').DeviceLink} devices
 * @property {import('../deviceLoad/index.js').DeviceLoad['loadOf']} [loadOf]  how busy a machine is: one nobody uses is picked first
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
    rules, activity, router, dataDir, local, copies: deps.copies, devices: deps.devices, roomChanged: deps.roomChanged, ...(deps.loadOf ? { loadOf: deps.loadOf } : {}),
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
      ...(job.waitingFor ? { waiting_for: job.waitingFor } : {}), ...(job.renderedOn ? { cycles_rendered_on: job.renderedOn } : {}),
      ...(job.startedAt ? { seconds: Math.round((Date.parse(job.endedAt ?? new Date((now ?? Date.now)()).toISOString()) - Date.parse(job.startedAt)) / SECOND) } : {}),
      ...(job.error && job.state !== 'stopped' ? { error: job.error } : {}), ...(job.note ? { note: job.note } : {}),
      ...(job.exitCode !== null ? { exit_code: job.exitCode } : {}),
      ...(ended ? {
        folder: out, files: job.outputs.slice(0, BLENDER_ANSWER_FILES).map((f) => ({ path: path.join(out, ...f.name.split('/')), bytes: f.size })),
        ...(job.outputs.length > BLENDER_ANSWER_FILES ? { more_files: job.outputs.length - BLENDER_ANSWER_FILES } : {}),
      } : {}),
      ...(job.startedAt ? { log: jobs.logTail(job.id), log_file: jobs.logFileOf(job.id) } : {}), ...(job.advice ? { advice: job.advice } : {}),
      ...(ended ? {} : { next: job.kept ? `It stays open for you: use_blender { job: "${job.id}", code } runs a step in it, and close: true closes it.` : `It goes on by itself: blender_result { job: "${job.id}" } waits for it.` }),
      // A script that threw is its agent's; a job that never ran, or was cut off, is what stopped it.
      ...(failed ? { fault: job.fault ?? (job.exitCode ? 'yours' : 'gateway') } : {}),
    }, failed);
  }

  /** Waits for a job to end (or for what is given instead), up to seconds, saying how it goes. @param {Live} l @param {number} seconds @param {CallCtx} callCtx @param {Promise<*>} [until] */
  async function waitFor(l, seconds, { progress, signal }, until = l.ended) {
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
        until,
        new Promise((resolve) => { up = setTimeout(resolve, seconds * SECOND); }),
        new Promise((resolve) => { if (signal?.aborted) resolve(undefined); else signal?.addEventListener('abort', resolve, { once: true }); }),
      ]);
    } finally { clearInterval(telling); clearTimeout(up); }
  }

  /** wait_seconds, or the default. @param {*} given */
  const waitSeconds = (given) => Math.min(BLENDER_WAIT_MAX_SECONDS, Math.max(0, given == null || !Number.isFinite(Number(given)) ? BLENDER_WAIT_SECONDS : Number(given)));

  /** An agent on a paired device names files on the hub: refused. @param {Record<string, *>} args @param {string|null} via */
  function hubFiles(args, via) {
    if (via && BLENDER_DEVICE_AGENTS_SEND_TEXT_ONLY && (args.script_file || args.blend_file || args.files?.length)) {
      const d = activity.decide({ constant: 'blender.BLENDER_DEVICE_AGENTS_SEND_TEXT_ONLY', action: 'refuse', machine: via, summary: `Refused a Blender job from an agent on '${via}': it named files on the hub`, agentText: BLENDER_DEVICE_AGENTS_SEND_TEXT_ONLY_TEXT });
      return refused(d.forAgent(), refusalFault(d, d.forAgent()));
    }
    return null;
  }

  /** A job's script as text, '' for one without. @param {ReturnType<typeof filesOf>} files */
  function textOf({ files, script }) {
    const f = files.find((one) => one.name === script);
    return f?.bytes?.toString('utf8') ?? (f?.file ? fs.readFileSync(f.file, 'utf8') : '');
  }
  /** Starts a job as its agent asks. @param {Record<string, *>} args @param {CallCtx} callCtx @param {ReturnType<typeof filesOf>} files @param {{kept?: boolean, onScreen?: boolean}} [o] */
  async function begin(args, callCtx, files, o = {}) {
    // A machine just paired, or just given Blender, counts from its first job on.
    await jobs.look();
    await Promise.all(router.enabled().filter((/** @type {{id: string}} */ b) => rules.get('blender.allowed', { machine: b.id }) === true && !jobs.versionsOn(b.id)?.length).map((/** @type {{id: string}} */ b) => jobs.findOn(b.id)));
    const minutes = Number(args.timeout_minutes);
    const asked = String(args.machine ?? '').trim() || null;
    const via = router.clients.deviceOf(callCtx.session);
    const version = String(args.version ?? '').trim();
    const l = jobs.start({
      work: { ...files, args: (args.args ?? []).map(String), timeoutSeconds: Number.isFinite(minutes) && minutes > 0 ? minutes * MINUTE_SECONDS : 0 },
      asked, via, version, advice: o.onScreen ? [] : adviceFor({ script: via ? '' : textOf(files), ...jobs.busy({ asked, via, version, kept: o.kept }) }),
      purpose: purposeFrom({ ...args, intent: callCtx.intent ?? callCtx.rawArgs?.intent }, TEST_COPIES_PURPOSE_MAX_CHARS), ...o,
    });
    if (callCtx.session) sessions.set(l.job.id, callCtx.session);
    void l.ended.then(() => sessions.delete(l.job.id));
    return l;
  }

  /** @param {Record<string, *>} args @param {CallCtx} callCtx */
  async function run(args, callCtx) {
    const no = hubFiles(args, router.clients.deviceOf(callCtx.session));
    if (no) return no;
    /** @type {ReturnType<typeof filesOf>} */
    let files;
    try { files = filesOf(args); } catch (e) { return refused(errorText(e)); }
    const l = await begin(args, callCtx, files);
    await waitFor(l, waitSeconds(args.wait_seconds), callCtx);
    return answer(l.job);
  }

  /** What a step says to its agent: its result, what it printed, the files it made or changed, and its picture. @param {Live} l @param {import('./jobs.js').Step} step */
  function stepAnswer(l, step) {
    const { job } = l;
    const out = path.join(jobs.folderOf(job.id), BLENDER_OUT_FOLDER);
    const where = { job: job.id, machine: job.machine, blender: job.version, step: step.n };
    const { answer: a } = step;
    step.told = a !== null;
    if (!a) return json({ ok: true, ...where, state: 'running', ...(job.waitingFor ? { waiting_for: job.waitingFor } : {}), next: `The step still runs: use_blender { job: "${job.id}" } without code waits for it.` });
    const said = json({
      ok: a.ok, ...where, state: 'open', ...(a.error ? { error: a.error } : {}), result: a.result, ...(a.printed ? { printed: a.printed } : {}), ...(a.renderedOn.length ? { cycles_rendered_on: a.renderedOn } : {}),
      ...(step.files.length ? { files: step.files.slice(0, BLENDER_ANSWER_FILES).map((f) => ({ path: path.join(out, ...f.name.split('/')), bytes: f.size })) } : {}),
      ...(step.files.length > BLENDER_ANSWER_FILES ? { more_files: step.files.length - BLENDER_ANSWER_FILES } : {}),
      ...(a.ok ? {} : { fault: step.broke ? 'gateway' : 'yours' }),
    }, !a.ok);
    const picture = step.files.find((f) => f.name === fill(BLENDER_PICTURE_NAME, { step: step.n }));
    if (picture) /** @type {*[]} */ (said.content).push({ type: 'image', data: fs.readFileSync(path.join(out, ...picture.name.split('/'))).toString('base64'), mimeType: 'image/png' });
    return said;
  }

  /** @param {Record<string, *>} args @param {CallCtx} callCtx */
  async function open(args, callCtx) {
    const onScreen = args.on_screen === true;
    const no = hubFiles(args, router.clients.deviceOf(callCtx.session));
    if (no) return no;
    if (onScreen && !String(args.machine ?? '').trim()) return refused(BLENDER_SCREEN_NEEDS_MACHINE_TEXT);
    if (onScreen && (args.blend_file || args.version)) return refused(BLENDER_SCREEN_NO_FILE_TEXT);
    /** @type {ReturnType<typeof filesOf>} */
    let files;
    try { files = filesOf(args, { script: false }); } catch (e) { return refused(errorText(e)); }
    const l = await begin(args, callCtx, onScreen ? { ...files, files: [] } : files, { kept: true, onScreen });
    const until = Date.now() + waitSeconds(args.wait_seconds) * SECOND;
    const left = () => Math.max(0, (until - Date.now()) / SECOND);
    await waitFor(l, left(), callCtx, Promise.race([l.ended, running(l)]));
    if (l.job.state !== 'running') return answer(l.job);
    const step = l.step ?? jobs.step(l, { code: FIRST_LOOK, picture: null, files: onScreen ? files.files : [] });
    await waitFor(l, left(), callCtx, step.going);
    step.told = step.answer !== null;
    if (!step.answer?.ok) return l.step?.answer ? stepAnswer(l, step) : answer(l.job);
    const said = answer(l.job).structuredContent;
    delete said.log;
    return json({ ...said, state: 'open', ...step.answer.result });
  }

  /** Once a job runs (or has ended). @param {Live} l */
  async function running(l) { while (!['running', ...ENDED].includes(l.job.state)) await sleep(BLENDER_ANSWER_LOOK_MS); }

  /** What an agent hears of its Blender that is closed. @param {Job} job */
  const notOpen = (job) => refused(fill(BLENDER_NOT_OPEN_TEXT, { job: job.id, why: job.note ?? job.error ?? 'closed' }), job.state === 'failed' || job.note?.startsWith(BLENDER_UPDATE_TEXT) ? 'gateway' : 'yours');
  /** What it hears while the gateway closes it, else null. @param {Live} l */
  const leaving = (l) => { const why = l.leaving?.why ?? l.closing; return why ? refused(fill(BLENDER_CLOSING_TEXT, { why }), 'gateway') : null; };
  /** Once it is closed, or stays open after all. @param {Live} l */
  async function settled(l) { while (leaving(l) && !ENDED.includes(l.job.state)) await sleep(BLENDER_ANSWER_LOOK_MS); }

  /** @param {Record<string, *>} args @param {CallCtx} callCtx */
  async function use(args, callCtx) {
    const id = String(args.job ?? '').trim();
    const via = router.clients.deviceOf(callCtx.session);
    const job = jobs.get(id);
    if (!job || (via && job.via !== via)) return refused(fill(BLENDER_NOT_OPEN_TEXT, { job: `'${id}'`, why: 'no such job' }));
    const l = jobs.liveOf(id);
    if (!job.kept) return refused(fill(BLENDER_NOT_OPEN_TEXT, { job: id, why: 'it runs a script of its own: run_blender' }));
    if (!l) return notOpen(job);
    const taken = notYours(id, callCtx);
    if (taken) return taken;
    const no = hubFiles(args, via);
    if (no) return no;
    const code = typeof args.code === 'string' && args.code.trim() ? args.code : null;
    const seconds = waitSeconds(args.wait_seconds);
    // One the gateway is closing says where its scene is; one that could not be saved goes on.
    if (leaving(l)) {
      await waitFor(l, seconds, callCtx, settled(l));
      if (ENDED.includes(job.state)) return notOpen(job);
      const leaves = leaving(l);
      if (leaves) return leaves;
    }
    const asks = code !== null || args.picture === true || args.files?.length;
    /** @type {*} */
    let said = null;
    if (asks || !args.close) {
      if (job.state !== 'running') await waitFor(l, seconds, callCtx, Promise.race([l.ended, running(l)]));
      if (job.state !== 'running') return answer(job);
      if (asks) {
        if (l.step && !l.step.answer) {
          // Its first look, not a step of the agent's.
          if (l.step.n === 1) await waitFor(l, seconds, callCtx, l.step.going);
          if (!l.step.answer) return refused(fill(BLENDER_STEP_RUNS_TEXT, { step: l.step.n }));
        }
        const leaves = leaving(l);
        if (leaves) return leaves;
        /** @type {ReturnType<typeof filesOf>} */
        let files;
        try { files = filesOf({ files: args.files }, { script: false }); } catch (e) { return refused(errorText(e)); }
        jobs.step(l, { code: code ?? '', picture: args.picture === true ? fill(BLENDER_PICTURE_NAME, { step: l.steps + 1 }) : null, files: files.files });
      }
      const { step } = l;
      if (!step) return answer(job);
      await waitFor(l, seconds, callCtx, step.going);
      said = stepAnswer(l, step);
      if (!args.close || !step.answer) return said;
    }
    l.closing ??= '';
    deps.copies.wakeWaiters();
    await waitFor(l, seconds, callCtx);
    if (!said) return answer(job);
    said.structuredContent.state = job.state;
    said.content[0].text = JSON.stringify(said.structuredContent);
    return said;
  }

  /** Refused while the agent that opened it is still here. @param {string} id @param {CallCtx} callCtx */
  function notYours(id, callCtx) {
    const owner = sessions.get(id);
    return owner && owner !== callCtx.session && router.clients.sessions.has(owner) ? refused(`Only the agent that started Blender job ${id} may use or end it.`) : null;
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
      const taken = notYours(id, callCtx);
      if (taken) return taken;
      cancel(l);
    } else if (job.kept) return answer(job);
    await waitFor(l, waitSeconds(args.wait_seconds), callCtx);
    return answer(l.job);
  }

  const wait = { type: 'number', minimum: 0, maximum: BLENDER_WAIT_MAX_SECONDS, description: `Seconds to wait for the job to end before answering how it goes. Default ${BLENDER_WAIT_SECONDS}.` };
  return {
    name: 'blender',
    tools: [{
      name: 'run_blender',
      description: `Run a Blender Python script (an export, a render, a bake, a mesh fix) on a machine that may open Blender and has room, and bring its results back to the hub. Use it instead of starting Blender yourself: a job takes test slots there, so Blender and playtests never overfill a machine. Blender runs in the background with factory settings and no window; Cycles renders and bakes on the machine's graphics card unless the script sets cycles.device = 'CPU' or its own devices, and the answer says what it rendered on (cycles_rendered_on). The script, blend_file and files all land in one folder, which is Blender's working folder: open them by plain name. Write results into the folder '${BLENDER_OUT_FOLDER}' there (its full path is in the environment variable ${BLENDER_OUT_ENV}); only that folder comes back, and the answer lists each file's path on the hub with the end of the log. A full machine queues the job. A longer job goes on by itself: collect it with blender_result.`,
      inputSchema: {
        type: 'object',
        properties: {
          script: { type: 'string', description: 'The Python script itself. Or script_file.' },
          script_file: { type: 'string', description: 'Full path of the script on the hub. Or script.' },
          blend_file: { type: 'string', description: 'Full path on the hub of a .blend to open before the script runs.' },
          files: { type: 'array', items: { type: 'string' }, description: 'Full paths on the hub of what else the script needs (models, textures, its own modules); a folder is sent with everything in it.' },
          args: { type: 'array', items: { type: 'string' }, description: "The script's arguments: sys.argv after '--'." },
          purpose: { type: 'string', description: 'What the job is for, in a few words; names it for the user. Default: your intent.' },
          machine: { type: 'string', description: 'Machine to run it on. Leave it out: the gateway picks one with room that nobody is using.' },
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
      description: "A run_blender job's answer (or an open_blender one's): waits for it to end (up to wait_seconds), then gives its files on the hub and the end of its log, or how it goes. cancel: true ends your job. Never poll it in a loop.",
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
    }, {
      name: 'open_blender',
      description: `Open a Blender that stays open, and work in it step by step with use_blender: look, change, look again. Use run_blender when one script does it all. It has no window and factory settings, takes test slots like a run_blender job, and closes when you close it, leave it unused, or a gateway update needs it closed (its scene is then saved to the hub, and use_blender says where). on_screen: true works in the Blender a person has open on machine instead (its MCP add-on must be on): only when the user asked for that, since they see every change and may be working in it.`,
      inputSchema: {
        type: 'object',
        properties: {
          blend_file: { type: 'string', description: 'Full path on the hub of a .blend to open.' },
          files: { type: 'array', items: { type: 'string' }, description: "Full paths on the hub of what your steps need; a folder is sent with everything in it. They land in Blender's working folder: open them by plain name." },
          purpose: { type: 'string', description: 'What it is for, in a few words; names it for the user. Default: your intent.' },
          machine: { type: 'string', description: 'Machine to open it on. Leave it out: the gateway picks one with room. Needed with on_screen.' },
          version: { type: 'string', description: "Blender version, e.g. '5.2'. Default: the newest there." },
          on_screen: { type: 'boolean', description: 'Work in the Blender a person has open on machine.' },
          wait_seconds: { ...wait, description: `Seconds to wait for it to be open before answering how it goes. Default ${BLENDER_WAIT_SECONDS}.` },
        },
        additionalProperties: false,
      },
      readOnly: false,
      /** @param {Record<string, *>} args @param {CallCtx} [callCtx] */
      handler: (args, callCtx) => open(args ?? {}, callCtx ?? {}),
    }, {
      name: 'use_blender',
      description: `Run one step of Python in a Blender you opened with open_blender. bpy and what earlier steps defined are there; set result to what you want back, and print works too. Files written into OUT (a full path) come back to the hub. picture: true adds a picture: a quick shaded render through the scene's camera (or from a corner that sees everything), and with on_screen the whole Blender window. Without code it waits for a step that still runs. close: true closes it after the step.`,
      inputSchema: {
        type: 'object',
        properties: {
          job: { type: 'string', description: 'The job id open_blender answered.' },
          code: { type: 'string', description: 'The Python to run.' },
          files: { type: 'array', items: { type: 'string' }, description: "Full paths on the hub to send into Blender's working folder first." },
          picture: { type: 'boolean', description: 'Bring back a picture of how it looks after the step.' },
          wait_seconds: { ...wait, description: `Seconds to wait for the step to end before answering that it still runs. Default ${BLENDER_WAIT_SECONDS}.` },
          close: { type: 'boolean', description: 'Close this Blender (after the step, if there is one).' },
        },
        required: ['job'],
        additionalProperties: false,
      },
      readOnly: false,
      /** @param {Record<string, *>} args @param {CallCtx} [callCtx] */
      handler: (args, callCtx) => use(args ?? {}, callCtx ?? {}),
    }],
    jobs, installs,
    /** The Blenders a machine has, newest first; null while it has not said. @param {string} machine */
    versionsOn: (machine) => jobs.versionsOn(machine),
    /** What Devices and list_devices say of Blender on a machine. @param {string} machine */
    machineOf: (machine) => ({ allowed: rules.get('blender.allowed', { machine }) === true, slots: Number(rules.get('blender.slots', { machine })), versions: jobs.lastSaidOn(machine)?.versions ?? null, open: jobs.othersOn(machine), ...installs.of(machine) }),
    /** The jobs that have room on a machine, for Devices; one still in line is on none, and one in a person's own Blender takes no slots. @returns {JobRow[]} */
    rows: () => [
      ...deps.copies.blenders(),
      ...jobs.list().filter(({ job }) => job.onScreen && job.machine).map(({ job }) => ({ id: job.id, machine: /** @type {string} */ (job.machine), slots: 0, since: job.createdAt })),
    ].flatMap((slot) => {
      const job = jobs.liveOf(slot.id)?.job;
      return job ? [{ id: job.id, machine: slot.machine, slots: slot.slots, state: job.state, purpose: job.purpose, since: slot.since, startedAt: job.startedAt, version: job.startedAt ? job.version : null, kept: job.kept === true }] : [];
    }),
    /** The live jobs and installs in a few words each, for an update that waits for them; on one machine, for its app's update. @param {string} [machine] @returns {string[]} */
    running: (machine) => [...installs.running(machine), ...jobs.running(machine)],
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
