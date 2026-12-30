// @ts-check
// What every Blender the gateway starts runs before the job's own script or steps: Cycles gets this machine's graphics
// card, and what it rendered on is written down for the job's answer. Blender's own start leaves Cycles on the processor,
// so a script that says nothing about it would fill every core for minutes.
//
//   The card is only the default. Cycles' device setting starts as GPU instead of CPU, and the card is looked for when
//   Cycles begins its first render or bake (so an export does not wait for it), unless the script chose one. That is
//   where cycles.engine.create is called: Blender tells its bake handlers nothing about a bake a script starts. A script that sets
//   cycles.device = 'CPU', or picks its devices itself, keeps what it set; so does a .blend saved that way.
//   No card Cycles can use: it renders on the processor. That includes a card whose driver is older than this Blender
//   needs: Cycles still lists it, then renders on the processor without a word, so its own has_active_device() is asked.
//   read_factory_settings, which most scripts begin with, puts Blender's own defaults back: a load_post handler that
//   survives it sets ours again.
import { BLENDER_CARD_KINDS } from '../constants/blender.js';

/** The file beside it that each new answer to "what did Cycles render on" is a line of. */
export const RENDERED_ON_FILE = 'rendered-on.txt';

/** Never stops a job: whatever goes wrong here is one line in its log, and Cycles renders as Blender would by itself. */
export const BLENDER_CARD_SCRIPT = `
def _agent_gateway_card():
    import os
    import bpy
    notes = os.path.join(os.path.dirname(os.path.abspath(__file__)), '${RENDERED_ON_FILE}')
    kinds = ${JSON.stringify(BLENDER_CARD_KINDS)}
    persistent = bpy.app.handlers.persistent

    def safely(work):
        def run(*args):
            try:
                work(*args)
            except Exception as e:
                print('gateway: could not set up the graphics card for Cycles:', e)
        return persistent(run)

    def preferences():
        cycles = bpy.context.preferences.addons.get('cycles')
        return cycles.preferences if cycles else None

    def chosen(prefs):
        return sorted({d.name for d in prefs.devices if d.use and d.type == prefs.compute_device_type})

    def default_to_card(*_):
        if preferences() and bpy.context.scene:
            type(bpy.context.scene.cycles).device = bpy.props.EnumProperty(
                name='Device', description='Device to use for rendering',
                items=[('CPU', 'CPU', 'Use CPU for rendering', 0), ('GPU', 'GPU Compute', 'Use GPU compute device for rendering', 1)], default='GPU')

    old_driver = []

    def find_card(prefs):
        for kind in kinds:
            try:
                prefs.compute_device_type = kind
            except TypeError:
                continue
            prefs.refresh_devices()
            if any(d.type == kind for d in prefs.devices):
                for d in prefs.devices:
                    d.use = d.type == kind
                if prefs.has_active_device():
                    return
                old_driver[:] = chosen(prefs)
        prefs.compute_device_type = 'NONE'

    rendering = []

    def before_render(scene):
        prefs = preferences()
        if not prefs or scene.render.engine != 'CYCLES':
            return
        if scene.cycles.device == 'CPU':
            on = 'the processor, as the script or its .blend set'
        else:
            # A Mac starts with Metal chosen, but its devices not looked for yet: Cycles would find none.
            if prefs.compute_device_type == 'NONE' or not len(prefs.devices):
                find_card(prefs)
            cards = chosen(prefs)
            if cards and prefs.has_active_device():
                on = ' + '.join(cards) + ' (' + prefs.compute_device_type + ')'
            elif cards or old_driver:
                on = 'the processor: the driver of ' + ' + '.join(cards or old_driver) + ' is too old for this Blender'
            else:
                on = 'the processor: no graphics card here that Cycles can use'
        with open(notes, 'a', encoding='utf-8') as f:
            f.write(on + '\\n')

    def render_starts(scene, *_):
        rendering[:] = [scene]
        before_render(scene)

    def render_ends(*_):
        rendering.clear()

    def watch_cycles():
        from cycles import engine
        create = engine.create
        if getattr(create, 'gateway', False):
            return
        ready = safely(lambda: before_render(rendering[0] if rendering else bpy.context.scene))
        def create_on_card(*args, **kwargs):
            ready()
            return create(*args, **kwargs)
        create_on_card.gateway = True
        engine.create = create_on_card

    def loaded(*_):
        default_to_card()
        watch_cycles()

    handlers = bpy.app.handlers
    handlers.load_post.append(safely(loaded))
    handlers.render_init.append(safely(render_starts))
    handlers.render_complete.append(safely(render_ends))
    handlers.render_cancel.append(safely(render_ends))
    loaded()

try:
    _agent_gateway_card()
except Exception as e:
    print('gateway: could not set up the graphics card for Cycles:', e)
`.trimStart();
