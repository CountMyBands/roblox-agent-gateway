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
 * The kinds of graphics card Cycles can render on, best first: a job uses the first one its machine has, all cards of it.
 *
 * Why: OptiX before CUDA, the faster of the two ways into the same NVIDIA card; HIP is AMD, oneAPI Intel, Metal a Mac.
 * Blender starts with none of them chosen, and Cycles then renders on every core of the processor.
 * v2: none: new in v3
 * Applies to: run_blender, open_blender (src/devices/blenderCard.js)
 */
export const BLENDER_CARD_KINDS = Object.freeze(['OPTIX', 'CUDA', 'HIP', 'ONEAPI', 'METAL']);

/**
 * What an agent hears when its script opens the hub's own full paths, which no other machine has.
 *
 * Why: the user (2026-12-30) asked why Blender takes so much of this PC: most jobs named it, because their scripts could
 * run nowhere else.
 * v2: none: new in v3
 * Applies to: run_blender
 */
export const BLENDER_ADVICE_PATHS_TEXT = 'This script has full paths of this PC, so it runs on no other machine: {paths}. Pass those files in files (a folder comes whole), open them by plain name, write results into out, and leave machine out: then any machine with room takes it.';

/**
 * How many of a script's full paths that names.
 *
 * Why: enough to see which lines are meant; the rest are found the same way.
 * v2: none: new in v3
 * Applies to: run_blender
 */
export const BLENDER_ADVICE_PATHS_MAX = 3;

/**
 * What an agent hears when the machine it named is full, overloaded or in use while others would take the job at once.
 *
 * Why: a job stays where its agent put it, so only the agent can let it go elsewhere.
 * v2: none: new in v3
 * Applies to: run_blender, open_blender
 */
export const BLENDER_ADVICE_BUSY_TEXT = "'{machine}' {why}, and there is room on: {others}. Leave machine out and the gateway picks one of them.";

/**
 * The folder in a job's working folder whose files come back as its results.
 *
 * Why: a script writes whatever else it likes (caches, copies of its inputs); only what it puts here is copied to the hub.
 * v2: none: new in v3
 * Applies to: run_blender
 */
export const BLENDER_OUT_FOLDER = 'out';

/**
 * What a job that crashed Blender answers; {how} is the signal or code it ended with, {report} where to look.
 *
 * Why: a crash ends Blender without a Python error, so the answer said "something else on that machine ended Blender" and
 * blamed the gateway (2026-12-30, a crash made on purpose on a Mac).
 * v2: none: new in v3
 * Applies to: run_blender, open_blender
 */
export const BLENDER_CRASHED_TEXT = 'Blender itself crashed ({how}) while your script ran: {report}.';

/** What {report} says when Blender left its own report, which the job brings back. */
export const BLENDER_CRASHED_REPORT_TEXT = '{file} among its results says in which line of Python';

/**
 * The name Blender's own crash report gets among a job's results.
 *
 * Why: Blender writes it into that machine's temp folder, where the agent can't read it.
 * v2: none: new in v3
 * Applies to: run_blender, open_blender
 */
export const BLENDER_CRASH_REPORT = 'blender.crash.txt';

/**
 * What a job waits for while its machine is not connected.
 *
 * Why: its results are fetched when that machine is back, but nothing says when that is: on 2026-12-30 two jobs stayed
 * "running" for hours on a PC that was off. Only the agent knows whether it can wait.
 * v2: none: new in v3
 * Applies to: run_blender, blender_result, open_blender
 */
export const BLENDER_AWAY_TEXT = "'{machine}' is away; Blender goes on there if that machine is still on, and its results come when it is back. If you can't wait, end this one (cancel: true, or close: true for an open Blender) and run it again without machine";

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

/**
 * The device-link methods a machine's app must offer to keep a Blender open for an agent (src/devices/blenderSession.js), beside
 * BLENDER_METHODS: one step, its answer, and the end.
 *
 * Why: as BLENDER_METHODS. An app from before them still runs jobs.
 * v2: none: new in v3
 * Applies to: open_blender, use_blender
 */
export const BLENDER_LIVE_METHODS = Object.freeze(['blender.open', 'blender.step', 'blender.stepAnswer', 'blender.end']);

/**
 * The folder beside a job's own where an agent's open Blender leaves each step's answer.
 *
 * Why: what a script prints goes to the log, so an answer needs its own way out; a file needs no port.
 * v2: none: new in v3
 * Applies to: use_blender
 */
export const BLENDER_ANSWERS_FOLDER = 'answers';

/**
 * How long (ms) an agent's own Blender may take to be ready for its first step.
 *
 * Why: the first start after an install, or a very large .blend, is slow; past this it hangs, and its slots go back.
 * v2: none: new in v3
 * Applies to: open_blender
 */
export const BLENDER_READY_TIMEOUT_MS = 600_000;

/**
 * Where Blender's MCP add-on listens, on its own machine only.
 *
 * Why: the add-on's own default (projects.blender.org/lab/blender_mcp); Install Blender leaves it as it is.
 * v2: none: new in v3
 * Applies to: open_blender on_screen
 */
export const BLENDER_SCREEN_PORT = 9876;

/**
 * How long (ms) the Blender open on a machine's screen may take to pick up the line.
 *
 * Why: on the same machine it answers at once; no answer means none is open.
 * v2: none: new in v3
 * Applies to: open_blender on_screen
 */
export const BLENDER_SCREEN_CONNECT_TIMEOUT_MS = 5000;

/**
 * The most characters of a step's result, and of what it printed, that go back to its agent.
 *
 * Why: a whole mesh as numbers would fill the agent's context; the step is told to write a file instead.
 * v2: none: new in v3
 * Applies to: use_blender
 */
