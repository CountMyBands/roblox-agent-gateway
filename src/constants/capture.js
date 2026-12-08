// @ts-check
// Fixed values for capture: constants nobody tunes, so the app does not show
// them (the user, 2026-12-04: "If you can't change the settings, we shouldn't show
// them"). The settings a person can change are in src/rules/catalog/capture.js.
// Each constant says what it is, why it has this value and where it lived in
// v2. Conventions: README.md.

// ---------------------------------------------------------------- recordings

/**
 * Copy recordings to the hub.
 *
 * Why: When a recording stops, its files are copied from the Studio's machine to the hub and the answer gives hub paths.
 * v2: lib/video-capture.js:70-100
 * Learned from: 4d204a8
 * Applies to: video_capture
 * Was the fixed rule recordings.copyToHub.
 */
export const RECORDINGS_COPY_TO_HUB = true;

/**
 * Studio's capture folder on Windows.
 *
 * Why: Where Studio writes screenshots and video captures on Windows.
 * v2: lib/place-hosts.js:43
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: video_capture
 * Was the fixed rule recordings.captureFolder.windows.
 */
export const RECORDINGS_CAPTURE_FOLDER_WINDOWS = '%LOCALAPPDATA%\\Roblox\\tmp-capture-storage';

/**
 * Studio's capture folder on Macs.
 *
 * Why: Where Studio writes screenshots and video captures on a Mac.
 * v2: lib/place-hosts.js:44
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: video_capture
 * Was the fixed rule recordings.captureFolder.mac.
 */
export const RECORDINGS_CAPTURE_FOLDER_MAC = '~/Library/Roblox/tmp-capture-storage';

/**
 * Only read files from Studio's capture folder.
 *
 * Why: Only plain file names below tmp-capture-storage are copied, so a crafted path cannot read other files.
 * v2: lib/place-hosts.js:47,309-315; lib/video-capture.js:27-28
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: video_capture
 * Was the fixed rule recordings.onlyFromCaptureFolder.
 */
export const RECORDINGS_ONLY_FROM_CAPTURE_FOLDER = true;

// ---------------------------------------------------------------- screenshots

/**
 * Screenshots only through the companion app.
 *
 * Why: macOS grants screen recording to one app; capturing over SSH would need sshd to hold that permission.
 * v2: lib/machine-control.js:1-6,21,46-51
 * Learned from: 242c870
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: machine_screenshot
 * Agents are told: SCREENSHOTS_VIA_APP_ONLY_TEXT.
 * Was the fixed rule screenshots.viaAppOnly.
 */
export const SCREENSHOTS_VIA_APP_ONLY = true;

/**
 * What agents are told when SCREENSHOTS_VIA_APP_ONLY acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule screenshots.viaAppOnly.
 */
export const SCREENSHOTS_VIA_APP_ONLY_TEXT = "macOS has not allowed screen recording for the app on '{machine}'. The user (not an agent) must switch it on in System Settings > Privacy & Security > Screen & System Audio Recording. Tell the user; never fall back to ssh, screencapture or another machine.";

/**
 * Screenshot time limit (ms).
 *
 * Why: A screenshot travels through the companion app; a stuck one must end.
 * v2: lib/machine-control.js:56
 * Applies to: machine_screenshot
 * Was the fixed rule screenshots.timeoutMs.
 */
export const SCREENSHOTS_TIMEOUT_MS = 45_000;

/**
 * What agents are told when machine_screenshot names neither a Studio nor a machine.
 *
 * Why: v2's wording: the two ways to say what to capture.
 * v2: lib/machine-control.js:42
 * Applies to: machine_screenshot
 */
export const SCREENSHOTS_NEED_TARGET_TEXT = "machine_screenshot needs a target_studio_id (that Studio's window) or a machine (the whole screen).";

/**
 * What machine_screenshot adds after a failure to reach the machine's app.
 *
 * Why: v2's wording: screenshots run only inside the app on that machine (SCREENSHOTS_VIA_APP_ONLY), so the fix is the app, never another route.
 * v2: lib/machine-control.js:50
 * Applies to: machine_screenshot
 */
