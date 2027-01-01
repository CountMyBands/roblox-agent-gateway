// @ts-check
// Which of its own files a dashboard page did not get. A page can load while its script or a stylesheet got an error
// answer: the window then stays blank or unstyled for good, and Electron reports nothing (app/shell.js asks this after
// each dashboard load).

/** @typedef {{file: string, status: number}} MissingFile  file: its path on the hub; status: the HTTP status, 0 when nothing arrived */

/**
 * Runs in the dashboard page (webContents.executeJavaScript) → MissingFile[]. Counted: the scripts and stylesheets
 * index.html names, and, while the page has not started (its sidebar is empty), any script they import. A view's script
 * that fails later is the dashboard's own to show and retry (dashboard/app.js), so it never counts once the page runs.
 */
export const MISSING_FILES_SCRIPT = `(() => {
  const failed = (status) => status === 0 || status >= 400; // not-a-rule: no answer, or an HTTP error
  const named = new Set([...document.querySelectorAll('script[src], link[rel="stylesheet"]')].map((el) => el.src || el.href));
  const started = document.getElementById('nav')?.childElementCount !== 0;
  return performance.getEntriesByType('resource')
    .filter((r) => failed(r.responseStatus) && (named.has(r.name) || (!started && r.initiatorType === 'script')))
    .map((r) => ({ file: new URL(r.name).pathname, status: r.responseStatus }));
})()`;

/** Why the page is not whole, for desktop.log. @param {MissingFile[]} missing */
export const missingFilesLine = (missing) => missing.map(({ file, status }) => (status ? `${file} answered HTTP ${status}` : `${file} didn't arrive`)).join(', ');
