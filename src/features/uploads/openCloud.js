// @ts-check
// open_cloud_invoke, wrapped (Studio's own tool, same name and schema):
//   - Calls the approval-queued upload tools cover (files; creating or
//     changing assets, developer products, game passes, badges; place
//     versions) are refused, naming the gateway tool to use
//     (UPLOADS_OPEN_CLOUD_GATED).
//   - Everything else goes to Studio and signs with Studio's sign-in
//     (UPLOADS_OPEN_CLOUD_SIGNED_BY): the gateway never signs it with a key
//     (the Generic Open Cloud slot is gone, the user 2026-12-06).
//   - Every call that changes something (or fails) is one Activity entry
//     (method, endpoint, outcome, who signed), never its body.
import { fill } from '../../core/text.js';
import { UPLOADS_OPEN_CLOUD_GATED, UPLOADS_OPEN_CLOUD_GATED_TEXT, UPLOADS_OPEN_CLOUD_SIGNED_BY, UPLOADS_OPEN_CLOUD_TOOL_FOR_ASSET_TYPE } from '../../constants/uploads.js';

/**
 * @typedef {{content: {type: string, text?: string}[], isError?: boolean}} ToolResult
 */

const NAME = 'open_cloud_invoke';
const text = (/** @type {string} */ t, isError = false) => ({ content: [{ type: 'text', text: t }], isError });

/**
 * The refusal for a call the upload tools cover, or null when it may go.
 * @param {Record<string, *>} args @returns {string|null}
 */
export function gatedRefusal(args) {
  const method = String(args.method ?? '').toUpperCase();
  const path = String(args.endpoint ?? '').split('?')[0];
  const files = Array.isArray(args.files) && args.files.length > 0;
  const type = assetTypeOf(args.body);
  const uploadTool = (/** @type {Record<string, string>} */ (UPLOADS_OPEN_CLOUD_TOOL_FOR_ASSET_TYPE))[type ?? ''] ?? null;
  const anyUpload = 'upload_images, upload_audios, upload_videos, upload_models, upload_meshes or upload_animations';
  if (files) {
    return fill(UPLOADS_OPEN_CLOUD_GATED_TEXT, { what: 'upload files', use: `Use ${uploadTool ?? anyUpload} instead; it waits for the user's approval.` });
  }
  for (const g of UPLOADS_OPEN_CLOUD_GATED) {
    if (!g.methods.includes(method) || !new RegExp(g.path, 'i').test(path)) continue;
    const verb = method === 'POST' ? 'create' : 'change';
    const what = `${verb} ${g.family === 'asset updates' ? 'an existing asset' : g.family === 'place versions' ? 'a place version (publish)' : g.family}`;
    const use = g.tool === 'by-asset-type' ? `Use ${uploadTool ?? anyUpload} instead; it waits for the user's approval.`
      : g.tool === 'none' ? 'The gateway has no tool for that; ask the user to do it.'
        : `Use ${g.tool} instead; it waits for the user's approval.`;
    return fill(UPLOADS_OPEN_CLOUD_GATED_TEXT, { what, use });
  }
  return null;
}

/** The Assets API assetType in a body (JSON string or object, with or without its "request" field). @param {*} body */
function assetTypeOf(body) {
  let value = body;
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { return null; } }
  const t = value?.request?.assetType ?? value?.assetType;
  return typeof t === 'string' ? t : null;
}

/**
 * @param {{activity: import('../../core/activity.js').Activity}} o
 */
export function createOpenCloudInvoke({ activity }) {
  /** One Activity line for a call that changes something (or failed); never a body. */
  const note = (/** @type {string} */ method, /** @type {string} */ path, /** @type {string} */ outcome, /** @type {string|undefined} */ studio) => {
    if (method === 'GET' && !/refused|failed/.test(outcome)) return;
    activity.event({ type: 'open-cloud', ...(studio ? { studio } : {}), message: `open_cloud_invoke ${method} ${path}: ${outcome} (${UPLOADS_OPEN_CLOUD_SIGNED_BY})` });
  };

  /** @param {Record<string, *>} args @param {{forward?: (name: string, args: Record<string, *>) => Promise<ToolResult>}} [callCtx] @returns {Promise<ToolResult>} */
  async function handler(args = {}, callCtx = {}) {
    const method = String(args.method ?? '').toUpperCase();
    const path = String(args.endpoint ?? '').split('?')[0];
    const studio = typeof args.target_studio_id === 'string' ? args.target_studio_id : undefined;
    const refused = gatedRefusal(args);
    if (refused) {
      activity.decide({ constant: 'uploads.UPLOADS_OPEN_CLOUD_GATED', action: 'refuse', ...(studio ? { studio } : {}), summary: `Refused open_cloud_invoke ${method} ${path}: the upload tools and their approval cover it`, agentText: refused, detail: { method, path } });
      return text(refused, true);
    }
    if (!callCtx.forward) return text('open_cloud_invoke is not wired: no Studio to send it through.', true);
    const result = await callCtx.forward(NAME, args);
    note(method, path, result?.isError ? 'failed' : 'sent', studio);
    return result;
  }

  return {
    /** The tool, extending Studio's open_cloud_invoke (same schema; the description says what is refused). */
    tool: {
      name: NAME,
      extendsStudioTool: true,
      readOnly: false,
      /** @param {*} studioTool */
      describe: (studioTool) => {
        const base = studioTool ? structuredClone(studioTool) : { name: NAME, description: 'Sends a request to a Roblox Open Cloud API.', inputSchema: { type: 'object', properties: { method: { type: 'string' }, endpoint: { type: 'string' }, body: { type: 'string' }, scopes: { type: 'array', items: { type: 'string' } } }, required: ['method', 'endpoint'] } };
        return { ...base, description: `${base.description || ''}
On this gateway: uploads and creating or changing assets, developer products, game passes, badges or place versions are refused here; use the gateway's upload_*/update_* tools, which wait for the user's approval. Every other call runs with Studio's sign-in.`.trim() };
      },
      get description() { return this.describe(undefined).description; },
      get inputSchema() { return this.describe(undefined).inputSchema; },
      handler,
    },
  };
}
