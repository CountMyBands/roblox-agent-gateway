// @ts-check
// Problems with the gateway itself: agents report one with report_gateway_problem, and the user reads them under
// Activity's Problems (GET /api/problems) when they want to. Quiet on purpose: no count, no colour, no notification.
// Nothing leaves this PC (Studio's own submit_feedback is the one that writes to Roblox).
// The same list keeps the serious failures (PROBLEMS_SERIOUS); those the app notifies of once each (GET /api/tray,
// app/failures.js, app.notify.failure).
// v2: none: new in v3.
import { AGENT_TEXT_PROBLEM_REPORTED } from '../../constants/agentText.js';
import { PROBLEMS_SERIOUS } from '../../constants/app.js';
import { markFault } from '../../core/fault.js';
import { errorText, fill, quoted, textResult } from '../../core/text.js';

/**
 * @param {{router: *, store: import('./store.js').ProblemStore, version: string, appVersion: (machine: string) => string|null}} ctx
 *   version: the gateway's own; appVersion: a machine's app, null when it is not known
 */
export function createFeature({ router, store, version, appVersion }) {
  /**
   * The machine (and Studio) a report names: a machine's name or a target_studio_id. A window that is gone is fine.
   * @param {*} where @returns {{machine?: string, studio?: string, unknown?: string}}
   */
  function placeOf(where) {
    const said = typeof where === 'string' ? where.trim() : '';
    if (!said) return {};
    const [name] = said.split(':');
    const machine = router.resolveMachine(name, { any: true })?.id;
    if (!machine) return { unknown: name };
    return { machine, ...(said.includes(':') ? { studio: said } : {}) };
  }

  /** The serious failures not cleared, newest first, as the notification and Activity say them. */
  const failures = () => store.failures().map((f) => {
    const { title, text } = PROBLEMS_SERIOUS[f.kind];
    const machine = f.machine ?? router.hub();
    return { id: f.id, kind: f.kind, title, text: fill(text, { machine: router.backends.get(machine)?.label || machine || 'The hub', detail: f.detail }), detail: f.detail, machine, at: f.at };
  });

  const list = () => ({ reports: store.reports(), failures: failures() });

  const tools = [{
    name: 'report_gateway_problem',
    description: "Report a problem with this gateway itself (not with Roblox Studio, and not your own mistake or a normal wait). The user reads it later in Activity; nothing leaves this PC. Who, when and the versions are added for you. For feedback to Roblox use submit_feedback.",
    inputSchema: {
      type: 'object',
      properties: {
        problem: { type: 'string', description: 'What went wrong, in plain words: what you did, what you expected, what happened.' },
        tool: { type: 'string', description: 'The tool it happened in.' },
        where: { type: 'string', description: 'The machine or target_studio_id it happened on.' },
      },
      required: ['problem'],
      additionalProperties: false,
    },
    readOnly: false,
    /** @param {Record<string, *>} args @param {{session?: string}} [callCtx] */
    async handler(args, callCtx) {
      if (typeof args?.problem !== 'string' || !args.problem.trim()) return markFault(textResult('Say what went wrong in problem.', true), 'yours');
      const { unknown, ...place } = placeOf(args.where);
      if (unknown) return markFault(textResult(`No machine '${unknown}' in the gateway. Machines: ${[...router.backends.keys()].map(quoted).join(', ')}.`, true), 'yours');
      const client = router.clients.nameOf(callCtx?.session);
      const via = router.clients.deviceOf(callCtx?.session);
      const app = appVersion(place.machine ?? via ?? router.hub());
      try {
        const { count } = store.report({
          text: args.problem, ...(typeof args.tool === 'string' && args.tool.trim() ? { tool: args.tool } : {}), ...place,
          ...(client ? { client } : {}), ...(via ? { via } : {}), gateway: version, ...(app ? { app } : {}),
        });
        return textResult(fill(AGENT_TEXT_PROBLEM_REPORTED, { times: count > 1 ? ` (reported ${count} times now)` : '' }));
      } catch (e) {
        return markFault(textResult(`The report was not saved: ${errorText(e)}`, true), 'gateway');
      }
    },
  }];

  return {
    name: 'problems', tools, list, failures,
    /** Takes one off the list; answers what is left. @param {string} id */
    clear(id) { store.clear(id); return list(); },
  };
}
