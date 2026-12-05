// @ts-check
// The screening engines by the value the settings screening.engine and
// screening.fallbackEngine hold (SCREENING_ENGINE_LABELS): one provider each,
// sharing the injected spawn and environment.
import { createClaudeProvider } from './claude.js';
import { createCodexProvider } from './codex.js';

/** @typedef {import('../screening.js').ScreeningProvider} ScreeningProvider */

/**
 * @param {{spawn?: *, env?: NodeJS.ProcessEnv, platform?: string, now?: () => number}} [deps]
 * @returns {Record<string, ScreeningProvider>}
 */
export function createScreeningProviders(deps = {}) {
  const shared = Object.fromEntries(Object.entries(deps).filter(([, value]) => value !== undefined));
  return { claude: createClaudeProvider(shared), codex: createCodexProvider(shared) };
}