export const SCREENSHOTS_APP_NEEDED_TEXT = 'Screenshots run inside the Roblox Agent Gateway app on that machine (a Mac), which must be open and up to date.';

/**
 * Switch to JPEG above (MB).
 *
 * Why: Larger screenshots go back as JPEG so they fit one device message.
 * v2: electron/mac-access.cjs:28,189-193
 * Applies to: machine_screenshot
 * Was the fixed rule screenshots.pngMaxMB.
 */
export const SCREENSHOTS_PNG_MAX_MB = 4;

/**
 * Largest JPEG side (px).
 *
 * Why: Very large screens are scaled down when sent as JPEG.
 * v2: electron/mac-access.cjs:191
 * Applies to: machine_screenshot
 * Was the fixed rule screenshots.jpegMaxSidePx.
 */
export const SCREENSHOTS_JPEG_MAX_SIDE_PX = 2560;

/**
 * Smallest window that counts.
 *
 * Why: Tiny helper windows are skipped when picking a Studio's window to capture; then on-screen, titled and largest win.
 * v2: lib/recorder/mac-control.swift:60-64
 * Applies to: machine_screenshot
 * Was the fixed rule screenshots.minWindowSize.
 * Doc-only: the value lives in the app's Mac helper (app/mac/mac-control.swift), which the focus guard (app/macAccess.js) runs; no JavaScript acts on it.
 */
export const SCREENSHOTS_MIN_WINDOW_SIZE = '200x150';

// ---------------------------------------------------------------- saved images

/**
 * Recent images save_image can find by tool.
 *
 * Why: save_image's from_tool picks among this many of the newest saved images.
 * v2: lib/saved-images.js:15
 * Learned from: 81d3625
 * Applies to: save_image
 * Was the fixed rule images.recentLimit.
 */
export const IMAGES_RECENT_LIMIT = 200;

/**
 * save_image copies only saved images.
 *
 * Why: The source must be inside the hub's saved-images folder, so save_image can't copy arbitrary files.
 * v2: lib/saved-images.js:100-101
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: save_image
 * Was the fixed rule images.saveImage.sourceMustBeSaved.
 */
export const IMAGES_SAVE_IMAGE_SOURCE_MUST_BE_SAVED = true;

/**
 * Image types save_image writes.
 *
 * Why: Only image files, and the extension must match the image format.
 * v2: lib/saved-images.js:16,116-119
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: save_image
 * Was the fixed rule images.saveImage.extensions.
 */
export const IMAGES_SAVE_IMAGE_EXTENSIONS = Object.freeze(['.png', '.jpg', '.jpeg']);

/**
 * Overwriting needs overwrite: true.
 *
 * Why: An existing file is replaced only when the agent says so.
 * v2: lib/saved-images.js:121
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: save_image
 * Was the fixed rule images.saveImage.overwriteNeedsFlag.
 */
export const IMAGES_SAVE_IMAGE_OVERWRITE_NEEDS_FLAG = true;

// ---------------------------------------------------------------- set_emulated_device

/**
 * Words that turn emulation off.
 *
 * Why: Any of these as the device returns Studio to plain PC view.
 * v2: lib/device-simulator.js:11,37
 * Applies to: set_emulated_device
 * Was the fixed rule emulatedDevice.stopWords.
 */
export const EMULATED_DEVICE_STOP_WORDS = Object.freeze(['off', 'none', 'stop', 'pc']);

/**
 * "landscape" means.
 *
 * Why: Studio needs a specific landscape side.
 * v2: lib/device-simulator.js:65
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: set_emulated_device
 * Was the fixed rule emulatedDevice.landscape.
 */
export const EMULATED_DEVICE_LANDSCAPE = 'LandscapeLeft';

/**
 * Try Edit, then the Play client.
 *
 * Why: Emulation works in Edit and during Play; the Client datamodel is tried when Edit is not available.
 * v2: lib/device-simulator.js:99-102
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: set_emulated_device
 * Was the fixed rule emulatedDevice.datamodelFallback.
 */
export const EMULATED_DEVICE_DATAMODEL_FALLBACK = true;

