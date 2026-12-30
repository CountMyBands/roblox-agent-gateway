// @ts-check
// A Blender kept open for an agent (open_blender, use_blender): the Python that runs its steps, and how each step gets there.
// Two kinds, the same step in both:
//   its own Blender     started in the background with BLENDER_SESSION_SCRIPT, which reads one step per line from its
//                       standard input and leaves each answer in a file. No port is opened, so nothing else can reach it.
//   the one on screen   the Blender a person has open there, reached as Blender's own MCP add-on is: one request per
//                       connection on this machine's loopback, JSON ended by a zero byte.
// blenderHost.js starts, watches and ends them.
import net from 'node:net';
import { BLENDER_ANSWER_MAX_CHARS, BLENDER_CLOSED_SCENE, BLENDER_PICTURE_PX, BLENDER_SCREEN_CONNECT_TIMEOUT_MS, BLENDER_SCREEN_PORT } from '../constants/blender.js';

const CORNER = '(0.65, -1.0, 0.55)'; // not-a-rule: the way a picture without a camera looks from: front, right, above
const TINY = 0.001; // not-a-rule: a scene of one point still has a size

/**
 * One step, as Python. `names` is what the steps share, so a variable set in one is there in the next. Answers
 * {ok, result, printed, error}, with only plain values in result (anything else as Blender writes it).
 */
const RUN_STEP = `
import contextlib, io, json, math, os, traceback
import bpy

class _Both(io.TextIOBase):
    def __init__(self, kept, on):
        self.kept, self.on = kept, on
    def write(self, text):
        self.kept.write(text)
        if self.on:
            self.on.write(text)
        return len(text)
    def flush(self):
        if self.on:
            self.on.flush()

def _cut(text):
    most = ${BLENDER_ANSWER_MAX_CHARS}
    return text if len(text) <= most else text[:most] + '\\n(cut: ' + str(len(text)) + ' characters; write long results into a file in OUT)'

def _look_from_corner(scene):
    from mathutils import Vector
    points = [o.matrix_world @ Vector(c) for o in scene.objects if o.type in {'MESH', 'CURVE', 'SURFACE', 'FONT', 'META'} and not o.hide_render for c in o.bound_box]
    if not points:
        raise RuntimeError('there is nothing to see: the scene has no camera and no object that renders')
    low = Vector(min(axis) for axis in zip(*points))
    high = Vector(max(axis) for axis in zip(*points))
    away = max((high - low).length, ${TINY})
    data = bpy.data.cameras.new('gateway look')
    camera = bpy.data.objects.new('gateway look', data)
    scene.collection.objects.link(camera)
    way = Vector(${CORNER}).normalized()
    # The narrower side of the picture must hold it all.
    wide, tall = scene.render.resolution_x, scene.render.resolution_y
    narrow = 2 * math.atan(math.tan(data.angle / 2) * min(wide, tall) / max(wide, tall))
    camera.location = (low + high) / 2 + way * (away / 2) / math.sin(narrow / 2)
    camera.rotation_euler = way.to_track_quat('Z', 'Y').to_euler()
    data.clip_start, data.clip_end = away / 1000, away * 100
    return camera

def _picture(path):
    scene = bpy.context.scene
    if not bpy.app.background:
        window = bpy.context.window or bpy.context.window_manager.windows[0]
        with bpy.context.temp_override(window=window):
            bpy.ops.screen.screenshot(filepath=path)
        image = bpy.data.images.load(path)
        try:
            wide, high = image.size
            most = ${BLENDER_PICTURE_PX} / max(wide, high)
            if most < 1:
                image.scale(max(1, int(wide * most)), max(1, int(high * most)))
                image.file_format = 'PNG'
                image.save(filepath=path)
        finally:
            bpy.data.images.remove(image)
        return
    render, settings = scene.render, scene.render.image_settings
    kept = [(render, n, getattr(render, n)) for n in ('engine', 'filepath', 'resolution_x', 'resolution_y', 'resolution_percentage', 'use_file_extension')]
    kept += [(settings, n, getattr(settings, n)) for n in ('file_format', 'color_mode')]
    camera, own = scene.camera, None
    shading = scene.display.shading
    kept += [(shading, n, getattr(shading, n)) for n in ('light', 'color_type')]
    try:
        if camera is None:
            own = scene.camera = _look_from_corner(scene)
        most = ${BLENDER_PICTURE_PX} / max(render.resolution_x, render.resolution_y)
        render.resolution_x, render.resolution_y = max(1, int(render.resolution_x * most)), max(1, int(render.resolution_y * most))
        render.engine, render.resolution_percentage, render.use_file_extension, render.filepath = 'BLENDER_WORKBENCH', 100, False, path
        shading.light, shading.color_type = 'STUDIO', 'TEXTURE'
        settings.file_format, settings.color_mode = 'PNG', 'RGB'
        bpy.ops.render.render(write_still=True)
    finally:
        for thing, name, value in reversed(kept):
            setattr(thing, name, value)
        scene.camera = camera
        if own is not None:
            data = own.data
            bpy.data.objects.remove(own, do_unlink=True)
            bpy.data.cameras.remove(data)

def run_step(step, names, out, show=None):
    kept = io.StringIO()
    answer = {'ok': True, 'result': None, 'printed': '', 'error': None}
    names.update(bpy=bpy, OUT=out)
    names.pop('result', None)
    both = _Both(kept, show)
    with contextlib.redirect_stdout(both), contextlib.redirect_stderr(both):
        try:
            if step.get('code'):
                exec(compile(step['code'], '<step>', 'exec'), names)
            if step.get('picture'):
                os.makedirs(os.path.dirname(step['picture']), exist_ok=True)
                _picture(step['picture'])
        except BaseException as e:
            here = e.__traceback__.tb_next if e.__traceback__ else None
            answer.update(ok=False, error=_cut(''.join(traceback.format_exception(type(e), e, here))))
    value = names.get('result')
    try:
        text = json.dumps(value, default=repr)
        if len(text) > ${BLENDER_ANSWER_MAX_CHARS}:
            raise ValueError('result is ' + str(len(text)) + ' characters: write it into a file in OUT')
        answer['result'] = json.loads(text)
    except Exception as e:
        answer.update(ok=False, error=answer['error'] or 'the step ran, but its result could not be sent: ' + str(e))
    answer['printed'] = _cut(kept.getvalue())
    return answer
`;

