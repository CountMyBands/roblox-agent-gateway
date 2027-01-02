// @ts-check
// Fixed values for screening: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/screening.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

/**
 * The Codex screening program.
 *
 * Why: The OpenAI Codex CLI (`codex exec`), run under the user's own Codex login, when the setting screening.engine (or screening.fallbackEngine) is Codex; Claude Code runs SCREENING_CLAUDE_COMMAND instead.
 * v2: lib/assets/review.js:25,272-289 (assets.review.command; v2 screened only through Codex)
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule screening.command.
 */
export const SCREENING_COMMAND = 'codex';

/**
 * The screening engines, by the value the settings screening.engine and screening.fallbackEngine hold, with the name people see.
 *
 * Why: A person screens with the AI command-line program they already have and are signed in to; these are the two the gateway knows how to run without tools.
 * v2: none (v2 had only Codex; the user, 2026-12-04: "Make sure they can use claude code or codex")
 */
export const SCREENING_ENGINE_LABELS = Object.freeze({ claude: 'Claude Code', codex: 'Codex' });

/**
 * Models offered in the Settings dropdown for screening.model and screening.fallbackModel, by engine. Only suggestions: the box still takes any model name, and empty ("Engine default") uses the engine's own default.
 *
 * Why: So nobody has to type or remember a model id (the user, 2026-12-04). Update this list when an engine ships new models; it is the only place it lives. Newest public models only, no one's own picks: a saved name that isn't listed (the user's imported v2 models) still shows in the dropdown, selected.
 * v2: none (v2 had a free text box)
 */
export const SCREENING_MODEL_SUGGESTIONS = Object.freeze({
  codex: Object.freeze(['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6.1-terra']),
  claude: Object.freeze(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2']),
});

/**
 * The model each screening engine judges with while its model setting (screening.model, screening.fallbackModel) is empty; the Settings dropdown names it as "<model> (default)".
 *
 * Why: the user (2026-12-04) wants the dropdown to name the model rather than say "Codex default", and Haiku by default for Claude Code. Codex runs with the user's own config not loaded, so its default is named here too: the newest model in SCREENING_MODEL_SUGGESTIONS.
 * v2: none (v2 left -m out, so Codex used its built-in default)
 */
export const SCREENING_ENGINE_DEFAULT_MODEL = Object.freeze({ codex: 'gpt-6.2-sol', claude: 'claude-haiku-5-5' });

/**
 * What a person and the Activity feed are told when the chosen screening engine's program is not installed; {placeholders} are filled in at runtime.
 *
 * Why: A missing program must hold the request for a person with a reason that names the setting, never pass it silently. The wording keeps "Could not run '...':" and "not found on PATH" so it stays a local failure (SCREENING_LOCAL_FAILURE_PATTERN): no fallback hides a wrong setting.
 * v2: lib/assets/review.js:381 (v2 said only "Could not run 'codex': not found on PATH")
 */
export const SCREENING_ENGINE_MISSING_TEXT = "Could not run '{command}': not found on PATH. {engine} is the screening engine chosen in Settings (search for screening) ({setting}); install it there or choose another engine. A person decides this request.";

/**
 * Where to look for Codex off PATH.
 *
 * Why: Windows will not spawn the .cmd shim on PATH, so the real executable is found in its install folder.
 * v2: lib/assets/review.js:173-175,195-207
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule screening.codexPaths.
 */
export const SCREENING_CODEX_PATHS = Object.freeze(['%LOCALAPPDATA%\\OpenAI\\Codex\\bin\\codex.exe']);

/**
 * When to use the fallback engine and model (screening.fallbackEngine, screening.fallbackModel).
 *
 * Why: Every failure except local ones (program not found, timeout, no prompt) falls back, since quota errors cannot be listed.
 * v2: lib/assets/review.js:48-57
 * Was the fixed rule screening.fallbackOn.
 */
export const SCREENING_FALLBACK_ON = 'nonLocalFailures';

/**
 * Allowed model names.
 *
 * Why: The model name reaches a command line that can pass through cmd.exe, so only plain identifier characters are let in.
 * v2: lib/assets/review.js:35-41
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule screening.modelNamePattern.
 */
export const SCREENING_MODEL_NAME_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._:\\/-]{0,79}$';

