// @ts-check
// Fixed values for Blender jobs (run_blender, blender_result): constants nobody tunes, so the app does not show them.
// The settings a person can change are in src/rules/catalog/blender.js. Conventions: README.md.

/**
 * The device-link methods a machine's app must offer to run Blender jobs (src/devices/blenderHost.js): which Blenders it
 * has, the job's files in pieces, the job started, how it goes with its log, its results in pieces, and its end.
 *
 * Why: data only, as a release build (DEVICES_RELEASE_METHODS): the hub names a script among the files it sent and its
 * arguments, never a program or a path on that machine; the app finds Blender itself.
 * v2: none: new in v3
 * Applies to: run_blender, blender_result, Devices
 */
export const BLENDER_METHODS = Object.freeze(['blender.find', 'blender.put', 'blender.start', 'blender.status', 'blender.read', 'blender.stop', 'blender.drop']);

/**
 * What Blender is started with before the job's own .blend, script and arguments.
 *
 * Why: --background opens no window, so a job never appears on anybody's screen; --factory-startup leaves out that
 * person's own add-ons and preferences, so a job runs the same on every machine; -noaudio keeps it silent; and
 * --python-exit-code makes a script that threw end the job as failed (Blender itself answers 0).
 * v2: none: new in v3
 * Applies to: run_blender
 */
export const BLENDER_START_ARGS = Object.freeze(['--background', '--factory-startup', '-noaudio', '--python-exit-code', '1']);

/**
 * The folder in a job's working folder whose files come back as its results.
 *
 * Why: a script writes whatever else it likes (caches, copies of its inputs); only what it puts here is copied to the hub.
 * v2: none: new in v3
 * Applies to: run_blender
 */
export const BLENDER_OUT_FOLDER = 'out';

/**
 * The environment variable naming that folder's full path.
 *
 * Why: a script that changes folder can still find it.
 * v2: none: new in v3
 * Applies to: run_blender
 */
export const BLENDER_OUT_ENV = 'BLENDER_JOB_OUT';

/**
 * The file name a job's script gets when the agent sends its text instead of a file.
 *
 * Why: Blender runs a script from a file, and its errors name it.
 * v2: none: new in v3
 * Applies to: run_blender
 */
export const BLENDER_SCRIPT_NAME = 'script.py';

/**
 * The folder in an app's data folder where its Blender jobs run, one folder each, deleted when the job's results are on
 * the hub (and at the app's next start, for a job cut off).
 *
 * Why: nothing a job makes stays on somebody else's machine.
 * v2: none: new in v3
 * Applies to: run_blender
 */
export const BLENDER_WORK_FOLDER = 'blender-work';

/**
 * The folder in the hub's data folder that keeps each job's results and log (data.blender.keepDays).
 *
 * Why: the agent reads them from there, wherever the job ran.
 * v2: none: new in v3
 * Applies to: run_blender, blender_result
 */
export const BLENDER_RESULTS_FOLDER = 'blender';

/**
 * How long (ms) a Blender may take to say its version.
 *
 * Why: the first start after an install is slow (antivirus, a cold disk); one that never answers must not hold up the search.
 * v2: none: new in v3
 * Applies to: run_blender, Devices
 */
export const BLENDER_VERSION_TIMEOUT_MS = 60_000;

/**
 * How often (ms) the hub asks each machine again which Blenders it has; it also asks when its app connects and when a job
 * looks for a machine and finds none.
 *
 * Why: someone may install or remove Blender while the app runs, and Devices says whether it is there.
 * v2: none: new in v3
 * Applies to: run_blender, Devices
 */
export const BLENDER_FIND_EVERY_MS = 300_000;

/**
 * How often (ms) the hub asks a machine how its Blender job goes.
 *
 * Why: as DEVICES_RELEASE_STATUS_POLL_MS: the job runs on its own and one small message a second keeps the log close to live.
 * It is how often the hub looks, not a limit.
 * v2: none: new in v3
 * Applies to: run_blender, blender_result
 */
export const BLENDER_STATUS_POLL_MS = 1000;

/**
 * The most a job may send in (MB, all its files together), and the most it may bring back.
 *
 * Why: a wrong folder in files (a whole drive) must be refused before it is read, and a runaway script must not fill the
 * hub's disk. Real jobs are far smaller.
 * v2: none: new in v3
 * Applies to: run_blender
 */
export const BLENDER_FILES_MAX_MB = 4096;

/** What an agent is told when BLENDER_FILES_MAX_MB acts; {what} is 'files' or 'results'. */
export const BLENDER_FILES_MAX_MB_TEXT = "The job's {what} come to more than {max} MB, the most one Blender job carries.";

