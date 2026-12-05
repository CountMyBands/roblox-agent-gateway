// @ts-check
// open_cloud_invoke, wrapped (Studio's own tool, same name and schema):
//   - Calls the approval-queued upload tools cover (files; creating or
//     changing assets, developer products, game passes, badges; place
//     versions) are refused, naming the gateway tool to use
//     (UPLOADS_OPEN_CLOUD_GATED). Always: with a key or with Studio's sign-in.
//   - With a key in the Keys tab's Generic Open Cloud slot, the gateway sends
//     the call itself, to apis.roblox.com only, signed with that key: the
//     scopes the agent names are checked against the key's last check first
//     (redone when older than UPLOADS_OPEN_CLOUD_RECHECK_AFTER_MS), never
//     falling back to Studio's sign-in. The key never leaves this process:
//     answers and Activity name only its label.
//   - With the slot empty, the call goes to Studio exactly as before.
//   - Every call that changes something is one Activity entry (method,
//     endpoint, status, who signed), never its body.
import { fill } from '../../core/text.js';
import {
  UPLOADS_OPEN_CLOUD_GATED, UPLOADS_OPEN_CLOUD_GATED_TEXT, UPLOADS_OPEN_CLOUD_MAX_BODY_CHARS, UPLOADS_OPEN_CLOUD_ORIGIN,
  UPLOADS_OPEN_CLOUD_RECHECK_AFTER_MS, UPLOADS_OPEN_CLOUD_REFUSE_MISSING_SCOPES, UPLOADS_OPEN_CLOUD_TIMEOUT_MS, UPLOADS_OPEN_CLOUD_TOOL_FOR_ASSET_TYPE,
} from '../../constants/uploads.js';

/**
 * @typedef {{content: {type: string, text?: string}[], isError?: boolean}} ToolResult
 * @typedef {{name: string, operations: string[]}} Scope
 * @typedef {{ok: boolean, at: string, scopes?: Scope[], error?: string}} KeyCheck
 * @typedef {{keyId: string, label: string, apiKey: string, scopes?: Scope[]|null, at?: string|null, check?: KeyCheck|null, held?: string}} GenericKey  its last check as check, or as scopes and at (null: never checked or failed); held: why it signs nothing (KEYS_HOLD_MODERATED)
 * @typedef {object} KeySource  the Keys tab (src/features/keys), bound late with useKeys()
 * @property {() => Promise<GenericKey|null>} genericKey  the Generic slot's key, or null (marks it used)
 * @property {(keyId: string) => Promise<KeyCheck|null>} [recheck]  asks Roblox again what the key may do
 */

const NAME = 'open_cloud_invoke';
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const KEY_REFUSED = [401, 403]; // not-a-rule: HTTP statuses for a key Roblox refused
const REDIRECT = [300, 400]; // not-a-rule: HTTP's redirect range
const HTTP_ERROR = 400; // not-a-rule: HTTP's first error status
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
 * The URL a key-signed call goes to, or an error: a path under
 * UPLOADS_OPEN_CLOUD_ORIGIN only.
 * @param {*} endpoint @returns {{url: URL}|{error: string}}
 */
export function endpointUrl(endpoint) {
  const e = String(endpoint ?? '');
  // eslint-disable-next-line no-control-regex
  if (!e.startsWith('/') || e.startsWith('//') || /[\\\s\u0000-\u001f]/.test(e) || e.includes('@')) {
    return { error: `endpoint must be a path under ${UPLOADS_OPEN_CLOUD_ORIGIN}, starting with a single '/' (got '${e.slice(0, 80)}').` };
  }
  const url = new URL(e, UPLOADS_OPEN_CLOUD_ORIGIN);
  if (url.origin !== UPLOADS_OPEN_CLOUD_ORIGIN) return { error: `endpoint must stay on ${UPLOADS_OPEN_CLOUD_ORIGIN}.` };
  return { url };
}

/** The scopes a key's check lacks, of those named ('universe:write'). @param {string[]} wanted @param {Scope[]} have */
export function missingScopes(wanted, have) {
  return wanted.filter((s) => {
    const [name, op] = String(s).split(':');
    const scope = have.find((h) => h.name === name);
    return !scope || (op ? !scope.operations.includes(op) : false);
  });
}

/**
 * @param {{activity: import('../../core/activity.js').Activity, now?: () => number, fetch?: typeof fetch}} o
 */