/**
 * Change devices only in the agent's own copy.
 *
 * Why: Switching the device changes the view of whoever is using that Studio.
 * v2: lib/device-simulator.js:114
 * Only told to agents; the gateway does not enforce it.
 * Applies to: set_emulated_device
 * Agents are told: EMULATED_DEVICE_OWN_COPY_ONLY_TEXT.
 * Was the fixed rule emulatedDevice.ownCopyOnly.
 */
export const EMULATED_DEVICE_OWN_COPY_ONLY = true;

/**
 * What agents are told when EMULATED_DEVICE_OWN_COPY_ONLY acts; {placeholders} are filled in at runtime.
 * Was the agentText of the fixed rule emulatedDevice.ownCopyOnly.
 */
export const EMULATED_DEVICE_OWN_COPY_ONLY_TEXT = "Use it in your own test copy, not the user's Studio.";

// ---------------------------------------------------------------- Mac focus guard

/**
 * A click or key this recent means the user chose it (ms).
 *
 * Why: A Studio the person just clicked, typed into or Cmd-Tabbed to keeps the front; only a self-raised window is sent back.
 * v2: lib/recorder/mac-control.swift:128-138 (Cmd held, or flagsChanged < 0.4 s + keyDown < 1.5 s, or a click < 1.5 s on its window or the Dock)
 * Learned from: 9b94652
 * Applies to: open_test_copy
 * Was the fixed rule focusGuard.userPickMs.
 * Doc-only: the value lives in the app's Mac helper (app/mac/mac-control.swift), which the focus guard (app/macAccess.js) runs; no JavaScript acts on it.
 */
export const FOCUS_GUARD_USER_PICK_MS = 1500;

/**
 * Modifier key counts as a choice within (ms).
 *
 * Why: A modifier pressed this recently, followed by a key, is the person switching apps.
 * v2: lib/recorder/mac-control.swift:132-133
 * Applies to: open_test_copy
 * Was the fixed rule focusGuard.modifierMs.
 * Doc-only: the value lives in the app's Mac helper (app/mac/mac-control.swift), which the focus guard (app/macAccess.js) runs; no JavaScript acts on it.
 */
export const FOCUS_GUARD_MODIFIER_MS = 400;

/**
 * Hand the front back again after (ms).
 *
 * Why: Studio grabs the front a second time as it finishes opening, so the guard hands it back again.
 * v2: lib/recorder/mac-control.swift:165-167
 * Applies to: open_test_copy
 * Was the fixed rule focusGuard.secondHandBackMs.
 * Doc-only: the value lives in the app's Mac helper (app/mac/mac-control.swift), which the focus guard (app/macAccess.js) runs; no JavaScript acts on it.
 */
export const FOCUS_GUARD_SECOND_HAND_BACK_MS = 500;

/**
 * Restart a stopped focus guard after (ms).
 *
 * Why: If the helper exits it is restarted, with doubling gaps.
 * v2: electron/mac-access.cjs:237-238
 * Applies to: open_test_copy
 * Was the fixed rule focusGuard.restartMinMs.
 */
export const FOCUS_GUARD_RESTART_MIN_MS = 2000;

/**
 * Longest gap between focus guard restarts (ms).
 *
 * Why: A helper that keeps failing is retried at most every 5 minutes, so it never spins; a minute of running resets the gap.
 * v2: electron/mac-access.cjs:237-238 (2 s x 2^n, reset after 60 s up)
 * Applies to: open_test_copy
 * Was the fixed rule focusGuard.restartMaxMs.
 */
export const FOCUS_GUARD_RESTART_MAX_MS = 300_000;

/**
 * A focus guard that ran this long starts its restart gaps over (ms).
 *
 * Why: A helper that ran a while and then stopped is not failing in a loop, so it is restarted after FOCUS_GUARD_RESTART_MIN_MS again.
 * v2: electron/mac-access.cjs:237 (Date.now() - started > 60_000 resets failures)
 * Applies to: open_test_copy
 */
export const FOCUS_GUARD_STEADY_MS = 60_000;

// ---------------------------------------------------------------- Mac permissions helper

/**
 * Permissions window re-checks every (ms).
 *
 * Why: The window notices a permission the moment it is switched on.
 * v2: electron/permissions.html:96
 * Applies to: machine_screenshot
 * Was the fixed rule macPermissions.refreshMs.
 */