/**
 * The most files a job may send in, or bring back.
 *
 * Why: as BLENDER_FILES_MAX_MB, for a folder of very many small files.
 * v2: none: new in v3
 * Applies to: run_blender
 */
export const BLENDER_FILES_MAX_COUNT = 5000;

/** What an agent is told when BLENDER_FILES_MAX_COUNT acts; {what} is 'files' or 'results'. */
export const BLENDER_FILES_MAX_COUNT_TEXT = "The job has more than {max} {what}, the most one Blender job carries.";

/**
 * The largest log a job may print (MB); past it the job is stopped and says so.
 *
 * Why: a script printing in an endless loop would fill the disks of its machine and the hub.
 * v2: none: new in v3
 * Applies to: run_blender
 */
export const BLENDER_LOG_MAX_MB = 64;

/** Why a job ended when BLENDER_LOG_MAX_MB stopped it. */
export const BLENDER_LOG_MAX_MB_TEXT = 'stopped: it printed more than {max} MB';

/**
 * How many of a job's last log lines an answer carries; the whole log is a file on the hub.
 *
 * Why: enough for a Python traceback, small enough to answer often.
 * v2: none: new in v3
 * Applies to: run_blender, blender_result
 */
export const BLENDER_ANSWER_LOG_LINES = 40;

/**
 * The longest log line an answer carries (characters).
 *
 * Why: a script that prints a mesh on one line must not fill the agent's context; the file has it whole.
 * v2: none: new in v3
 * Applies to: run_blender, blender_result
 */
export const BLENDER_ANSWER_LINE_CHARS = 400;

/**
 * How many result files an answer lists; the rest are counted, and all are in the job's folder.
 *
 * Why: a baked animation can be hundreds of frames.
 * v2: none: new in v3
 * Applies to: run_blender, blender_result
 */
export const BLENDER_ANSWER_FILES = 50;

/**
 * How long (s) run_blender and blender_result wait for the job to end when the agent does not say.
 *
 * Why: most jobs (an export, a small render) take seconds, so one call is enough for them; a longer one goes on by itself.
 * v2: none: new in v3
 * Applies to: run_blender, blender_result
 */
export const BLENDER_WAIT_SECONDS = 60;

/**
 * The longest (s) one call may wait for a job to end.
 *
 * Why: as PLAYTESTS_SCRIPTED_RESULT_OF_WAIT_SECONDS: the call's stream is kept alive meanwhile, and asking again costs a turn.
 * v2: none: new in v3
 * Applies to: run_blender, blender_result
 */
export const BLENDER_WAIT_MAX_SECONDS = 900;

/** What an agent is told when no machine may open Blender (blender.allowed is off everywhere). */
export const BLENDER_NONE_ALLOWED_TEXT = 'No machine may open Blender: the user turns on "Can open Blender" for one on its Devices panel or Settings page. Do not start Blender yourself; tell the user.';

/** What an agent is told when no machine can take its Blender job; {reasons} says why for each. */
export const BLENDER_NO_MACHINE_TEXT = 'No machine can take a Blender job now: {reasons}.';

/** Why a waiting job ends when an update starts (APP_UPDATE_WAITS_FOR_PLAYTESTS). */
export const BLENDER_WAITING_ENDS_ON_UPDATE_TEXT = 'The gateway is updating, so this Blender job, still waiting for room, was not started. Run it again in a few minutes.';

/** What an agent on a paired device is told when it names files: paths are the hub's (BLENDER_DEVICE_AGENTS_SEND_TEXT_ONLY). */
export const BLENDER_DEVICE_AGENTS_SEND_TEXT_ONLY_TEXT = "script_file, blend_file and files are paths on the hub's disk, so only agents on the hub may use them. Send the script's text in script.";

/**
 * An agent on a paired device may send a job only a script's text, never the hub's files.
 *
 * Why: paths are read on the hub, and an agent on somebody else's machine must not read the hub's disk through a job.
 * v2: none: new in v3
 * Safety rail: protects the Roblox account, the user's machines or work, or the approval gate.
 * Applies to: run_blender
 */
export const BLENDER_DEVICE_AGENTS_SEND_TEXT_ONLY = true;

/**
 * The device-link methods a machine's app must offer for its Install Blender button (src/devices/blenderInstall.js).
 *
 * Why: data only, as BLENDER_METHODS: the hub says "install", and the app knows what and from where.
 * v2: none: new in v3
 * Applies to: Devices, Settings
 */