/**
 * Screening call timeout (ms).
 *
 * Why: A hung screening program is killed after this; the request then waits for a human.
 * v2: lib/assets/review.js:32,46,358-362; lib/assets/service.js:1538-1543 (assets.review.timeoutMs)
 * Was the fixed rule screening.timeoutMs.
 */
export const SCREENING_TIMEOUT_MS = 600_000;

/**
 * Refuse to screen without instructions.
 *
 * Why: Screening with no instructions or no standards would produce a confident verdict from nothing.
 * v2: lib/assets/review.js:157-165
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Agents are told: SCREENING_REQUIRE_PROMPT_TEXT.
 * Was the fixed rule screening.requirePrompt.
 */
export const SCREENING_REQUIRE_PROMPT = true;

/**
 * What agents are told when SCREENING_REQUIRE_PROMPT acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule screening.requirePrompt.
 */
export const SCREENING_REQUIRE_PROMPT_TEXT = 'No screening instructions at {path}. Choose the default prompt or a readable prompt file in Settings (search for screening) (screening.promptFile).';

/**
 * Send titles and descriptions too.
 *
 * Why: Only images are judged: the agent wrote the text, the approver can read it, and judging it produced noise.
 * v2: lib/assets/review.js:1-4; reference/screening-prompt.md:8-10
 * Was the fixed rule screening.includeText.
 * Doc-only: false is the only value: src/features/uploads/screening.js sends images only.
 */
export const SCREENING_INCLUDE_TEXT = false;

/**
 * Images per screening call.
 *
 * Why: Larger batches are split into several calls so that every image is still seen.
 * v2: lib/assets/review.js:218,452-460
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule screening.maxImagesPerCall.
 */
export const SCREENING_MAX_IMAGES_PER_CALL = 12;

/**
 * Screening calls at once.
 *
 * Why: Calls for one request run one after another to spare the usage limit.
 * v2: lib/assets/review.js:460
 * Was the fixed rule screening.parallelCalls.
 * Doc-only: 1 is the only value: src/features/uploads/screening.js runs a request's calls one after another.
 */
export const SCREENING_PARALLEL_CALLS = 1;

/**
 * Image types the model can be shown.
 *
 * Why: Other images (BMP, TGA) are never screened, so a request carrying one always goes to a human.
 * v2: lib/assets/review.js:217
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule screening.viewableExtensions.
 */
