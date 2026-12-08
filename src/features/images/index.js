// @ts-check
// Images and recordings on the hub: every image a tool returns is saved and
// the result says where (saved.js), save_image copies one where the agent
// needs it, and video_capture recordings are copied from the Studio's machine
// to the hub when they stop (recordings.js).
// v2: lib/saved-images.js, lib/video-capture.js; server.js:3040 (save on every result).
import { createSavedImages } from './saved.js';
import { createRecordings, localCaptureHost } from './recordings.js';

/**
 * @typedef {import('../../rules/registry.js').Registry} Registry
 * @typedef {import('../../core/activity.js').Activity} Activity
 * @typedef {import('../../core/router.js').Router} Router
 * @typedef {import('./recordings.js').HostFor} HostFor
 *
 * @typedef {object} ImagesDeps
 * @property {HostFor} [captureHost]  reads a machine's capture folder; default: this PC's own folder for local machines, none for remote ones
 */

/**
 * @param {{rules: Registry, activity: Activity, router: Router, machines?: *, dataDir: string, now?: () => number, deps?: ImagesDeps}} ctx
 */
export function createFeature(ctx) {
  const { rules, activity, router, dataDir } = ctx;
  const deps = ctx.deps ?? {};
  const now = ctx.now ?? Date.now;
  const images = createSavedImages({ rules, activity, dataDir, now });

  /** @type {HostFor} */
  const hostFor = deps.captureHost ?? ((machine) => {
    const b = router?.backends?.get(machine);
    if (b && !b.remote) return { host: localCaptureHost() };
    return { problem: `the gateway cannot read files on '${machine}' yet` };
  });
  const recordings = createRecordings({ rules, activity, dataDir, hostFor, now, ...(deps.sleep ? { sleep: deps.sleep } : {}) });

  const tools = [
    {
      name: 'save_image',
      get description() {
        const days = rules.get('data.images.keepDays');
        return `Copy an image a tool returned (screen_capture, capture_plugin_gui, machine_screenshot, ...) to a file you name on the hub PC, e.g. an attachments folder or a repo's docs. Every image result already says where the gateway saved it (kept ${days} days); pass that path as source, or name the tool in from_tool (with target_studio_id to pick your own Studio's newest). Use this instead of any shell command to save or decode an image.`;
      },
      get inputSchema() {
        return {
          type: 'object',
          properties: {
            source: { type: 'string', description: 'The path from a tool result\'s "Image saved at" line (or machine_screenshot\'s path).' },
            from_tool: { type: 'string', description: "Instead of source: copy the newest image this tool returned, e.g. 'screen_capture'." },
            target_studio_id: { type: 'string', description: 'With from_tool: only images taken of this Studio (machine-prefixed). Use it, since other agents take screenshots too.' },
            destination: { type: 'string', description: `Absolute path on the hub PC to write, ending in .png or .jpg to match the image${images.folders() ? `, inside one of: ${images.folders()?.join(', ')} (the user sets these in Settings > Agents)` : ''}. Folders are created.` },
            overwrite: { type: 'boolean', description: 'Replace a file already at destination. Default false.' },
          },
          required: ['destination'],
          additionalProperties: false,
        };
      },
      readOnly: false,
      handler: async (/** @type {Record<string, *>} */ args) => images.saveImage(args ?? {}),
    },
  ];

  return {
    name: 'images',
    tools,
    start() { recordings.start(); },
    stop() { recordings.stop(); },
    /** Call on every tool result: saves its images and adds where. */
    save: images.save,
    images,
    recordings,
  };
}