/** A step that saves the scene as a copy into OUT, unsaved changes and all; the file it came from stays as it is. */
export const SAVE_SCENE = `
import os as _os
_scene = _os.path.join(OUT, '${BLENDER_CLOSED_SCENE}')
if _os.path.exists(_scene):
    _os.remove(_scene)
bpy.ops.wm.save_as_mainfile(filepath=_scene, copy=True, check_existing=False)
`;

/** The script an agent's own Blender runs: steps from standard input, one JSON line each, until its app closes it or is gone. */
export const BLENDER_SESSION_SCRIPT = `${RUN_STEP}
import sys

def _leave(folder, name, answer):
    path = os.path.join(folder, name)
    with open(path + '.part', 'w', encoding='utf-8') as f:
        json.dump(answer, f)
    os.replace(path + '.part', path)

def _serve():
    out, answers = sys.argv[sys.argv.index('--') + 1:][:2]
    steps = open(0, 'rb', closefd=False)
    names = {'__name__': '__main__'}
    _leave(answers, 'ready.json', {'ok': True})
    for line in iter(steps.readline, b''):
        step = json.loads(line)
        _leave(answers, step['step'] + '.json', run_step(step, names, out, sys.stdout))
        sys.stdout.flush()

_serve()
`;

/**
 * A step as code for the add-on's own runner: what the steps share lives in a module of that session's name, so it is
 * never mixed with what the person or another tool has there. @param {string} session @param {*} step @param {string} out
 */
export const screenCode = (session, step, out) => `import sys, types
exec(${JSON.stringify(RUN_STEP)}, globals())
result = run_step(json.loads(${JSON.stringify(JSON.stringify(step))}), sys.modules.setdefault('gateway_${session}', types.ModuleType('gateway_${session}')).__dict__, ${JSON.stringify(out)})
`;

/** Lets go of what a session kept there. @param {string} session */
export const screenEndCode = (session) => `import sys
sys.modules.pop('gateway_${session}', None)
result = {}
`;

/**
 * One request to the MCP add-on of the Blender open on this machine. Resolves with its answer; rejects when none is open,
 * when it closes first, or when signal ends the wait (Blender itself then goes on: nothing outside can stop its Python).
 * @param {string} code @param {{port?: number, connectMs?: number, signal?: AbortSignal}} [o] @returns {Promise<{status: string, result?: *, message?: string}>}
 */
export const askScreen = (code, { port = BLENDER_SCREEN_PORT, connectMs = BLENDER_SCREEN_CONNECT_TIMEOUT_MS, signal } = {}) => new Promise((resolve, reject) => {
  const socket = net.connect({ host: '127.0.0.1', port });
  /** @type {Buffer[]} */
  const parts = [];
  let connected = false;
  const done = (/** @type {() => void} */ fn) => { clearTimeout(alarm); socket.destroy(); fn(); };
  const none = () => done(() => reject(new Error('no Blender with its MCP add-on is open there: someone at that machine opens Blender first')));
  const alarm = setTimeout(none, connectMs);
  signal?.addEventListener('abort', () => done(() => reject(new Error('stopped'))), { once: true });
  socket.on('connect', () => {
    connected = true;
    clearTimeout(alarm);
    socket.write(`${JSON.stringify({ type: 'execute', code, strict_json: false })}\0`);
  });
  socket.on('data', (piece) => {
    const end = piece.indexOf(0);
    parts.push(end < 0 ? piece : piece.subarray(0, end));
    if (end < 0) return;
    done(() => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))); } catch { reject(new Error('what answers there is not Blender\'s MCP add-on')); } });
  });
  socket.on('error', () => { if (connected) done(() => reject(new Error('Blender was closed before it answered'))); else none(); });
  socket.on('close', () => done(() => reject(new Error('Blender was closed before it answered'))));
});
