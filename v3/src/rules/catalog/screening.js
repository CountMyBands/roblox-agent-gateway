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

export default [
  defineRule({
    id: 'screening.enabled', title: 'Screen upload artwork with AI', group,
    type: t.switch(), default: true, safetyRail: true,
    why: 'A second opinion on every image before it goes up under the account; the account has been terminated once before.',
    appliesTo: [...IMAGE_TOOLS, 'Approvals'],
    v2: 'lib/assets/review.js:24 (assets.review.enabled)',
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
    id: 'screening.effort', title: 'Reasoning effort', group,
    type: t.choice(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']), default: 'max', level: 'advanced',
    why: 'More effort reads the artwork more thoroughly, at the cost of time and usage.',
    v2: 'lib/assets/review.js:31,45 (assets.review.effort)',
  }),
  defineRule({
    id: 'screening.onError', title: 'When screening fails', group,
    type: t.choice(['human', 'decline']), default: 'human', safetyRail: true,
    why: 'A failed screening never declines anything or makes a request harder to approve; a person decides.',
    v2: 'lib/assets/service.js:1357-1362',
  }),
  defineRule({
    id: 'screening.prompt', title: 'Screening instructions', group,
    type: t.text(), default: PROMPT, setupSpecific: true,
    why: 'What the model is told before judging; the default describes one creator\'s account history ("terminated once") to make it strict.',
    v2: 'reference/screening-prompt.md; lib/assets/review.js:113,137,157-168',
  }),
];