export const SCREENING_VIEWABLE_EXTENSIONS = Object.freeze(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

/**
 * The worst verdict decides.
 *
 * Why: Across calls and images, clear < caution < violation, and the worst one is the request's verdict.
 * v2: lib/assets/review.js:392-393,427
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the fixed rule screening.worstVerdictWins.
 * Doc-only: always: src/features/uploads/screening.js merges the verdicts worst-first.
 */
export const SCREENING_WORST_VERDICT_WINS = true;

/**
 * Ignore per-image verdicts that do not add up.
 *
 * Why: If image numbers are missing or doubled, the request is judged as one batch, which never loosens anything.
 * v2: lib/assets/review.js:395-411
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the fixed rule screening.distrustInconsistentVerdicts.
 */
export const SCREENING_DISTRUST_INCONSISTENT_VERDICTS = true;

/**
 * Backdrop grey behind light art.
 *
 * Why: Transparent PNGs are shown to the model over a contrasting grey so white art does not look empty (the upload uses the original).
 * v2: lib/assets/review.js:291-304
 * Learned from: 2026-12-04
 * Was the fixed rule screening.backdrop.behindLight.
 */
export const SCREENING_BACKDROP_BEHIND_LIGHT = 80;

/**
 * Backdrop grey behind dark art.
 *
 * Why: The lighter grey keeps dark art on a transparent background visible to the model.
 * v2: lib/assets/review.js:298
 * Was the fixed rule screening.backdrop.behindDark.
 */
export const SCREENING_BACKDROP_BEHIND_DARK = 176;

/**
 * Look-only instruction.
 *
 * Why: Added after the editable prompt so editing it can never drop it; the model once tried to decode images with a shell.
 * v2: lib/assets/review.js:152-155,167
 * Learned from: 2026-12-04, ab8e633
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the fixed rule screening.prompt.lookOnly.
 */
export const SCREENING_PROMPT_LOOK_ONLY = 'HOW TO LOOK. Judge only by looking at the attached images. You have no tools for this and need none: do not run commands, open or read files, or try to decode an image yourself. Where an image has transparent areas, it is shown over a plain grey backdrop chosen to contrast with the artwork, so white or light artwork stays visible. The backdrop is not part of the artwork.';

/**
 * Note when nothing is attached.
 *
 * Why: Keeps the answer well-formed for a call that carries no image.
 * v2: lib/assets/review.js:146
 * Was the fixed rule screening.prompt.noImages.
 */
export const SCREENING_PROMPT_NO_IMAGES = "No images were attached. There is nothing to judge; answer 'clear' with an empty concerns list.";

/**
 * Saved Community Standards.
 *
 * Why: The model judges against a saved copy of the standards, fed in verbatim; it goes stale when Roblox changes them.
 * v2: lib/assets/review.js:112,136; reference/community-standards.md
 * The path is relative to v3's own folder: v3 ships its own copy (v3/reference/, copied from v2's on 2026-12-04, parity P7), so it is there before the cut-over and, after v3 moves up to the repo root, at the root's reference/.
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule screening.standards.file.
 */
export const SCREENING_STANDARDS_FILE = 'reference/community-standards.md';

/**
 * Bundled default screening prompt file, used when screening.promptFile is SCREENING_PROMPT_DEFAULT ('default').
 *
 * Why: Keeps the default screening instructions as a readable file beside reference/community-standards.md so the default prompt is selected and readable out of the box, while users can point screening.promptFile at their own file (the user, 2026-12-18).
 * v2: reference/screening-prompt.md; lib/assets/review.js:113,137,157-168
 * Platform fact (Studio, Roblox or the OS).
 */
export const SCREENING_PROMPT_FILE = 'reference/screening-prompt.md';

/**
 * The screening.promptFile value that selects the gateway's bundled default prompt (SCREENING_PROMPT_FILE).
 *
 * Why: The default prompt is on by default, and screening always requires a prompt to be selected and readable (empty is refused; the user, 2026-12-18).
 * v2: none
 */
export const SCREENING_PROMPT_DEFAULT = 'default';

/**
 * What a screening.promptFile value must look like: 'default', or a full path to a file (from a drive, / or ~/).
 *
 * Why: A relative path would follow the gateway's working folder, and an empty value would leave no screening prompt selected (the user, 2026-12-18).
 * v2: none
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 */
export const SCREENING_PROMPT_FILE_PATTERN = '^(?:default|~[\\\\/].+|[\\\\/].+|[A-Za-z]:[\\\\/].+)$';

/**
 * What Settings says when screening.promptFile is neither 'default' nor a full file path.
 *
 * Why: Refuses relative or malformed paths when saved, in plain words.
 * v2: none
 */
export const SCREENING_PROMPT_FILE_PATTERN_TEXT = "must be 'default' or a full path to a readable prompt file (e.g. C:\\Prompts\\screening.md or ~/screening-prompt.md)";

/**
 * What Settings says when screening.promptFile is left empty.
 *
 * Why: Screening always requires a prompt to be selected and readable (the user, 2026-12-18).
 * v2: none
 */
export const SCREENING_PROMPT_FILE_REQUIRED_TEXT = "a screening prompt must be selected ('default' or a full path to a readable prompt file)";

/**
 * Where the standards come from.
 *
 * Why: The page the saved copy was taken from, for refreshing it.
 * v2: reference/community-standards.md:1
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule screening.standards.sourceUrl.
 * Doc-only: where the saved copy of the standards came from, for a person refreshing it.
 */
export const SCREENING_STANDARDS_SOURCE_URL = 'https://about.roblox.com/community-standards';

/**
 * Answer format.
 *
 * Why: A fixed JSON shape (verdict, summary, worst case, concerns, one verdict per image) so verdicts are parseable whatever the prompt says.
 * v2: lib/assets/review.js:59-106
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule screening.outputSchema.
 */
export const SCREENING_OUTPUT_SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    verdict: {
      type: 'string',
      enum: ['clear', 'caution', 'violation'],
      description: 'clear = nothing of concern in any image; caution = plausibly risky or needs a human judgement call; violation = at least one image would breach the standards.',
    },
    summary: { type: 'string', description: 'One or two sentences a human can act on.' },
    worstCase: {
      type: 'string',
      description: "The most damaging way a Roblox moderator, or a bad actor, could read any of these images - including what every letter group, number or shape in them could be taken to mean. Say 'none found' only after genuinely looking.",
    },
    concerns: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          image: { type: 'string', description: 'Which attached image this is about, as it was labelled in the prompt (number and file name).' },
          area: { type: 'string', description: 'The standard this falls under, named as it is named in the standards supplied with the prompt.' },
          detail: { type: 'string', description: 'What specifically in that image raises it.' },
          severity: { type: 'string', enum: ['low', 'medium', 'high'] },
        },
        required: ['image', 'area', 'detail', 'severity'],
        additionalProperties: false,
      },
    },
    images: {
      type: 'array',
      description: "Exactly one entry for EVERY attached image, judged on that image alone. An image flagged 'violation' here is left out of the upload while the others go ahead, so flag only the images that are themselves the problem.",
      items: {
        type: 'object',
        properties: {
          image: { type: 'integer', description: "The image's number as labelled in the prompt (Image 1 is 1)." },
          verdict: { type: 'string', enum: ['clear', 'caution', 'violation'], description: "This image's own verdict, graded exactly like the overall one." },
          reason: { type: 'string', description: "For caution or violation: a short clause saying what in this image decided it, e.g. 'depicts a Molotov cocktail'. Empty when clear." },
        },
        required: ['image', 'verdict', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['verdict', 'summary', 'worstCase', 'concerns', 'images'],
  additionalProperties: false,
}, null, 2);

/**
 * Codex sandbox flags.
 *
 * Why: No session is kept and nothing can be written; it runs in an empty scratch folder.
 * v2: lib/assets/review.js:272-289
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule screening.codex.sandboxArgs.
 */
export const SCREENING_CODEX_SANDBOX_ARGS = Object.freeze(['exec', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only', '--color', 'never']);

/**
 * Codex features switched off.
 *
 * Why: A screening only looks at pictures, so it gets no shell, no MCP servers and no plugins; a shell once decoded images and the antivirus killed it.
 * v2: lib/assets/review.js:255-270
 * Learned from: 2026-12-04, ab8e633
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule screening.codex.noToolsArgs.
 */
export const SCREENING_CODEX_NO_TOOLS_ARGS = Object.freeze([
  '--ignore-user-config', '--ignore-rules',
  ...['shell_tool', 'unified_exec', 'shell_snapshot', 'code_mode_host', 'hooks', 'multi_agent',
    'apps', 'plugins', 'browser_use', 'computer_use', 'image_generation', 'goals'].flatMap((f) => ['--disable', f]),
  '-c', 'web_search=disabled',
]);

/**
 * Environment removed for Codex.
 *
 * Why: Electron's variables would turn a Node-based CLI into a bare Node process.
 * v2: lib/assets/review.js:244-253
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule screening.codex.strippedEnv.
 */
export const SCREENING_CODEX_STRIPPED_ENV = Object.freeze(['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'NODE_OPTIONS', 'CODEX_CLI_PATH', 'RAG_SCREENING_ENDPOINT_KEY']);

/**
 * How Codex reaches a custom endpoint (the setting screening.codexEndpoint): the id, name and wire protocol of the model provider the
 * gateway gives Codex with -c model_providers.<id>.* (Codex's own way to add one; the user's Codex config is not loaded, so it is given
 * on every run), and the environment variable that carries the endpoint's API key to Codex (model_providers.<id>.env_key).
 *
 * Why: the user (2026-12-17): "let Codex use a custom endpoint ... If it's not defined, then it should just use the Codex default". An
 * OpenAI-compatible proxy (e.g. CLIProxyAPI) speaks the Responses API, which Codex uses for every OpenAI model. The key goes in the
 * environment, never on the command line (where other programs can read it), and is removed from the gateway's own environment first
 * (SCREENING_CODEX_STRIPPED_ENV) so only the stored key reaches Codex.
 * v2: none
 * Learned from: 2026-12-17, the user
 */
export const SCREENING_CODEX_ENDPOINT = Object.freeze({
  providerId: 'rag_screening',
  providerName: 'screening-endpoint',
  wireApi: 'responses',
  keyEnv: 'RAG_SCREENING_ENDPOINT_KEY',
});

/**
 * Where each screening engine's custom endpoint key is kept (screening.codexEndpoint, screening.claudeEndpoint), by engine: the gateway's
 * secret store (the OS keychain), set and removed only on the Keys page.
 *
 * Why: a key is a secret, and settings are read by agents (settings_get) and shown in Settings; the Keys page is the one home for secrets
 * and never shows a value back (ACCOUNTS_SECRETS_NEVER_SHOWN). One key per engine: an OpenAI-style and an Anthropic-style endpoint are
 * often different services.
 * v2: none
 * Learned from: 2026-12-17, the user ("do claude code too")
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 */
export const SCREENING_ENDPOINT_KEY_SECRETS = Object.freeze({ codex: 'screening:codexEndpointKey', claude: 'screening:claudeEndpointKey' });

/**
 * What a screening.codexEndpoint or screening.claudeEndpoint value must look like: an http(s) address with no spaces, quotes or characters
 * cmd.exe would act on (SCREENING_CMD_UNSAFE_PATTERN), as a regular expression.
 *
 * Why: Codex's address goes on its command line (-c model_providers.<id>.base_url=...), Claude Code's in its environment; anything else is
 * refused when it is saved.
 * v2: none
 */
export const SCREENING_ENDPOINT_PATTERN = '^https?://[^\\s"\'&|<>^%!]+$';

/**
 * What Settings says when screening.codexEndpoint is not an address it can use.
 *
 * Why: a wrong address must be refused when it is saved, in words that say what to type.
 * v2: none
 */
export const SCREENING_CODEX_ENDPOINT_PATTERN_TEXT = 'must be empty or an http(s) address such as https://proxy.example.com/v1 (no spaces, quotes or & | < > ^ % !)';

/**
 * What Settings says when screening.claudeEndpoint is not an address it can use.
 *
 * Why: as SCREENING_CODEX_ENDPOINT_PATTERN_TEXT; an Anthropic-style address has no /v1 (Claude Code adds /v1/messages itself).
 * v2: none
 */
export const SCREENING_CLAUDE_ENDPOINT_PATTERN_TEXT = 'must be empty or an http(s) address such as https://proxy.example.com (no spaces, quotes or & | < > ^ % !)';

// ------------------------------------------------- Claude Code (added 2026-12-04)

/**
 * The Claude Code screening program.
 *
 * Why: Claude Code's CLI (`claude -p`), run under the user's own Claude login, when the setting screening.engine (or screening.fallbackEngine) is Claude Code.
 * v2: none (v2 had only Codex)
 * Platform fact (Studio, Roblox or the OS).
 */
export const SCREENING_CLAUDE_COMMAND = 'claude';

/**
 * Where to look for Claude Code off PATH; %NAME% is an environment variable, and a path whose variable is unset is skipped.
 *
 * Why: Its native installer puts the program in ~/.local/bin, which a desktop app started from the Start menu or Finder often does not have on PATH; Homebrew and npm use the other two.
 * v2: none
 * Platform fact (Studio, Roblox or the OS).
 */
export const SCREENING_CLAUDE_PATHS = Object.freeze(['%USERPROFILE%\\.local\\bin\\claude.exe', '%HOME%/.local/bin/claude', '/opt/homebrew/bin/claude', '/usr/local/bin/claude']);

/**
 * Claude Code's flags: headless, nothing kept, no tools, nothing of the user's own setup.
 *
 * Why: A screening only looks at pictures. -p runs once and exits; the prompt and the images arrive as one stream-json message on stdin (images as image blocks, so no tool is needed to see them) and the answer leaves as stream-json (which needs --verbose with -p); --no-session-persistence keeps no session; --tools "" gives it no tool at all; --strict-mcp-config, --safe-mode and --restricted load no MCP server, plugin, hook, CLAUDE.md or settings file of the user's; --permission-mode dontAsk refuses anything that would ask. The screening model once tried to decode images with a shell (ab8e633).
 * v2: none (the Codex equivalent is SCREENING_CODEX_SANDBOX_ARGS + SCREENING_CODEX_NO_TOOLS_ARGS)
 * Learned from: 2026-12-04, ab8e633
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Platform fact (Studio, Roblox or the OS).
 */
export const SCREENING_CLAUDE_ARGS = Object.freeze([
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence',
  '--tools', '', '--strict-mcp-config', '--safe-mode', '--restricted', '--permission-mode', 'dontAsk', '--disable-slash-commands',
]);

/**
 * The screening.effort value as Claude Code's --effort takes it.
 *
 * Why: Claude Code has no 'minimal'; the lowest it takes is 'low'. The rest are the same words.
 * v2: none
 * Platform fact (Studio, Roblox or the OS).
 */
export const SCREENING_CLAUDE_EFFORTS = Object.freeze({ minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' });

/**
 * Image media types Claude Code is sent, by file extension.
 *
 * Why: Images reach Claude as base64 image blocks, which must name their type; these are the screened types (SCREENING_VIEWABLE_EXTENSIONS).
 * v2: none
 * Platform fact (Studio, Roblox or the OS).
 */
export const SCREENING_CLAUDE_MEDIA_TYPES = Object.freeze({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' });

/**
 * Largest image file sent to Claude Code (bytes).
 *
 * Why: The Claude API refuses an image over 5 MB once base64-encoded (3.75 MB of file). A larger one is not sent: that call fails with a reason, which falls back to the other engine when one is set (not a local failure) and otherwise leaves the request to a person.
 * v2: none
 * Platform fact (Studio, Roblox or the OS).
 */
export const SCREENING_CLAUDE_MAX_IMAGE_BYTES = 3_750_000;

/**
 * Characters of Claude Code's answer kept while it runs.
 *
 * Why: Only the last line (the result) matters; earlier stream lines are dropped once the answer grows past this, so a runaway answer cannot fill the gateway's memory.
 * v2: none
 */
export const SCREENING_CLAUDE_STDOUT_KEEP_CHARS = 1_000_000;

/**
 * Environment removed for Claude Code.
 *
 * Why: Electron's variables would turn a Node-based CLI into a bare Node process, and Claude Code's own session markers would make it act as if run inside another Claude Code session.
 * v2: none (the Codex equivalent is SCREENING_CODEX_STRIPPED_ENV)
 * Platform fact (Studio, Roblox or the OS).
 */
export const SCREENING_CLAUDE_STRIPPED_ENV = Object.freeze(['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'NODE_OPTIONS', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']);

/**
 * How Claude Code reaches a custom endpoint (the setting screening.claudeEndpoint): the environment variables Claude Code reads for an
 * Anthropic-compatible address and its key, and the ones removed from the gateway's own environment first so only the setting and the
 * stored key decide where screenings go and what they send.
 *
 * Why: the user (2026-12-17): "do claude code too", after Codex got screening.codexEndpoint. An Anthropic-compatible proxy (e.g.
 * CLIProxyAPI) takes Claude Code through ANTHROPIC_BASE_URL with ANTHROPIC_AUTH_TOKEN (Claude Code's own way; its settings files are not
 * loaded, so the environment is the way in). The key goes in the environment, never on the command line. With an address but no key
 * the screening is refused: Claude Code would otherwise send the user's own Claude sign-in to that address.
 * v2: none
 * Learned from: 2026-12-17, the user
 */
export const SCREENING_CLAUDE_ENDPOINT = Object.freeze({
  urlEnv: 'ANTHROPIC_BASE_URL',
  keyEnv: 'ANTHROPIC_AUTH_TOKEN',
  clearedEnv: Object.freeze(['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']),
});

/**
 * Characters that may not reach cmd.exe when a program is only an npm .cmd shim.
 *
 * Why: Windows runs a .cmd shim through cmd.exe, which would act on these (and on line breaks and other control characters) instead of passing them on; an argument holding one is refused before anything starts (install the program's own .exe instead). Nothing an agent names reaches that line: staged images are named by position only (bug hunt G1), and a model name must match SCREENING_MODEL_NAME_PATTERN.
 * v2: lib/assets/review.js:195-207 (v2 passed only plain model names through cmd.exe)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Platform fact (Studio, Roblox or the OS).
 */
export const SCREENING_CMD_UNSAFE_PATTERN = '[&|<>^%!\\x00-\\x1f]';

// ------------------------------------------------- added by the uploads feature (v3 build)

/**
 * Failures that are local and would fail the same on any model, as a regular expression.
 *
 * Why: Everything except these falls back to the reserve model (SCREENING_FALLBACK_ON), because the ways a service can say "no" cannot be listed.
 * v2: lib/assets/review.js:51 (LOCAL_FAILURE)
 */
export const SCREENING_LOCAL_FAILURE_PATTERN = "not found on PATH|timed out after|No screening instructions|No Community Standards|No screening prompt|Could not read (?:the default )?screening prompt|Screening prompt (?:file|path)|Could not run '[^']*':";

/**
 * Brightness from which artwork counts as light (0-255).
 *
 * Why: Light artwork gets the darker backdrop and dark artwork the lighter one; the midpoint splits them.
 * v2: lib/assets/review.js:302
 */
export const SCREENING_BACKDROP_LIGHT_FROM = 128;

/**
 * Deflate level of the backdrop copies shown to the model.
 *
 * Why: The copies are thrown away after the call, so speed matters more than size.
 * v2: lib/assets/review.js:316 (encode(..., { level: 1 }))
 */
export const SCREENING_COPY_DEFLATE_LEVEL = 1;

/**
 * Characters of the screening program's error output kept in a failure message.
 *
 * Why: The end of the program's output says why it failed; the rest is noise.
 * v2: lib/assets/review.js:381
 */
export const SCREENING_STDERR_TAIL_CHARS = 300;

/**
 * Kinds of request whose files are all images by construction.
 *
 * Why: For these, seeing every image means seeing every file, which is what an automatic approval needs (UPLOADS_AUTO_DECIDE_REQUIRE_FULL_COVERAGE).
 * v2: lib/assets/review.js:228
 */
export const SCREENING_IMAGE_KINDS = Object.freeze(['Images', 'Gamepasses', 'Gamepass edits', 'Products', 'Product edits', 'Badges']);

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * When screening fails.
 *
 * Why: A failed screening never declines anything or makes a request harder to approve; a person decides.
 * Same for everyone: a failed screening never declines anything; a person decides.
 * v2: lib/assets/service.js:1357-1362
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the rule screening.onError (a setting until 2026-12-04).
 * Doc-only: always: a failed screening leaves the request to a person (src/features/uploads/service.js).
 */
export const SCREENING_ON_ERROR = 'human';