export const BLENDER_INSTALL_METHODS = Object.freeze(['blender.install', 'blender.installStatus']);

/**
 * Where Blender's releases are listed: a folder per series, each with its builds and their checksums.
 *
 * Why: the Blender Foundation's own download server; every build is checked against its published sha256 before it is used.
 * v2: none: new in v3
 * Applies to: Install Blender, the "newest" Devices compares with
 */
export const BLENDER_RELEASES_URL = 'https://download.blender.org/release/';

/**
 * Where the newest release of Blender's MCP add-on is described.
 *
 * Why: the add-on Blender's own lab publishes (projects.blender.org/lab/blender_mcp), which lets AI apps work in an open Blender.
 * v2: none: new in v3
 * Applies to: Install Blender, the "newest" Devices compares with
 */
export const BLENDER_MCP_RELEASE_URL = 'https://projects.blender.org/api/v1/repos/lab/blender_mcp/releases/latest';

/**
 * How long (ms) a page of those two may take to answer.
 *
 * Why: a list is small; one that hangs must not leave the button saying "Installing" for ever.
 * v2: none: new in v3
 * Applies to: Install Blender
 */
export const BLENDER_PAGE_TIMEOUT_MS = 30_000;

/**
 * How long (ms) a download may bring nothing before the install fails.
 *
 * Why: a slow line may take as long as it needs; only one that stopped is given up, and Install can be pressed again.
 * v2: none: new in v3
 * Applies to: Install Blender
 */
export const BLENDER_DOWNLOAD_STALL_MS = 60_000;

/**
 * How long (ms) unpacking Blender, or setting up its add-on, may take.
 *
 * Why: about a minute on a normal PC; an old disk with a virus scanner is many times slower. Past this it hangs.
 * v2: none: new in v3
 * Applies to: Install Blender
 */
export const BLENDER_INSTALL_STEP_TIMEOUT_MS = 1_800_000;

/**
 * The free disk space (GB) an install needs before it downloads anything.
 *
 * Why: the download, the unpacked program and some air; a disk filled to the brim breaks the machine for its person.
 * v2: none: new in v3
 * Applies to: Install Blender
 */
export const BLENDER_INSTALL_FREE_GB = 4;

/** What the button says when BLENDER_INSTALL_FREE_GB acts. */
export const BLENDER_INSTALL_FREE_GB_TEXT = 'Not enough disk space: {free} GB free, Blender needs {needed} GB.';

/**
 * How often (ms) the hub looks up which Blender and which MCP add-on are newest.
 *
 * Why: a release comes every few weeks, so a few looks a day are plenty for the Update button.
 * v2: none: new in v3
 * Applies to: Devices, Settings
 */
export const BLENDER_NEWEST_EVERY_MS = 21_600_000;

/**
 * What Blender is started with to set up its add-on, before the script and its file.
 *
 * Why: --background opens no window; --online-mode lets it use its extensions; no --factory-startup, because this one is
 * about that person's own settings.
 * v2: none: new in v3
 * Applies to: Install Blender
 */
export const BLENDER_SETUP_ARGS = Object.freeze(['--background', '--online-mode', '-noaudio', '--python-exit-code', '1']);

/** What the setup script prints last, so a Blender that ended early is told from one that finished. */
export const BLENDER_SETUP_DONE = 'BLENDER_SETUP_DONE';

/**
 * The script that sets up a Blender for the person signed in: their settings and add-ons of the version before are brought
 * over (what Blender's own first start offers), online access is on (its MCP add-on does not start without it), any older
 * copy of that add-on is off, and the new one is installed, on, and starts with Blender.
 *
 * Why: saving settings ends Blender's own offer to bring the old ones over, so it is done here first; two copies of the
 * add-on would fight over one port.
 * v2: none: new in v3
 * Applies to: Install Blender
 */
export const BLENDER_SETUP_SCRIPT = `import sys
import addon_utils
import bpy

package = sys.argv[sys.argv.index('--') + 1]
if bpy.ops.preferences.copy_prev.poll():
    bpy.ops.preferences.copy_prev()
prefs = bpy.context.preferences
prefs.system.use_online_access = True
for name in [a.module for a in prefs.addons]:
    if name.startswith('bl_ext.') and name.endswith('.mcp'):
        addon_utils.disable(name, default_set=True)
bpy.ops.extensions.package_install_files(filepath=package, repo='user_default', enable_on_install=True, overwrite=True)
bpy.context.preferences.addons['bl_ext.user_default.mcp'].preferences.use_autostart = True
bpy.ops.wm.save_userpref()
print('${BLENDER_SETUP_DONE}')
`;
