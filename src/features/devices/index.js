// @ts-check
// list_devices and machine_screenshot: the gateway's machines as devices, and
// OS screenshots taken by the gateway app on one of them.
//
// list_devices lists every machine (the target Studio ID prefixes) with its
// app's link (machines/deviceLink.js): connected, the route it dialled, its
// client and app version, platform, what it can do (capabilities) and its
// last system info. Every machine but the hub is reached through its app,
// paired by code (MACHINES_APP_LINK_ONLY); this PC is the hub itself (route
// 'local'). Read-only.
//
// machine_screenshot asks a machine's app for an OS screenshot
// ('screen.capture' on the Mac app): a Studio's
// whole window (its process found as v2 did: the pid the gateway launched it
// as while that is still its process, the file it opened it with, else its
// place, file or window title: launch/processMatch.js) or the main display. It runs
// only inside the app there, under its own privacy permissions
// (SCREENSHOTS_VIA_APP_ONLY), never anything else. The image
// is saved in the data folder's IMAGES_FOLDER as v2 did, and the result gives
// that path (the images feature leaves an image that names its own path alone).
// There is no OS input on purpose (OS_INPUT_BLOCKED).
// v2: lib/devices.js:755-772 (list_devices), lib/machine-control.js (machine_screenshot), server.js studioProcess() 1943-1964.
import fs from 'node:fs';
import path from 'node:path';
import { made } from '../../core/callAtWork.js';
import { fill } from '../../core/text.js';
import { errorText } from '../../machines/backend.js';
import { placeFromListedName } from '../studios/identity.js';
import { claimsProcess, isPlayProcess, launchedProcess } from '../launch/processMatch.js';
import { IMAGES_FOLDER, SCREENSHOTS_APP_NEEDED_TEXT, SCREENSHOTS_NEED_TARGET_TEXT, SCREENSHOTS_TIMEOUT_MS, SCREENSHOTS_VIA_APP_ONLY, SCREENSHOTS_VIA_APP_ONLY_TEXT } from '../../constants/capture.js';
import { DEVICES_LIST_STATE_NOTES, DEVICES_NO_APP_CONNECTED_TEXT, DEVICES_NO_SUCH_DEVICE_TEXT, DEVICES_TOKEN_SECRET_PREFIX } from '../../constants/devices.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../core/text.js').ToolResult} ToolResult
 * @typedef {import('../../machines/deviceLink.js').DeviceLink} DeviceLink
 *
 * @typedef {object} Deps  read at call time
 * @property {DeviceLink} devices                          the device link
 * @property {{names: (prefix: string) => Promise<string[]>}} [secrets]  whether a machine's app was ever paired (its token hashes)
 * @property {(machine: string) => *} [hostFor]           the launch feature's hostFor: a machine's place host, to find a Studio's process
 * @property {(params: *) => Promise<*>} [hubCapture]      a screenshot on the hub itself, from its own app (a Mac; no device link leads to the hub)
 * @property {(fullId: string) => *} [openedAs]           the launcher's record of a window it opened (its pid and file)
 * @property {{placeEntry: (fullId: string) => *, snapshot: () => {target_studio_id: string, name: string|null}[]}} [studios]  the studios feature's interface
 * @property {(machine: string) => ReturnType<typeof import('./facts.js').machineFacts>} [facts]  a machine's problems, Studio
 *   account, routes and warnings (facts.js), what the dashboard no longer shows (the user: "remove technical stuff")
 */

const PIXELS = 100; // not-a-rule: two decimals for the capture scale
const CAPTURE = 'screen.capture'; // the app's method name (v2's and v3's), protocol not policy

/** @param {*} value @param {boolean} [isError] @returns {ToolResult} */
const json = (value, isError = false) => /** @type {*} */ ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, isError });
/** @param {*} file */
const base = (file) => String(file || '').split(/[\\/]/).pop()?.toLowerCase() ?? '';
/** A line and its note, without v2's doubled full stop. @param {string} line @param {string} note */
const withNote = (line, note) => `${line.replace(/\.\s*$/, '')}. ${note}`;

/**
 * @param {{rules: Registry, activity: Activity, router: *, dataDir: string, now?: () => number, deps: Deps}} ctx
 */
