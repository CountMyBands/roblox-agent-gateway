// @ts-check
// AI screening of upload artwork against the Roblox Community Standards,
// before a human (or an auto-decide rule) acts on a request. v2:
// lib/assets/review.js and reference/screening-prompt.md.
import { defineRule, t } from '../define.js';

const group = 'screening';
const IMAGE_TOOLS = ['upload_images', 'upload_game_passes', 'upload_products', 'update_game_passes', 'update_products', 'upload_badges'];

// reference/screening-prompt.md without its HTML comment header (v2 strips
// the header before use). {{STANDARDS}}, {{KIND}} and {{MEDIA}} are filled in
// verbatim for each call.
const PROMPT = `You are the last line of defence before artwork is uploaded to Roblox under a real creator's account. That account has already been terminated once for an asset that looked innocuous to a casual reader. Your job is to catch what a Roblox moderator would catch.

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

// The JSON schema the model must answer in (review.js SCHEMA). Prose in the
// prompt cannot change it.
const OUTPUT_SCHEMA = {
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
};

export default [
  defineRule({
    id: 'screening.enabled', title: 'Screen upload artwork with AI', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'A second opinion on every image before it goes up under the account; the account has been terminated once before.',
    appliesTo: [...IMAGE_TOOLS, 'Approvals'],
    v2: 'lib/assets/review.js:24 (assets.review.enabled)',
  }),
  defineRule({
    id: 'screening.command', title: 'Screening program', group,
    fixed: true,
    type: t.text(), default: 'codex', level: 'platform', setupSpecific: true,
    why: 'v2 screens only through the OpenAI Codex CLI (`codex exec`) under the user\'s own Codex login; a stranger may not have it.',
    v2: 'lib/assets/review.js:25,272-289 (assets.review.command)',
  }),
  defineRule({
    id: 'screening.codexPaths', title: 'Where to look for Codex off PATH', group,
    fixed: true,
    type: t.list('string'), default: ['%LOCALAPPDATA%\\OpenAI\\Codex\\bin\\codex.exe'], level: 'platform',
    why: 'Windows will not spawn the .cmd shim on PATH, so the real executable is found in its install folder.',
    v2: 'lib/assets/review.js:173-175,195-207',
  }),
  defineRule({
    id: 'screening.model', title: 'Screening model', group,
    type: t.text(), default: 'gpt-5.6-luna', setupSpecific: true,
    why: 'The model that judges the artwork.',
    v2: 'lib/assets/review.js:26 (assets.review.model)',
  }),
  defineRule({
    id: 'screening.fallbackModel', title: 'Fallback screening model', group,
    type: t.text(), default: 'gpt-reserve', level: 'advanced', setupSpecific: true,
    why: 'Used when the first model cannot answer (its usage is spent), because a screening that silently stops is worse than a second-choice one. Empty = no fallback.',
    v2: 'lib/assets/review.js:30,477-492 (assets.review.fallbackModel)',
  }),
  defineRule({
    id: 'screening.fallbackOn', title: 'When to use the fallback model', group,
    fixed: true,
    type: t.choice(['nonLocalFailures', 'never']), default: 'nonLocalFailures', level: 'advanced',
    why: 'Every failure except local ones (program not found, timeout, no prompt) falls back, since quota errors cannot be listed.',
    v2: 'lib/assets/review.js:48-57',
  }),
  defineRule({
    id: 'screening.modelNamePattern', title: 'Allowed model names', group,
    fixed: true,
    type: t.text(), default: '^[A-Za-z0-9][A-Za-z0-9._:\\/-]{0,79}$', safetyRail: true, level: 'platform',
    why: 'The model name reaches a command line that can pass through cmd.exe, so only plain identifier characters are let in.',
    v2: 'lib/assets/review.js:35-41',
  }),
  defineRule({
    id: 'screening.effort', title: 'Reasoning effort', group,
    type: t.choice(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']), default: 'max', level: 'advanced',
    why: 'More effort reads the artwork more thoroughly, at the cost of time and usage.',
    v2: 'lib/assets/review.js:31,45 (assets.review.effort)',
  }),
  defineRule({
    id: 'screening.timeoutMs', title: 'Screening call timeout', group,
    fixed: true,
    type: t.duration('ms', { min: 30000, max: 1800000 }), default: 600000, level: 'advanced',
    why: 'A hung screening program is killed after this; the request then waits for a human.',
    v2: 'lib/assets/review.js:32,46,358-362; lib/assets/service.js:1538-1543 (assets.review.timeoutMs)',
  }),
  defineRule({
    id: 'screening.onError', title: 'When screening fails', group,
    type: t.choice(['human', 'decline']), default: 'human', safetyRail: true,
    why: 'A failed screening never declines anything or makes a request harder to approve; a person decides.',
    v2: 'lib/assets/service.js:1357-1362',
  }),
  defineRule({
    id: 'screening.requirePrompt', title: 'Refuse to screen without instructions', group,
    fixed: true,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Screening with no instructions or no standards would produce a confident verdict from nothing.',
    agentText: 'No screening instructions at {path}. Restore screening-prompt.md, or turn the pre-review off in the Assets settings.',
    v2: 'lib/assets/review.js:157-165',
  }),
  defineRule({
    id: 'screening.includeText', title: 'Send titles and descriptions too', group,
    fixed: true,
    type: t.switch(), default: false, level: 'advanced',
    why: 'Only images are judged: the agent wrote the text, the approver can read it, and judging it produced noise.',
    v2: 'lib/assets/review.js:1-4; reference/screening-prompt.md:8-10',
  }),
  defineRule({
    id: 'screening.maxImagesPerCall', title: 'Images per screening call', group,
    fixed: true,
    type: t.number({ min: 1 }), default: 12, level: 'platform',
    why: 'Larger batches are split into several calls so that every image is still seen.',
    v2: 'lib/assets/review.js:218,452-460',
  }),
  defineRule({
    id: 'screening.parallelCalls', title: 'Screening calls at once', group,
    fixed: true,
    type: t.number({ min: 1 }), default: 1, level: 'advanced',
    why: 'Calls for one request run one after another to spare the usage limit.',
    v2: 'lib/assets/review.js:460',
  }),
  defineRule({
    id: 'screening.viewableExtensions', title: 'Image types the model can be shown', group,
    fixed: true,
    type: t.list('string'), default: ['.png', '.jpg', '.jpeg', '.webp', '.gif'], level: 'platform',
    why: 'Other images (BMP, TGA) are never screened, so a request carrying one always goes to a human.',
    v2: 'lib/assets/review.js:217',
  }),
  defineRule({
    id: 'screening.worstVerdictWins', title: 'The worst verdict decides', group,
    fixed: true,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'Across calls and images, clear < caution < violation, and the worst one is the request\'s verdict.',
    v2: 'lib/assets/review.js:392-393,427',
  }),
  defineRule({
    id: 'screening.distrustInconsistentVerdicts', title: 'Ignore per-image verdicts that do not add up', group,
    fixed: true,
    type: t.switch(), default: true, safetyRail: true, level: 'advanced',
    why: 'If image numbers are missing or doubled, the request is judged as one batch, which never loosens anything.',
    v2: 'lib/assets/review.js:395-411',
  }),
  defineRule({
    id: 'screening.backdrop.behindLight', title: 'Backdrop grey behind light art', group,
    fixed: true,
    type: t.number({ min: 0, max: 255 }), default: 80, level: 'advanced',
    why: 'Transparent PNGs are shown to the model over a contrasting grey so white art does not look empty (the upload uses the original).',
    learnedFrom: { date: '2026-12-04' },
    v2: 'lib/assets/review.js:291-304',
  }),
  defineRule({
    id: 'screening.backdrop.behindDark', title: 'Backdrop grey behind dark art', group,
    fixed: true,
    type: t.number({ min: 0, max: 255 }), default: 176, level: 'advanced',
    why: 'The lighter grey keeps dark art on a transparent background visible to the model.',
    v2: 'lib/assets/review.js:298',
  }),
  defineRule({
    id: 'screening.prompt', title: 'Screening instructions', group,
    type: t.text(), default: PROMPT, setupSpecific: true,
    why: 'What the model is told before judging; the default describes one creator\'s account history ("terminated once") to make it strict.',
    v2: 'reference/screening-prompt.md; lib/assets/review.js:113,137,157-168',
  }),
  defineRule({
    id: 'screening.prompt.lookOnly', title: 'Look-only instruction', group,
    fixed: true,
    type: t.text(), level: 'advanced', safetyRail: true,
    default: 'HOW TO LOOK. Judge only by looking at the attached images. You have no tools for this and need none: do not run commands, open or read files, or try to decode an image yourself. Where an image has transparent areas, it is shown over a plain grey backdrop chosen to contrast with the artwork, so white or light artwork stays visible. The backdrop is not part of the artwork.',
    why: 'Added after the editable prompt so editing it can never drop it; the model once tried to decode images with a shell.',
    learnedFrom: { date: '2026-12-04', ref: 'ab8e633' },
    v2: 'lib/assets/review.js:152-155,167',
  }),
  defineRule({
    id: 'screening.prompt.noImages', title: 'Note when nothing is attached', group,
    fixed: true,
    type: t.text(), level: 'advanced',
    default: "No images were attached. There is nothing to judge; answer 'clear' with an empty concerns list.",
    why: 'Keeps the answer well-formed for a call that carries no image.',
    v2: 'lib/assets/review.js:146',
  }),
  defineRule({
    id: 'screening.standards.file', title: 'Saved Community Standards', group,
    fixed: true,
    type: t.text(), default: 'reference/community-standards.md', level: 'platform',
    why: 'The model judges against a saved copy of the standards, fed in verbatim; it goes stale when Roblox changes them.',
    v2: 'lib/assets/review.js:112,136; reference/community-standards.md',
  }),
  defineRule({
    id: 'screening.standards.sourceUrl', title: 'Where the standards come from', group,
    fixed: true,
    type: t.text(), default: 'https://about.roblox.com/community-standards', level: 'platform',
    why: 'The page the saved copy was taken from, for refreshing it.',
    v2: 'reference/community-standards.md:1',
  }),
  defineRule({
    id: 'screening.outputSchema', title: 'Answer format', group,
    fixed: true,
    type: t.text(), default: JSON.stringify(OUTPUT_SCHEMA, null, 2), level: 'platform',
    why: 'A fixed JSON shape (verdict, summary, worst case, concerns, one verdict per image) so verdicts are parseable whatever the prompt says.',
    v2: 'lib/assets/review.js:59-106',
  }),
  defineRule({
    id: 'screening.codex.sandboxArgs', title: 'Codex sandbox flags', group,
    fixed: true,
    type: t.list('string'), default: ['exec', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only', '--color', 'never'], safetyRail: true, level: 'platform',
    why: 'No session is kept and nothing can be written; it runs in an empty scratch folder.',
    v2: 'lib/assets/review.js:272-289',
  }),
  defineRule({
    id: 'screening.codex.noToolsArgs', title: 'Codex features switched off', group,
    fixed: true,
    type: t.list('string'), safetyRail: true, level: 'platform',
    default: ['--ignore-user-config', '--ignore-rules',
      ...['shell_tool', 'unified_exec', 'shell_snapshot', 'code_mode_host', 'hooks', 'multi_agent',
        'apps', 'plugins', 'browser_use', 'computer_use', 'image_generation', 'goals'].flatMap((f) => ['--disable', f]),
      '-c', 'web_search=disabled'],
    why: 'A screening only looks at pictures, so it gets no shell, no MCP servers and no plugins; a shell once decoded images and the antivirus killed it.',
    learnedFrom: { date: '2026-12-04', ref: 'ab8e633' },
    v2: 'lib/assets/review.js:255-270',
  }),
  defineRule({
    id: 'screening.codex.strippedEnv', title: 'Environment removed for Codex', group,
    fixed: true,
    type: t.list('string'), default: ['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'NODE_OPTIONS', 'CODEX_CLI_PATH'], level: 'platform',
    why: "Electron's variables would turn a Node-based CLI into a bare Node process.",
    v2: 'lib/assets/review.js:244-253',
  }),
];