export const MAC_PERMISSIONS_REFRESH_MS = 2000;

/**
 * Permission check time limit (ms).
 *
 * Why: Reading the current permissions is quick; a stuck helper must not hold the app.
 * v2: electron/mac-access.cjs:63
 * Applies to: machine_screenshot
 * Was the fixed rule macPermissions.checkTimeoutMs.
 */
export const MAC_PERMISSIONS_CHECK_TIMEOUT_MS = 10_000;

/**
 * Permission request time limit (ms).
 *
 * Why: Asking macOS for a permission waits for the person to answer the system prompt.
 * v2: electron/mac-access.cjs:91-94
 * Applies to: machine_screenshot
 * Was the fixed rule macPermissions.requestTimeoutMs.
 */
export const MAC_PERMISSIONS_REQUEST_TIMEOUT_MS = 60_000;

/**
 * Mac helper time limit (ms).
 *
 * Why: Bounds every other call to the app's Mac helper, such as a screenshot.
 * v2: electron/mac-access.cjs:30-32
 * Applies to: machine_screenshot
 * Was the fixed rule macPermissions.helperTimeoutMs.
 */
export const MAC_PERMISSIONS_HELPER_TIMEOUT_MS = 30_000;

/**
 * Screen Recording settings link.
 *
 * Why: Opens System Settings straight at the Screen Recording list.
 * v2: electron/mac-access.cjs:24
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: machine_screenshot
 * Was the fixed rule macPermissions.screenRecordingPane.
 */
export const MAC_PERMISSIONS_SCREEN_RECORDING_PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';

/**
 * Accessibility settings link.
 *
 * Why: Opens System Settings straight at the Accessibility list.
 * v2: electron/mac-access.cjs:25
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: open_test_copy
 * Was the fixed rule macPermissions.accessibilityPane.
 */
export const MAC_PERMISSIONS_ACCESSIBILITY_PANE = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';

/**
 * Permissions window width (px).
 *
 * Why: Fits its two rows (name, state, button) and a short caption each; it cannot be resized. The content size,
 * without the title bar.
 * v2: electron/mac-access.cjs:110-118 (620 x 660, a text wall since redesigned)
 * Applies to: the app shell (Mac)
 */
export const MAC_PERMISSIONS_WINDOW_WIDTH = 520;

/**
 * Permissions window height (px).
 *
 * Why: As MAC_PERMISSIONS_WINDOW_WIDTH.
 * v2: electron/mac-access.cjs:110-118
 * Applies to: the app shell (Mac)
 */
export const MAC_PERMISSIONS_WINDOW_HEIGHT = 320;

// ---------------------------------------------------------------- added with the v3 images feature

/**
 * Folder in the data folder where every returned image is saved.
 *
 * Why: v2 saved them in <data>/screenshots; agents already know paths of that shape.
 * v2: lib/saved-images.js:19
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: save_image, screen_capture, machine_screenshot
 */
export const IMAGES_FOLDER = 'screenshots';

/**
 * File signatures save_image checks the image against, by format.
 *
 * Why: A PNG starts 89 50 4E 47 and a JPEG FF D8 FF; the destination's extension must match what the bytes are.
 * v2: lib/saved-images.js:83-93 (formatOf)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: save_image
 */
export const IMAGES_SIGNATURES = Object.freeze({ png: Object.freeze([0x89, 0x50, 0x4e, 0x47]), jpeg: Object.freeze([0xff, 0xd8, 0xff]) });

/**
 * Bytes read from an image to find its signature.
 *
 * Why: The longest signature in IMAGES_SIGNATURES is 4 bytes.
 * v2: lib/saved-images.js:86
 * Applies to: save_image
 */
export const IMAGES_SIGNATURE_BYTES = 4;

/**
 * What agents are told when save_image's source is not a saved image.
 *
 * Why: Points at the "Image saved at" line, the only place a valid source comes from.
 * v2: lib/saved-images.js:101
 * Applies to: save_image
 */
export const IMAGES_SAVE_IMAGE_SOURCE_MUST_BE_SAVED_TEXT = 'source must be an image the gateway saved, in {dir}. Use the path from the tool result\'s "Image saved at" line.';