export function createOpenCloudInvoke({ activity, now = Date.now, fetch: doFetch = globalThis.fetch }) {
  /** @type {KeySource|null} */
  let keys = null;

  /** One Activity line for a call that changes something (or failed); never a body or a key. */
  const note = (/** @type {string} */ method, /** @type {string} */ path, /** @type {string} */ outcome, /** @type {string} */ by, /** @type {string|undefined} */ studio) => {
    if (method === 'GET' && !/refused|failed/.test(outcome)) return;
    activity.event({ type: 'open-cloud', ...(studio ? { studio } : {}), message: `open_cloud_invoke ${method} ${path}: ${outcome} (${by})` });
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
    const key = keys ? await keys.genericKey().catch(() => null) : null;
    // KEYS_HOLD_MODERATED: the Generic key's account is moderated: refused, never Studio's sign-in in its place.
    if (key?.held) {
      activity.decide({ constant: 'accounts.KEYS_HOLD_MODERATED', action: 'refuse', ...(studio ? { studio } : {}), summary: `Refused open_cloud_invoke ${method} ${path}: the Generic key '${key.label}' is held (its account is moderated)`, agentText: key.held, detail: { method, path } });
      return text(key.held, true);
    }
    if (!key) {
      if (!callCtx.forward) return text('open_cloud_invoke is not wired: no Studio to send it through.', true);
      const result = await callCtx.forward(NAME, args);
      note(method, path, result?.isError ? 'failed' : 'sent', "Studio's sign-in", studio);
      return result;
    }
    return viaKey(args, key, method, path, studio);
  }

  /** @param {Record<string, *>} args @param {GenericKey} key @param {string} method @param {string} path @param {string|undefined} studio */
  async function viaKey(args, key, method, path, studio) {
    const by = `Generic Open Cloud key '${key.label}'`;
    if (!METHODS.includes(method)) return text(`method must be one of ${METHODS.join(', ')}.`, true);
    const where = endpointUrl(args.endpoint);
    if ('error' in where) return text(where.error, true);
    const wanted = Array.isArray(args.scopes) ? args.scopes.map(String).filter(Boolean) : [];
    if (wanted.length) {
      /** @type {KeyCheck|null} */
      let check = key.check ?? (Array.isArray(key.scopes) && key.at ? { ok: true, at: key.at, scopes: key.scopes } : null);
      const stale = !check?.ok || !(Date.parse(check.at) > now() - UPLOADS_OPEN_CLOUD_RECHECK_AFTER_MS);
      if (stale && keys?.recheck) check = await keys.recheck(key.keyId).catch(() => check);
      if (check?.ok) {
        const missing = missingScopes(wanted, check.scopes ?? []);
        if (missing.length && UPLOADS_OPEN_CLOUD_REFUSE_MISSING_SCOPES) {
          const message = `The ${by} can't do ${missing.join(', ')}. Ask the user to add ${missing.length > 1 ? 'those permissions' : 'that permission'} to the key on create.roblox.com, or to put another key in the Keys tab's Generic Open Cloud slot. Not sent.`;
          activity.decide({ constant: 'uploads.UPLOADS_OPEN_CLOUD_REFUSE_MISSING_SCOPES', action: 'refuse', ...(studio ? { studio } : {}), summary: `Refused open_cloud_invoke ${method} ${path}: the Generic key '${key.label}' lacks ${missing.join(', ')}`, agentText: message, detail: { method, path, missing } });
          return text(message, true);
        }
      }
    }
    /** @type {Record<string, string>} */
    const headers = { 'x-api-key': key.apiKey, accept: 'application/json' };
    const hasBody = args.body !== undefined && args.body !== null && args.body !== '' && method !== 'GET' && method !== 'DELETE';
    if (hasBody) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await doFetch(where.url, {
        method, headers, ...(hasBody ? { body: typeof args.body === 'string' ? args.body : JSON.stringify(args.body) } : {}),
        redirect: 'manual', signal: AbortSignal.timeout(UPLOADS_OPEN_CLOUD_TIMEOUT_MS),
      });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      note(method, path, 'failed', by, studio);
      return text(`Could not reach Open Cloud (${why}); nothing came back. Signed with the ${by}.`, true);
    }
    let body = await res.text().catch(() => '');
    if (body.length > UPLOADS_OPEN_CLOUD_MAX_BODY_CHARS) body = `${body.slice(0, UPLOADS_OPEN_CLOUD_MAX_BODY_CHARS)}\n[cut at ${UPLOADS_OPEN_CLOUD_MAX_BODY_CHARS} characters]`;
    if (KEY_REFUSED.includes(res.status) && keys?.recheck) void keys.recheck(key.keyId).catch(() => {});
    note(method, path, `status ${res.status}`, by, studio);
    const redirected = res.status >= REDIRECT[0] && res.status < REDIRECT[1];
    return text(JSON.stringify({
      status: res.status, body,
      signed_with: by,
      ...(redirected ? { note: 'Open Cloud answered with a redirect; the gateway does not follow redirects with a key.' } : {}),
    }), res.status >= HTTP_ERROR);
  }

  return {
    /** The tool, extending Studio's open_cloud_invoke (same schema; the description says who signs). */
    tool: {
      name: NAME,
      extendsStudioTool: true,
      readOnly: false,
      /** @param {*} studioTool */
      describe: (studioTool) => {
        const base = studioTool ? structuredClone(studioTool) : { name: NAME, description: 'Sends a request to a Roblox Open Cloud API.', inputSchema: { type: 'object', properties: { method: { type: 'string' }, endpoint: { type: 'string' }, body: { type: 'string' }, scopes: { type: 'array', items: { type: 'string' } } }, required: ['method', 'endpoint'] } };
        return { ...base, description: `${base.description || ''}\nOn this gateway: uploads and creating or changing assets, developer products, game passes, badges or place versions are refused here; use the gateway's upload_*/update_* tools, which wait for the user's approval. When the user has set a Generic Open Cloud key, the gateway signs the call with it instead of the Assistant (the answer's signed_with says so); a scope the key lacks is refused, never sent another way.`.trim() };
      },
      get description() { return this.describe(undefined).description; },
      get inputSchema() { return this.describe(undefined).inputSchema; },
      handler,
    },
    /** Binds the Keys tab (created after uploads). @param {KeySource|null} source */
    useKeys(source) { keys = source; },
  };
}
