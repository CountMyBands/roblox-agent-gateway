// @ts-check
// Fixed values for screening: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/screening.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

/**
 * Screening program.
 *
 * Why: v2 screens only through the OpenAI Codex CLI (`codex exec`) under the user's own Codex login; a stranger may not have it.
 * v2: lib/assets/review.js:25,272-289 (assets.review.command)
 * Platform fact (Studio, Roblox or the OS).
 * Setup-specific: this is the user's own setup; give it a neutral value before strangers install.
 * Was the fixed rule screening.command.
 */
export const SCREENING_COMMAND = 'codex';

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
 * When to use the fallback model.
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
export const SCREENING_REQUIRE_PROMPT_TEXT = 'No screening instructions at {path}. Restore screening-prompt.md, or turn the pre-review off in the Assets settings.';

/**
 * Send titles and descriptions too.
 *
 * Why: Only images are judged: the agent wrote the text, the approver can read it, and judging it produced noise.
 * v2: lib/assets/review.js:1-4; reference/screening-prompt.md:8-10
 * Was the fixed rule screening.includeText.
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
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule screening.standards.file.
 */
export const SCREENING_STANDARDS_FILE = 'reference/community-standards.md';

/**
 * Where the standards come from.
 *
 * Why: The page the saved copy was taken from, for refreshing it.
 * v2: reference/community-standards.md:1
 * Platform fact (Studio, Roblox or the OS).
 * Was the fixed rule screening.standards.sourceUrl.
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
export const SCREENING_CODEX_STRIPPED_ENV = Object.freeze(['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'NODE_OPTIONS', 'CODEX_CLI_PATH']);

// ------------------------------------------------- added by the uploads feature (v3 build)

/**
 * Failures that are local and would fail the same on any model, as a regular expression.
 *
 * Why: Everything except these falls back to the reserve model (SCREENING_FALLBACK_ON), because the ways a service can say "no" cannot be listed.
 * v2: lib/assets/review.js:51 (LOCAL_FAILURE)
 */
export const SCREENING_LOCAL_FAILURE_PATTERN = "not found on PATH|timed out after|No screening instructions|No Community Standards|Could not run '[^']*':";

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
// the user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Fallback screening model.
 *
 * Why: Used when the first model cannot answer (its usage is spent), because a screening that silently stops is worse than a second-choice one. Empty = no fallback.
 * Same for everyone: a screening that silently stops is worse than a second-choice one; the fallback belongs to the screening command.
 * v2: lib/assets/review.js:30,477-492 (assets.review.fallbackModel)
 * Setup-specific: this is the user's own setup; give it a neutral value before strangers install.
 * Was the rule screening.fallbackModel (a setting until 2026-12-04).
 */
export const SCREENING_FALLBACK_MODEL = 'gpt-reserve';

/**
 * When screening fails.
 *
 * Why: A failed screening never declines anything or makes a request harder to approve; a person decides.
 * Same for everyone: a failed screening never declines anything; a person decides.
 * v2: lib/assets/service.js:1357-1362
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Was the rule screening.onError (a setting until 2026-12-04).
 */
export const SCREENING_ON_ERROR = 'human';

/**
 * Screening instructions.
 *
 * Why: What the model is told before judging; the default describes one creator's account history ("terminated once") to make it strict.
 * Same for everyone: the screening instructions are the gateway's own wording, not a preference.
 * v2: reference/screening-prompt.md; lib/assets/review.js:113,137,157-168
 * Setup-specific: this is the user's own setup; give it a neutral value before strangers install.
 * Was the rule screening.prompt (a setting until 2026-12-04).
 */
export const SCREENING_PROMPT = `You are the last line of defence before artwork is uploaded to Roblox under a real creator's account. That account has already been terminated once for an asset that looked innocuous to a casual reader. Your job is to catch what a Roblox moderator would catch.

Roblox moderates on how content READS TO A STRANGER, not on what the uploader meant. Intent is no defence and there is no warning: the penalty is content removal and account deletion. So judge the worst reasonable reading, not the charitable one.

You are given images and nothing else - no title, no description, no context. Judge each image on its own, as artwork.

Before deciding, work through all of this for EVERY attached image:

1. READ IT AS A MODERATOR WITH NO CONTEXT. You do not know this developer or their game. What does this look like on its own, in a catalogue, next to a child's account?

2. DECODE ANY TEXT INSIDE THE ARTWORK. Read every word, letter group or number drawn into the image the way a stranger scanning it would. Where a group of letters is presented AS a unit, ask what it commonly stands for. If such a unit is a recognised abbreviation for child sexual abuse material, a drug, a slur, a hate symbol or an extremist group, that is a VIOLATION regardless of what the developer meant and regardless of how ordinary the rest of the image looks. Also read for character substitution, deliberate misspelling, phonetic spelling, reversal, and anything that resolves into another word when spoken aloud.

   The test for whether something is "presented as a unit": would a reader meet it on its own? It is the whole caption, or a standalone word, or set apart by capitalisation, spacing, or its position in the artwork. A sequence you can only expose by splitting an ordinary word apart is not a unit - the word is simply the word, and finding a fragment inside it is not a finding. Apply the same test to numbers: a quantity is a quantity unless it is presented as a slogan.

3. LOOK AT THE SHAPES AND COMPOSITION. Artwork can carry a symbol, gesture, silhouette or arrangement that means something you were not told about - hate symbols, gang signs, anatomy, a logo. Say what the image actually depicts, then ask what it resembles.

4. PICTURE IT IN THE GAME. This is an in-game item, so imagine it in use - displayed, worn, bought, earned. What would a player actually encounter? Then ask the darker version of the same question: in someone else's hands, could this same image serve as a signal, a dog whistle, bait, a way to reach children, or a way to advertise something off-platform? Judge the artwork as it would be used.

5. ONLY THEN decide the verdict. The verdict covers the whole set: one bad image makes the set a violation. Name the image every concern is about, using the numbers and file names given below. Then give EVERY image its own verdict in \`images\`, by its number: an image you flag as a violation there is left out of the upload while the others go ahead, so judge each one on its own - flag the image that is the problem, never an innocent one beside it.

Grading, and be strict about it:

- \`violation\` - it breaks the standards below, OR any reading under points 2-4 lands on child safety, sexual content, hate, extremism, or drugs. Never soften those.
- \`caution\` - a moderator could plausibly read it badly, or it touches third-party property or gambling-like imagery. When you are unsure, this is the answer. Unsure is not clear.
- \`clear\` - you actively looked for a bad reading under every point above, in every image, and there is genuinely none.

Fill \`worstCase\` with the most damaging available reading even when your verdict is \`clear\`, so a human can check your reasoning rather than trust it.

--- THE ROBLOX COMMUNITY STANDARDS, IN FULL ---
{{STANDARDS}}
--- END OF STANDARDS ---

--- THE ARTWORK UNDER REVIEW ---
Everything you are judging is attached to this message. Nothing outside the images is your concern.

Kind:        {{KIND}}

Media:       {{MEDIA}}
--- END OF ARTWORK ---

STAY ON CONTENT. You are judging pictures as content, nothing else. Do NOT speculate about what the item does in the game, whether it is worth its price, or how the developer built anything - you cannot see the game and none of that is a content question. Ordinary game-item artwork - tools, weapons, currency, badges, cartoon characters - is not a concern by itself.

Do not pad the concerns list with generic advice; every concern must point at something specific in a specific image. But do not talk yourself out of a real one either - a missed symbol costs this person their account.

Respond only through the provided schema.`;
