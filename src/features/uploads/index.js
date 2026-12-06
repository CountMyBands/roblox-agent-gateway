// @ts-check
// Uploads, screening and accounts: every tool that makes something permanent
// on Roblox (upload_*, update_*, upload_animations), the approval queue they
// wait in, the AI screening of their artwork, and the Roblox accounts that
// sign them. The dashboard's approve/decline/list API is `feature.api`
// (README.md). v2: lib/assets/*, server.js toolUploadAnimations().
import { createUploadService } from './service.js';
import { createOpenCloudInvoke } from './openCloud.js';

/**
 * @param {{rules: import('../../rules/registry.js').Registry, activity: import('../../core/activity.js').Activity, router: *, machines?: *, dataDir: string, now?: () => number, deps?: Record<string, *>}} ctx
 */
export function createFeature(ctx) {
  const service = createUploadService({ rules: ctx.rules, activity: ctx.activity, router: ctx.router, dataDir: ctx.dataDir, now: ctx.now, deps: ctx.deps ?? {} });
  // open_cloud_invoke, wrapped: the upload gate; the rest always signs with Studio's sign-in.
  const openCloud = createOpenCloudInvoke({ activity: ctx.activity });
  return {
    name: 'uploads',
    tools: [...service.tools, openCloud.tool],
    /** open_cloud_invoke, wrapped (the upload gate). */
    openCloud,
    /** For the dashboard: list, approve, decline, file previews, accounts (README.md). */
    api: service.api,
    /** For tests and the integrator: the queue, accounts, settled() etc. */
    service,
    start() { service.start(); },
    stop() { service.stop(); },
  };
}
