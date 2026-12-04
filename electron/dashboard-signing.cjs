// The dashboard window's requests carry the gateway's per-launch token
// (lib/dashboard-auth.js). It is added on the way out, only to the gateway's
// own address, so the page's scripts never see it and no other site gets it.

const DASHBOARD_HEADER = "X-RAG-Dashboard";

// session: an Electron session; origin(): the gateway's address the window
// loads; token(): the token, or null while this app's gateway is not serving.
function signDashboardRequests(session, { origin, token }) {
  session.webRequest.onBeforeSendHeaders({ urls: ["*://*/*"] }, (details, callback) => {
    const value = token();
    if (value && details.url.startsWith(`${origin()}/`)) details.requestHeaders[DASHBOARD_HEADER] = value;
    callback({ requestHeaders: details.requestHeaders });
  });
}

module.exports = { DASHBOARD_HEADER, signDashboardRequests };
