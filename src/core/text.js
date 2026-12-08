// @ts-check
// Small helpers for MCP tool results and rule texts with {placeholders}.

/**
 * @typedef {{type: string, text?: string, [k: string]: *}} Content
 * @typedef {{content: Content[], isError?: boolean, structuredContent?: *, [k: string]: *}} ToolResult
 */

/** @param {string} text @param {boolean} [isError] @returns {ToolResult} */
export const textResult = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });

/** All text parts of a tool result, joined. @param {*} result @returns {string} */
export const textOf = (result) => (result?.content ?? []).filter((/** @type {Content} */ c) => c.type === 'text').map((/** @type {Content} */ c) => c.text).join('\n');

/**
 * Fills {placeholders}; unknown ones are left as they are.
 * @param {string} text @param {Record<string, *>} vars
 */
export const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));

/** 'name' in single quotes, as v2 writes machine names to agents. @param {string} name */
export const quoted = (name) => `'${name}'`;

/** An error's message, or the thrown value as text. @param {unknown} e */
export const errorText = (e) => (e instanceof Error ? e.message : String(e));

/**
 * Cuts tokens out of text bound for a log or Activity: a window's #admin= / #device=, token= in a query, a Bearer
 * header. The app's desktop.log and the errors it sends, and the hub's record of those errors (an older app sends
 * them uncut). @param {string} text
 */
export const redactTokens = (text) => String(text)
  .replace(/((?:admin|device|token|rag_token)=)[^&\s#'"]+/gi, '$1[hidden]')
  .replace(/(Bearer\s+)[^\s'"]+/gi, '$1[hidden]');
