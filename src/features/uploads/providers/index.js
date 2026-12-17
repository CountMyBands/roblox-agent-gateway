// @ts-check
// The screening engines by the value the settings screening.engine and
// screening.fallbackEngine hold (SCREENING_ENGINE_LABELS): one provider each,
// sharing the injected spawn and environment. codexEndpoint and claudeEndpoint
// read screening.codexEndpoint / screening.claudeEndpoint and the stored key
// before each screening.
import { createClaudeProvider } from './claude.js';
import { createCodexProvider } from './codex.js';

/** @typedef {import('../screening.js').ScreeningProvider} ScreeningProvider */

/**
 * @param {{spawn?: *, env?: NodeJS.ProcessEnv, platform?: string, now?: () => number, codexEndpoint?: () => Promise<{url: string, key: string|null}|null>, claudeEndpoint?: () => Promise<{url: string, key: string|null}|null>}} [deps]
 * @returns {Record<string, ScreeningProvider>}
 */
export function createScreeningProviders({ codexEndpoint, claudeEndpoint, ...deps } = {}) {
  const shared = Object.fromEntries(Object.entries(deps).filter(([, value]) => value !== undefined));
  return {
    claude: createClaudeProvider({ ...shared, ...(claudeEndpoint ? { endpoint: claudeEndpoint } : {}) }),
    codex: createCodexProvider({ ...shared, ...(codexEndpoint ? { endpoint: codexEndpoint } : {}) }),
  };
}