export const BLENDER_ANSWER_MAX_CHARS = 20_000;

/**
 * The longer side (pixels) of the picture a step brings back.
 *
 * Why: enough to judge a shape by, and small in the agent's context. A real render is the step's own to make, into OUT.
 * v2: none: new in v3
 * Applies to: use_blender
 */
export const BLENDER_PICTURE_PX = 1024;

/** The name of a step's picture among its files; {step} is its number. */
export const BLENDER_PICTURE_NAME = 'pictures/step-{step}.png';

/** Why an open Blender ended when its agent left it unused (testCopies.idleCloseMinutes, as a test copy). */
export const BLENDER_IDLE_TEXT = 'closed: unused for {minutes} min';

/**
 * Why an open Blender ended for an update, the gateway's or its machine's app's. An update waits for a step that runs, never
 * for an agent to be done with its Blender: once only open Blenders with no step running are left, they are closed.
 *
 * Why: an agent may work in one for hours, and every update would wait as long.
 * v2: none: new in v3
 * Applies to: open_blender, use_blender, npm run update, a paired machine's app update
 */
export const BLENDER_UPDATE_TEXT = 'closed for an update';

/**
 * The file an open Blender's scene is saved in, among its results, before the gateway closes it (unused, or for an update).
 * For an update it closes only once the file is on the hub: an agent's work is never lost to one.
 */
export const BLENDER_CLOSED_SCENE = 'closed-scene.blend';

/** What is said of that file; {file} is where it is. Agents of a paired device can't name a file on the hub, so they hear only this. */
export const BLENDER_SCENE_SAVED_TEXT = 'its scene is saved as {file}';
/** The second part, for an agent of the hub's own. */
export const BLENDER_SCENE_REOPEN_TEXT = '; open_blender with it as blend_file goes on from there';

/** What is said when it could not be saved; {why}. */
export const BLENDER_SCENE_LOST_TEXT = 'its scene could not be saved ({why})';

/** What an agent is told when it gives a step to a Blender that is being closed; {why}. */
export const BLENDER_CLOSING_TEXT = 'This Blender is being {why}. Its scene is being saved first: call use_blender again to hear where.';

/**
 * How long (ms) after a scene could not be saved for an update it is tried again.
 *
 * Why: a full disk or a slow link may be fine a minute later; the update waits and says why meanwhile.
 * v2: none: new in v3
 * Applies to: open_blender
 */
export const BLENDER_SAVE_AGAIN_MS = 60_000;

/**
 * The device-link method a machine's app must offer for its Remove old versions button (src/devices/blenderRemove.js).
 *
 * Why: data only, as BLENDER_INSTALL_METHODS: the hub says "remove the old ones", and the app knows which and how.
 * v2: none: new in v3
 * Applies to: Devices, Settings
 */
export const BLENDER_REMOVE_METHODS = Object.freeze(['blender.removeOld', 'blender.installStatus']);

/** Why an old Blender stays when someone has it open. */
export const BLENDER_REMOVE_OPEN_TEXT = 'it is open';

/** Why an old Blender stays when it came from somewhere the app can't undo (Steam, a zip, an app with things added inside). */
export const BLENDER_REMOVE_UNKNOWN_TEXT = 'it was not put there by an installer the app knows, so remove it by hand';

/** Why an old Blender stays when Windows' administrator question was not answered with Yes. */
export const BLENDER_REMOVE_DECLINED_TEXT = 'nobody said Yes to Windows’ question on that PC';

/**
 * The device-link method that says which Blenders are open on a machine, whoever started them (src/devices/blenderOpen.js).
 *
 * Why: a Blender that was not started through run_blender takes no test slot, so without its row Devices would show a busy
 * machine and no reason.
 * v2: none: new in v3
 * Learned from: the user, 2026-12-29 ("theres a blender open on my pc right now why isnt it show in the gateway")
 * Applies to: Devices, list_devices
 */
export const BLENDER_OPEN_METHOD = 'blender.others';

/**
 * How long (ms) the machine's list of processes may take.
 *
 * Why: an instant normally; a machine too busy to answer is asked again at the next look.
 * v2: none: new in v3
 * Applies to: Devices
 */
export const BLENDER_LIST_TIMEOUT_MS = 20_000;

/**
 * How long (ms) a machine holds the hub's question for a step's answer before it says "still running".
 *
 * Why: most steps take a moment, so their answer goes back the moment it is there instead of at the next look; well inside
 * DEVICES_REQUEST_TIMEOUT_MS.
 * v2: none: new in v3
 * Applies to: use_blender
 */
export const BLENDER_ANSWER_HOLD_MS = 10_000;

/**
 * How often (ms) the machine looks for a step's answer meanwhile.
 *
 * Why: a look at one file name; often enough that a step feels immediate.
 * v2: none: new in v3
 * Applies to: use_blender
 */
export const BLENDER_ANSWER_LOOK_MS = 50;

/** What an agent is told when it gives a step to a Blender that still runs the one before. */
export const BLENDER_STEP_RUNS_TEXT = 'Step {step} still runs in it: call use_blender without code to wait for it, or blender_result with cancel to end this Blender.';

/** What an agent is told when a job id is no open Blender's (it ended, or it is a run_blender job). */
export const BLENDER_NOT_OPEN_TEXT = 'Blender {job} is not open ({why}). open_blender opens another.';

/** What an agent is told when on_screen comes without a machine. */
export const BLENDER_SCREEN_NEEDS_MACHINE_TEXT = 'on_screen works in the Blender a person has open: name the machine it is on in machine.';

/** What an agent is told when on_screen comes with files or a .blend: their Blender keeps the file its person has open. */
export const BLENDER_SCREEN_NO_FILE_TEXT = 'on_screen works in the file that person has open: leave out blend_file and version.';
