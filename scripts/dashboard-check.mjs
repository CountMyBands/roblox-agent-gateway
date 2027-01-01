// Whether a gateway's dashboard loads: its page, and the first script and stylesheet the page names. Asked once each.
// For npm run update, of the new build beside the live one (smoke-start.mjs) and of the app it started: /api/status
// answered while every dashboard file was "not found" (2027-01-01), and the update said "up".

/** How long one file may take before it counts as not loading. Long: a gateway that just started on a busy PC took over 2 s to answer. */
const ANSWER_TIMEOUT_MS = 30_000;

/**
 * @param {string} origin the gateway's address, e.g. http://127.0.0.1:4747
 * @returns {Promise<string|null>} why the dashboard does not load, in one line; null when it does
 */
export async function dashboardProblem(origin) {
  let asked = '/';
  /** @param {string} at @param {RegExp} type @returns {Promise<string>} */
  const read = async (at, type) => {
    asked = at;
    const res = await fetch(new URL(at, origin), { signal: AbortSignal.timeout(ANSWER_TIMEOUT_MS) });
    const text = await res.text();
    if (!res.ok) throw new Error(`answered ${res.status}`);
    if (!type.test(res.headers.get('content-type') ?? '') || !text) throw new Error(`gave no such file (${res.headers.get('content-type') ?? 'no type'}, ${text.length} characters)`);
    return text;
  };
  try {
    const page = await read('/', /^text\/html/);
    const script = /<script\b[^>]*\ssrc="([^"]+)"/.exec(page)?.[1];
    const style = /<link\b[^>]*\srel="stylesheet"[^>]*\shref="([^"]+)"/.exec(page)?.[1];
    if (!script || !style) throw new Error('is not the dashboard (it names no script or no stylesheet)');
    await read(new URL(script, origin).pathname, /javascript/);
    await read(new URL(style, origin).pathname, /^text\/css/);
    return null;
  } catch (error) {
    return `GET ${asked} ${error instanceof Error ? error.message : error}`;
  }
}
