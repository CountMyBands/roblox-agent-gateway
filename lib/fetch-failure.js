// Node's fetch reports every network failure - DNS, refused, reset, TLS, a
// firewall - as a bare "fetch failed" (or "terminated" when the socket drops
// mid-body); the reason is only on error.cause, and with IPv4/IPv6 racing it
// can be an AggregateError holding one per address. fetchFailure() folds that
// reason into the message so the error is diagnosable from a tool result or a
// request card.

import path from "node:path";

const BARE_MESSAGES = new Set(["fetch failed", "terminated"]);
// connect() answering EACCES/EPERM is the OS refusing this program's socket,
// which in practice is a per-application firewall rule.
const REFUSED_BY_OS = new Set(["EACCES", "EPERM"]);

function causes(error) {
  const cause = error?.cause;
  if (!cause) return [];
  return Array.isArray(cause.errors) && cause.errors.length ? cause.errors : [cause];
}

export function fetchFailure(error, url, method = "GET") {
  if (!(error instanceof TypeError) || !BARE_MESSAGES.has(error.message)) return error;
  const inner = causes(error);
  const reasons = [...new Set(inner.map((cause) => cause?.message || cause?.code || String(cause)))];
  const codes = inner.map((cause) => cause?.code).filter(Boolean);
  let target = String(url);
  try {
    const parsed = new URL(url);
    target = `${parsed.host}${parsed.pathname}`;
  } catch {}
  let message = `${method} ${target} failed: ${reasons.join("; ") || `${error.message} (no cause given)`}`;
  if (codes.some((code) => REFUSED_BY_OS.has(code))) {
    message += ` - the operating system refused the connection for ${path.basename(process.execPath)}, so a firewall or security product (such as Bitdefender) is blocking this program; allow it in that firewall's application rules.`;
  }
  const wrapped = new Error(message, { cause: error.cause });
  if (codes[0]) wrapped.code = codes[0];
  return wrapped;
}

// fetch() that throws a fetchFailure() instead of a bare "fetch failed".
export async function fetchWithCause(url, init = {}) {
  try {
    return await fetch(url, init);
  } catch (error) {
    throw fetchFailure(error, url, init.method || "GET");
  }
}
