// The dashboard token of a gateway a test starts (lib/dashboard-auth.js): put
// DASHBOARD_ENV in its environment, and send DASHBOARD_HEADERS with the
// requests only the dashboard window may make.
export const DASHBOARD_TOKEN = "test-dashboard-token-0123456789abcdef";
export const DASHBOARD_ENV = { STUDIO_GATEWAY_DASHBOARD_TOKEN: DASHBOARD_TOKEN };
export const DASHBOARD_HEADERS = { "x-rag-dashboard": DASHBOARD_TOKEN };