export function createFeature(ctx) {
  const { rules, activity, router, dataDir } = ctx;
  const deps = ctx.deps;
  const now = ctx.now ?? Date.now;
  const dir = path.join(dataDir, IMAGES_FOLDER);

  /**
   * Whether a machine was ever given a device token (a machine moved to its app's link may not have one yet);
   * null when the token store can't say. @param {string} machine @returns {Promise<boolean|null>}
   */
  async function paired(machine) {
    if (!deps.secrets) return null;
    try { return Boolean((await deps.secrets.names(`${DEVICES_TOKEN_SECRET_PREFIX}${machine}.`))?.length); } catch { return null; }
  }

  /** @param {*} b a backend @param {*} app its app link's description */
  function factsOf(b, app) {
    const f = /** @type {NonNullable<Deps['facts']>} */ (deps.facts)(b.id);
    const viaApp = b.machine?.transport?.kind === 'device' || app.connected;
    return { ...f, routes: viaApp ? f.routes : null };
  }

  /** Every machine as a device, as v2's list_devices showed it. */
  async function list() {
    const link = deps.devices;
    const hubVersion = link.hub.version || null;
    const devices = [];
    for (const b of router.backends.values()) {
      const app = link.describe(b.id);
      const local = !b.remote;
      /** @type {string} */
      let state;
      if (!b.enabled) state = 'off';
      else if (app.connected || local) state = 'connected';
      else state = (await paired(b.id)) === false ? 'not_paired' : 'disconnected';
      // DEVICES_LIST_STATE_NOTES: its Studio link (what agents use) beside its app's, and a note while it is not up or its app waits to update.
      const studio = !b.enabled ? 'off' : b.state === 'disabled' ? 'off' : b.state === 'connected' || b.state === 'connecting' ? b.state : 'down';
      const note = state === 'off' ? null
        : studio !== 'connected' ? fill(DEVICES_LIST_STATE_NOTES.studioDown, { studio })
          : app.update ? fill(DEVICES_LIST_STATE_NOTES.updateWaiting, { version: app.update.version }) : null;
      const version = app.connected ? app.app : local ? hubVersion : null;
      devices.push({
        name: b.id, label: b.label || b.id, state, studio, ...(note ? { note } : {}),
        route: app.connected ? app.route : local ? 'local' : null,
        // Whether its app's link to the hub is TLS (DEVICES_LINK_TLS); null with no app link (the hub itself, or none).
        tls: app.connected ? Boolean(app.tls) : null,
        // Whether its app holds the hub's pin, as the app says: without one it skips the LAN (TLS only there) and uses
        // Tailscale until it is paired again. null: no app link, or an app too old to say.
        pinned: app.connected ? (app.pinned ?? null) : null,
        client: app.connected ? app.client : null,
        app: version,
        capabilities: app.connected ? app.capabilities : local && deps.hubCapture ? [CAPTURE] : [],
        info: app.connected ? app.info : null,
        lastError: !app.connected && !local && b.enabled ? app.lastGone?.reason ?? null : null,
        lastSeen: app.connected ? new Date(now()).toISOString() : app.lastGone?.at ?? null,
        updateAvailable: Boolean(app.connected && version && hubVersion && version !== hubVersion),
        // What is wrong there and why (facts.js); routes only for a machine reached through its app.
        ...(deps.facts ? factsOf(b, app) : {}),
      });
    }
    const listening = link.listening;
    return {
      port: listening.port, listening: { local: listening.local, lan: listening.lan },
      allowLan: rules.get('devices.allowLan') !== false, lanAddress: link.lanAddress(),
      tailscale: link.tailnet, hubUrl: link.hubUrl()?.url ?? null, clientVersion: hubVersion,
      // connected: machines whose Studio agents can use now; appsConnected: their apps (DEVICES_LIST_STATE_NOTES).
      connected: devices.filter((d) => d.studio === 'connected').length, appsConnected: devices.filter((d) => d.state === 'connected').length, total: devices.length,
      devices,
    };
  }

  /**
   * The OS process behind a listed Studio: the one the gateway launched, else the file it opened it with, else the one
   * process its place, file or window title points to. {pid} or {problem}.
   * @param {string} fullId @param {string} machine
   */
  async function studioProcess(fullId, machine) {
    const reach = deps.hostFor?.(machine);
    if (!reach) return { problem: `the gateway cannot list the Studios on '${machine}'` };
    if ('problem' in reach) return { problem: String(reach.problem.agentText ?? reach.problem.summary) };
    /** @type {{pid: number, file?: string|null, title?: string|null, placeId?: number|null}[]} */
    let procs;
    try { procs = (await reach.host.listStudioProcesses()) ?? []; } catch (e) { return { problem: `could not list the Studios on '${machine}': ${errorText(e)}` }; }
    const opened = deps.openedAs?.(fullId) ?? null;
    // Its launch's pid only while that process is still the launch's (processMatch.js, as close_studio asks).
    const launched = launchedProcess(procs, opened, now());
    if (launched) return { pid: launched.pid };
    let matches = opened?.place?.file ? procs.filter((p) => p.file && base(p.file) === base(opened.place.file) && !isPlayProcess(p)) : [];
    if (!matches.length) {
      const entry = deps.studios?.placeEntry(fullId) ?? null;
      const place = entry?.info || entry?.lastGood?.info || null;
      const listedName = deps.studios?.snapshot().find((s) => s.target_studio_id === fullId)?.name ?? null;
      const fromName = placeFromListedName(listedName);
      const titleName = listedName && !fromName.file ? listedName.replace(/\s*\(placeId:\s*\d+\)\s*$/i, '') : null;
      const identity = { target_studio_id: fullId, placeId: place?.placeId || fromName.placeId, file: fromName.file, names: [place?.name, entry?.reportedName, titleName] };
      matches = procs.filter((p) => claimsProcess(/** @type {*} */ (identity), /** @type {*} */ (p)));
    }
    if (matches.length === 1) return { pid: matches[0].pid };
    return { problem: matches.length ? `${matches.length} Studio processes on '${machine}' match it` : `no Studio process on '${machine}' matches it` };
  }

  /** Asks a machine's app for one screenshot. {result} or {error, fault} (fault: whose, src/core/fault.js). @param {string} machine @param {*} params */
  async function ask(machine, params) {
    const link = deps.devices;
    if (!router.backends.has(machine)) return { error: withNote(fill(DEVICES_NO_SUCH_DEVICE_TEXT, { machine }), SCREENSHOTS_APP_NEEDED_TEXT), fault: 'yours' };
    if (deps.hubCapture && machine === router.hub()) {
      try { return { result: await deps.hubCapture(params) }; } catch (e) { return { error: errorText(e), fault: 'gateway' }; }
    }
    const can = link.offers(machine, CAPTURE);
    if (!can.connected) return { error: withNote(fill(DEVICES_NO_APP_CONNECTED_TEXT, { machine }), SCREENSHOTS_APP_NEEDED_TEXT), fault: 'gateway' };
    if (!can.ok) return { error: withNote(can.problem, SCREENSHOTS_APP_NEEDED_TEXT), fault: 'user' };
    try { return { result: await link.call(machine, CAPTURE, params, { timeoutMs: SCREENSHOTS_TIMEOUT_MS }) }; } catch (e) { return { error: withNote(errorText(e), SCREENSHOTS_APP_NEEDED_TEXT), fault: 'gateway' }; }
  }

  /** @param {Record<string, *>} args @returns {Promise<ToolResult>} */
  async function screenshot(args) {
    if (!SCREENSHOTS_VIA_APP_ONLY) return json({ ok: false, error: 'screenshots outside the app are not built' }, true);
    /** @type {{machine: string, pid?: number, fullId?: string}} */
    let where;
    if (args.target_studio_id) {
      // A bad or unknown target is refused by the router's own check, naming its rule.
      const target = router.target(args.target_studio_id, 'machine_screenshot');
      const proc = await studioProcess(target.fullId, target.machine);
      if ('problem' in proc) return json({ ok: false, error: `could not find the Studio window for '${target.fullId}': ${proc.problem}` }, true);
      where = { machine: target.machine, pid: proc.pid, fullId: target.fullId };
    } else {
      const machine = String(args.machine ?? '').trim();
      if (!machine) return json({ ok: false, error: SCREENSHOTS_NEED_TARGET_TEXT, fault: 'yours' }, true);
      where = { machine };
    }
    const asked = await ask(where.machine, where.pid ? { pid: where.pid } : { display: true });
    if ('error' in asked) return json({ ok: false, machine: where.machine, error: asked.error, fault: asked.fault }, true);
    const shot = asked.result ?? {};
    if (!shot.ok) {
      const error = shot.code === 'screen_recording_permission' ? fill(SCREENSHOTS_VIA_APP_ONLY_TEXT, { machine: where.machine }) : String(shot.error || 'the app could not take the screenshot');
      return json({ ok: false, machine: where.machine, code: shot.code, error, fault: shot.code === 'screen_recording_permission' ? 'user' : 'gateway' }, true);
    }
    const mimeType = shot.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    const bytes = Buffer.from(String(shot.data || ''), 'base64');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${where.machine}-${new Date(now()).toISOString().replace(/[:.]/g, '-')}.${mimeType === 'image/jpeg' ? 'jpg' : 'png'}`);
    fs.writeFileSync(made(file), bytes);
    /** @type {Record<string, *>} */
    const info = {
      ok: true, machine: where.machine, target_studio_id: where.fullId, path: file, bytes: bytes.length, width: shot.width, height: shot.height,
      scale: shot.scale ?? (shot.window?.width && shot.width ? Math.round((shot.width / shot.window.width) * PIXELS) / PIXELS : undefined), window: shot.window || null,
    };
    for (const key of Object.keys(info)) if (info[key] === undefined) delete info[key];
    activity.event({ type: 'screenshot', machine: where.machine, message: `screenshot of ${where.fullId || `${where.machine}'s screen`}: ${shot.width}x${shot.height}` });
    return /** @type {*} */ ({ content: [{ type: 'image', data: bytes.toString('base64'), mimeType }, { type: 'text', text: JSON.stringify(info) }], structuredContent: info, isError: false });
  }

  const tools = [
    {
      name: 'list_devices',
      description: "List the gateway's machines (the target Studio ID prefixes): studio is the machine's Studio link (what agents use; 'connected' means its Studios work), state is its Roblox Agent Gateway app's link ('connected', 'disconnected', 'not_paired': only machine_screenshot and app info need the app), with a note when they disagree, plus route, tls (whether its app's link is encrypted with TLS), pinned (whether its app holds the hub's certificate pin; without one it uses Tailscale, not the LAN), client and app version, platform, capabilities and last system info. Each device also says what is wrong there and why: problems (worst first: key, text, cause, since, fix), studioAccount (the Roblox account Studio runs as, mcpServer on/off, why, error), routes (for a machine with an app: each route's state, reason, url, worked) and run_playtest's assetWarning and accountWarning. Read-only.",
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      readOnly: true,
      handler: async () => json(await list()),
    },
    {
      name: 'machine_screenshot',
      description: 'OS-level screenshot on a gateway machine (a Mac running the Roblox Agent Gateway app): a Studio\'s whole window, Studio panels, menus and dialogs included, or the whole screen. Use screen_capture for the 3D viewport alone; use this for what it cannot see. Returns the image and its path on the gateway machine. Never take screenshots over ssh (screencapture there fails and asks macOS about sshd).',
      get inputSchema() {
        return {
          type: 'object',
          properties: {
            target_studio_id: { type: 'string', description: 'Capture this Studio\'s window (machine-prefixed). Covered windows are fine; minimized ones are not.' },
            // v2 named 'agent' here; the example is a machine this gateway has (neutral-defaults: no machine names in code).
            machine: { type: 'string', description: `Instead of target_studio_id: capture that machine's main display, e.g. '${exampleMachine()}'.` },
          },
          additionalProperties: false,
        };
      },
      // It only looks: the picture is taken by the app there, nothing on the machine changes.
      readOnly: true,
      handler: async (/** @type {Record<string, *>} */ args) => screenshot(args ?? {}),
    },
  ];

  /** A machine to name in the schema's example: the first remote one, else the hub. */
  function exampleMachine() {
    const remote = [...router.backends.values()].find((b) => b.remote && b.enabled);
    return remote?.id ?? router.hubName?.() ?? 'machine';
  }

  return { name: 'devices', tools, list, screenshot };
}