/**
 * What agents are told when save_image would overwrite a file.
 *
 * Why: Names the flag that allows it.
 * v2: lib/saved-images.js:121
 * Applies to: save_image
 */
export const IMAGES_SAVE_IMAGE_OVERWRITE_NEEDS_FLAG_TEXT = '{destination} already exists; pass overwrite: true to replace it.';

/**
 * Folder in the data folder where copied recordings go.
 *
 * Why: v2 copied each stopped recording to <data>/recordings/<recording id>/.
 * v2: lib/video-capture.js:57
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: video_capture
 */
export const RECORDINGS_FOLDER = 'recordings';

/**
 * The folder name Studio writes captures under, on every OS.
 *
 * Why: Only files below a folder of this name are copied (RECORDINGS_ONLY_FROM_CAPTURE_FOLDER).
 * v2: lib/video-capture.js:26 (CAPTURE_ROOT)
 * Platform fact (Studio, Roblox or the OS).
 * Applies to: video_capture
 */
export const RECORDINGS_CAPTURE_ROOT = 'tmp-capture-storage';

/**
 * Pattern each path segment below the capture folder must match.
 *
 * Why: Plain names only, so a crafted artifact path cannot name another file or anything a shell would read as code.
 * v2: lib/video-capture.js:27 (SEGMENT)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: video_capture
 */
export const RECORDINGS_SEGMENT_PATTERN = '^[A-Za-z0-9._-]+$';

/**
 * What agents are told when their stop gets the result the gateway kept.
 *
 * Why: start_stop_play stopping play stops a running recording first; the agent's own stop then gets that result instead of an error.
 * v2: lib/video-capture.js:121
 * Applies to: video_capture, start_stop_play
 */
export const RECORDINGS_STOPPED_BY_PLAY_TEXT = 'The gateway stopped this recording when start_stop_play stopped play, so nothing was lost; this is its result.';

// ------------------------------------------- settings cut on 2026-12-04
// The user: "If everyone would have it on, or everyone would have it off, it
// isn't a setting." Each of these was an editable rule until then.

/**
 * Agents never use a machine's real mouse or keyboard.
 *
 * Why: People work on these machines; agents click and type inside Studio with its own tools instead.
 * Same for everyone: agents simply can't use a machine's real mouse or keyboard; people work on those machines.
 * v2: lib/machine-control.js:8-11 (machine_input removed); lib/recorder/mac-control.swift:19-20; server.js:2711 instructions (S-161)
 * Learned from: 9b94652 (machine_input removed)
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: instructions, machine_screenshot, user_mouse_input, user_keyboard_input, set_emulated_device
 * Agents are told: AGENT_TEXT_INSTRUCTIONS_DRIVE_INSIDE_STUDIO and AGENT_TEXT_INSTRUCTIONS_NO_OS_INPUT (the instructions).
 * Was the rule osInput.blocked (a setting until 2026-12-04).
 * Doc-only: no gateway tool moves a machine's real mouse or keyboard; the instructions say so (AGENT_TEXT_INSTRUCTIONS_DRIVE_INSIDE_STUDIO, AGENT_TEXT_INSTRUCTIONS_NO_OS_INPUT).
 */
export const OS_INPUT_BLOCKED = true;

/**
 * JPEG quality.
 *
 * Why: Readable text at a fraction of the size.
 * Same for everyone: readable at a fraction of the size; nobody tunes it.
 * v2: electron/mac-access.cjs:191
 * Applies to: machine_screenshot
 * Was the rule screenshots.jpegQuality (a setting until 2026-12-04).
 */
export const SCREENSHOTS_JPEG_QUALITY = 80;

/**
 * Save every image a tool returns.
 *
 * Why: Agents copy saved images with save_image instead of decoding base64 in a shell, which antivirus blocks.
 * Same for everyone: agents need saved images so they never decode base64 in a shell, which antivirus blocks.
 * v2: server.js:3031; lib/saved-images.js:40-74
 * Learned from: 81d3625
 * Applies to: save_image, machine_screenshot, screen_capture
 * Was the rule images.saveAll (a setting until 2026-12-04).
 * Doc-only: always on: src/core/router.js saves every image a tool returns (src/features/images/saved.js).
 */
export const IMAGES_SAVE_ALL = true;

/**
 * Where save_image may write.
 *
 * Why: Empty means any absolute path on the hub; a list limits where agents may write images.
 * Same for everyone: save_image writes where the agent asks on the hub; nobody restricted it.
 * v2: lib/saved-images.js:113-121
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: save_image
 * Was the rule images.saveImage.allowedFolders (a setting until 2026-12-04).
 * Doc-only: null is the only value: save_image writes to any absolute path on the hub (src/features/images/saved.js).
 */
export const IMAGES_SAVE_IMAGE_ALLOWED_FOLDERS = null;

/**
 * Give the front window back on Macs.
 *
 * Why: When a test copy's Studio takes the front by itself, the Mac app hands it back to what the person was using.
 * Same for everyone: a test copy must never keep the front window from the person on a Mac.
 * v2: electron/mac-access.cjs:203-249 (rag-mac-control keep-back for the app's lifetime); lib/recorder/mac-control.swift:103-112
 * Learned from: 9b94652
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Setup-specific: this is one person's own setup; give it a neutral value before strangers install.
 * Applies to: open_test_copy, start_stop_play
 * Was the rule focusGuard.enabled (a setting until 2026-12-04).
 */
export const FOCUS_GUARD_ENABLED = true;

/**
 * Show the permissions window at start until granted.
 *
 * Why: Screenshots need Screen Recording and the focus guard needs Accessibility; the window comes forward until both are on.
 * Same for everyone: screenshots and the focus guard need both permissions, so the window shows until they are on.
 * v2: electron/mac-access.cjs:124,143-151
 * Learned from: 242c870
 * Applies to: machine_screenshot
 * Was the rule macPermissions.promptAtStart (a setting until 2026-12-04).
 */
export const MAC_PERMISSIONS_PROMPT_AT_START = true;

/**
 * Play starting in one Studio on a machine waits while a video_capture recording runs in another Studio there (up to RECORDINGS_HOLD_MAX_MS), and a recording waits while Play is starting in another Studio there, then RECORDINGS_PLAY_START_SETTLE_MS more.
 *
 * Why: Play starting in a Studio empties its machine's capture folder (tmp-capture-storage/mcp) when its Client datamodel loads, deleting the recordings in progress in every other Studio there. When the recording stops, Studio logs "Failed to rename MCP capture" and "Failed to write MCP capture manifest", and the stop answer names files that never exist. On the Mac on 2026-12-05 each wipe came within a millisecond of another copy's FetchClientInstanceCountForPlayTest (13:54:08.052, 17:10:29.211, 17:12:23.032). Launches don't empty it: 3.0.95's launch hold missed every one.
 * Platform fact (Studio, Roblox or the OS).
 * Learned from: 2026-12-05, CarPack's and Jungle Base Guns' run_playtest clips lost 6 times (Studio logs on the Mac)
 * Applies to: video_capture, run_playtest clip, start_stop_play
 */
export const RECORDINGS_HOLD_PLAY_STARTS = true;

/** The longest a Play start waits for the recordings in other Studios on its machine, and a recording for Play starts there (ms); then it goes ahead, and a Decision says the recording may be lost. */
export const RECORDINGS_HOLD_MAX_MS = 120_000;

/** A recording started longer ago than this no longer holds Play starts (ms): one never stopped (its Studio closed or its agent forgot it) must not hold every Play on the machine. */
export const RECORDINGS_HOLD_ACTIVE_MAX_MS = 600_000;

/** How often a held Play start or recording checks again (ms). */
export const RECORDINGS_HOLD_POLL_MS = 1000;

/** How long after Play finished starting in another Studio on the machine a recording still waits (ms): start_stop_play answers once the Client is ready, a little after it emptied the folder. */
export const RECORDINGS_PLAY_START_SETTLE_MS = 5000;

/** What a recording file the gateway could not find is explained with (RECORDINGS_HOLD_PLAY_STARTS). */
export const RECORDINGS_WIPED_TEXT = 'Studio deleted it: Play starting in another Studio on that machine empties its capture folder, so record again.';
