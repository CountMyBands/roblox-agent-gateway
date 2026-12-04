# Comparable products: what to copy for the RAG dashboard

Research only. No app code changed. This complements `docs/UI-UX-PLAYBOOK.md` (principles and audit) with **products whose dashboards do the same jobs as ours**, and turns what they do well into concrete changes.

Researched 2026-12-03 from official docs, product pages, changelogs and engineering blogs. Every claim has a link. Where only a third-party source exists, it is marked *(3rd party)*. "Opus" and "Gemini" are the two redesign branches, `ui-ux-opus` and `ui-ux-gemini`. This branch is built on Gemini.

- [Top 10 ideas, ranked](#top-10-ideas-ranked) (start here)
- [Machines and Studios](#1-machines-and-studios)
- [Test copies](#2-test-copies)
- [Approvals (Uploads)](#3-approvals-uploads)
- [Activity and Logs](#4-activity-and-logs)
- [Tools list](#5-tools-list)
- [Settings and Updates](#6-settings-and-updates)
- [Connect an agent and onboarding](#7-connect-an-agent-and-onboarding)
- [Command menu, shortcuts, tray](#8-command-menu-shortcuts-tray)
- [Already covered by a redesign](#already-covered-by-a-redesign)
- [Gaps in this research](#gaps-in-this-research)

---

## Top 10 ideas, ranked

Ranked by how much each helps the user's four jobs (glance at health, approve uploads safely, spot what needs him, find a setting or log), weighed against cost. **Server work?** says whether the dashboard can do it from data it already has.

| # | Idea | Area | Borrowed from | Opus / Gemini today | Server work? |
|---|---|---|---|---|---|
| 1 | **Every upload says why it is waiting, and every decision names who made it** | Approvals | Stripe Radar, Hive, Checkstep, Discord AutoMod | Partly. Both show the verdict. Neither shows the rule that held the request or names automatic decisions in the list. | No |
| 2 | **One status cell for each machine that also shows how stale it is, with "Restarting" separate from "Down"** | Machines | Tailscale, Buildkite, Fleet, GitHub runners | Partly. Opus has a one-line status. Neither has last-seen or a separate restarting state. | Small |
| 3 | **Tools as a machine-by-tool grid that opens on "Off only"** | Tools | LaunchDarkly, Unleash, VS Code tool picker, GitHub fine-grained tokens | Partly. Gemini has a tab per device plus Disabled (N). Opus has All/Off in Settings. Neither is a grid. | No |
| 4 | **Activity row opens a drawer with copy buttons and "View in raw log"** | Activity | Datadog, Grafana, Vercel, Railway | Partly. Gemini puts Calls and Raw logs under one page but doesn't link them. | No |
| 5 | **Auto-approve rules listed as rules, with counts and how often you overrode them** | Approvals | Stripe Radar rule metrics, Claude Code `/permissions`, VS Code "Manage Tool Approval" | No | Small |
| 6 | **Test copies as a group on each machine showing used/max and recently closed** | Test copies | Docker Desktop Compose groups, Railway history, GitHub ephemeral runners | Partly. Gemini collapses them ("3 test copies ▸"). Opus makes the rows compact. Neither shows capacity or closed copies. | No (capacity is in config) |
| 7 | **Shortcuts on Approve/Decline, printed on the buttons, only allowed when safe** | Approvals | Stripe (A/R, J/K), Linear Triage (1/2/3/H) | No. Opus left it out on purpose and listed it under "Left for later". | No |
| 8 | **Live logs that pause when you scroll up, with an "N new" pill** | Logs | Grafana Explore, Vercel "Show New Logs" | No | No |
| 9 | **Connect an agent proves the connection and offers one-click install links** | Onboarding | Tailscale add-device, Supabase Connect/MCP, LM Studio server tab, Cursor/VS Code links | Partly. The app already has a tab per client. Nothing confirms a connection and there are no install links. | Yes, to see who connected. No for install links. |
| 10 | **Settings marks what you changed, with Reset and a "Changed" filter** | Settings | VS Code Settings, Docker Desktop Apply bar | Partly. Gemini has a sticky unsaved-changes bar. | No |

### How each would apply

**1. Every upload says why it is waiting, and every decision names who made it.** Stripe puts a score chip ("68 Elevated") next to Approve, and the timeline names the rule that sent the payment to review ("Placed in review by Radar due to an elevated risk of fraud" plus the rule text) ([Stripe reviews](https://docs.stripe.com/radar/reviews/auth-and-capture), [risk evaluation](https://docs.stripe.com/radar/risk-evaluation)). Checkstep shows moderators "the exact rule that triggered" ([Checkstep](https://training.checkstep.com/help/content-journey)). Discord's AutoMod alert reads "Rule: Keyword Filter 2" ([Discord](https://discord.com/safety/auto-moderation-in-discord)).
For us:
- Each waiting card gets one line saying why it's waiting:
  - "Waiting: caution on 2 of 9 images"
  - "Waiting: auto-approve when clear is off"
  - "Waiting: .tga can't be screened"
  - "Waiting: audio waits for you (rule)"
- In Uploads › History, automatic decisions read as plainly as manual ones:
  - "Approved by screening (clear)"
  - "Declined by screening (violation: …)"
  - "Expired after 24 h"
  - "Cancelled by agent (sonnet): reason"
  - "Approved by you, signed as @account"
- `assets.js` already has `decidedBy === "screening"` and the cancelled/expired bands. This is about wording and putting them in the list, not new data.
- Use Stripe's honest states too: "not screened" and "screening failed (fallback used)".

**2. One status cell for each machine that also shows how stale it is.** Tailscale's LAST SEEN column shows a green dot and "Connected" while a machine is online, and a grey dot with the date it was last seen otherwise. One column does both jobs ([Tailscale filters](https://tailscale.com/docs/features/access-control/device-management/how-to/filter)). Buildkite keeps `stopping` (draining) separate from `lost`, so a deliberate shutdown never looks like a crash ([Buildkite agent API](https://buildkite.com/docs/apis/rest-api/agents), [lifecycle](https://buildkite.com/docs/agent/lifecycle)). Fleet defines every status word right in the filter ("Missing hosts — offline for 30 days or more") ([Fleet 4.22](https://fleetdm.com/releases/fleet-4-22-0)).
For us:
- Each machine card's status reads one of:
  - "● Connected · up 2h"
  - "● Reconnecting… (attempt 3)"
  - "● Down · last seen 4 min ago"
  - "◐ Restarting · you clicked Restart" / "◐ Restarting · all Studios stopped answering"
- Restarting is amber, never red. The `lastRestart.reason` that `gateway_status` already records becomes the line under it.
- A tooltip on each status word gives its definition.

**3. Tools as a machine-by-tool grid that opens on "Off only".**
- LaunchDarkly shows each environment as a column of On/Off, and each column header has its own filter icon ("Off here") ([LaunchDarkly flags list](https://launchdarkly.com/docs/home/flags/list)).
- Unleash writes the result as a sentence in a Status column, and bulk-toggles from a bottom action bar ([Unleash 5.1](https://www.getunleash.io/blog/unleash-5-1-bulk-toggling-improved-login), [docs](https://docs.getunleash.io/reference/feature-toggles)).
- GitHub fine-grained tokens start empty and you add only what you need, so the screen lists only what isn't the default ([GitHub PATs](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens)).
For us:
- One row per tool and one switch column each for win, agent, igloo and Gateway, so all 155 switches fit on about one screen.
- The page opens on "Off only", e.g. "3 tools are off" with `upload_image` off on win, plus a "Show all 155" toggle.
- Each off row ends with a sentence: "Off on win · still available on agent, igloo". That is the gateway's actual routing rule, which no current screen states.
- Ticking checkboxes brings up a bottom bar with "Turn on for… / Turn off for…".

**4. Activity row opens a drawer with copy buttons and "View in raw log".**
- Datadog's side panel lets you click any attribute to include or exclude it as a filter. It also has "View in context", which shows the lines around an entry, including ones your filter hides ([Datadog side panel](https://docs.datadoghq.com/logs/explorer/side_panel/)).
- Grafana gives every field + and − buttons, and has Copy log line and Copy shortlink ([Grafana logs](https://grafana.com/docs/grafana/latest/explore/logs-integration/)).
- Vercel keeps the selected entry in the URL so it can be shared ([Vercel runtime logs](https://vercel.com/docs/logs/runtime)).
For us:
- Clicking an Activity row opens a right-hand drawer with the intent, args and result as collapsible blocks, each with its own Copy button.
- "View in raw log" jumps to Raw logs at that call's time, filtered to that machine. That links the two halves of Gemini's unified Activity page.
- Clicking the machine, tool or "Failed" on a row adds it as a filter chip.

**5. Auto-approve rules listed as rules, with counts and how often you overrode them.** Stripe shows, for each review rule, how often reviews end in approval versus refund, and suggests: "If most payments are approved, consider making your review rules more focused" ([Stripe rules](https://docs.stripe.com/radar/rules)). Hive's threshold editor is a three-band slider labelled by outcome: green "Does Not Need Human Review", yellow "Needs Human Review", red "Auto Moderate" ([Hive](https://thehive.ai/blog/introducing-moderation-dashboard-a-streamlined-interface-for-content-moderation)). Claude Code and VS Code list every saved "always allow" rule where it can be revoked ([Claude Code permissions](https://code.claude.com/docs/en/permissions), [VS Code approvals](https://code.visualstudio.com/docs/agents/run/approvals)).
For us:
- Settings › Uploads shows the three outcomes as one strip: *Clear → auto-approve · Caution → wait for me · Violation → auto-decline*. That is how the rules actually behave.
- Each rule shows a count for the last 30 days, e.g. "Auto-approve when clear: 41 this month".
- Caution shows how you decided: "Caution: you approved 12 of 13". That is the evidence for or against loosening a rule.
- The counts need a small aggregate over the request history the server already keeps.

**6. Test copies as a group on each machine showing used/max and recently closed.**
- Docker Desktop groups a Compose project's containers under a row you can collapse, with start/stop for the whole group, and remembers whether it's open ([Docker containers](https://docs.docker.com/desktop/use-desktop/container/), [release notes](https://docs.docker.com/desktop/release-notes/)).
- Railway keeps removed deployments in a faded HISTORY section you can collapse ([Railway deployments](https://docs.railway.com/deployments/reference)).
- GitHub's one-job runners remove themselves when done ([GitHub runners](https://docs.github.com/en/actions/reference/runners/self-hosted-runners)).
For us:
- The agent card gets a header "Test copies 2 / 3", using the machine's max playtests setting.
- It remembers whether it's expanded, and lists the last few closed copies faded: "jungle-base · closed 3:41 · lasted 6 min".
- A full machine reads "3 / 3 · full: new playtests wait". That's what an agent hits and the user currently can't see.

**7. Shortcuts on Approve/Decline, printed on the buttons, only allowed when safe.**
- Stripe's review buttons show their keys ("Approve A", "Cancel R"), and J/K move between reviews ([Stripe transaction reviews](https://docs.stripe.com/radar/transaction-reviews)).
- Linear's Triage uses 1 accept, 2 decline (with an optional comment), H snooze, and recently renumbered the keys to match the order of the buttons ([Linear triage](https://linear.app/docs/triage), [changelog](https://linear.app/changelog)).
Opus left this out on purpose so that a stray key can't upload anything. A safe version:
- Keys work only in the upload detail window, where the focus is obvious.
- `A` is enabled only when the screening is clear. Otherwise it reads "Review all images first".
- `D` opens a reason picker instead of declining straight away.
- Approve runs after a 5-second "Approving… Undo" toast, before anything leaves the machine. The approval queue already checks the upload lock at the last moment, so that is the natural place to hold it.

**8. Live logs that pause when you scroll up.** In Grafana, new lines arrive highlighted. Scrolling up pauses the stream, and there are Pause and Resume buttons ([Grafana logs](https://grafana.com/docs/grafana/latest/explore/logs-integration/)). Outside live mode, Vercel shows a "Show New Logs" button instead of moving the list ([Vercel](https://vercel.com/docs/logs/runtime)). Render's keys: `/` to search, `Ctrl+Shift+C` to copy what's visible ([Render](https://render.com/docs/logging)).
For us: Raw logs stays at the bottom while live. As soon as the user scrolls up, it stops and shows a pill, "12 new lines ↓". Lines are coloured by level, as Grafana does: error red, warning amber, the rest neutral.

**9. Connect an agent proves the connection and offers one-click install links.**
- Tailscale's "add your first device" screen completes itself when the device connects. Nothing to test ([Tailscale quickstart](https://tailscale.com/kb/1017/install)).
- Supabase's MCP page groups clients (CLI / IDE / Web). Each has its exact snippet, the login step it needs, and "restart the client" advice ([Supabase MCP](https://supabase.com/docs/guides/getting-started/mcp)).
- LM Studio's server tab reads "Status: Running · Reachable at http://…:1234", with logs underneath ([LM Studio settings](https://lmstudio.ai/docs/developer/core/server/settings), [screenshot write-up](https://www.microcenter.com/site/mc-news/article/lm-studio-ai-server.aspx) *(3rd party)*).
- Cursor and VS Code take one-click install links: `cursor://anysphere.cursor-deeplink/mcp/install?name=…&config=<base64>` and `vscode:mcp/install?{json}` ([VS Code MCP guide](https://code.visualstudio.com/api/extension-guides/ai/mcp), [Cursor link format](https://mcp.so/blog/cursor-mcp-setup) *(3rd party)*).
For us:
- The dialog already has a tab per client (`public/index.html`, `MCP_AGENTS`). Add **Add to Cursor** and **Add to VS Code** buttons that carry only the URL. A write-up found links carrying a placeholder key fail silently ([DEV](https://dev.to/eugeniya_ivanova_4a58eadc/we-shipped-a-one-click-add-to-cursor-button-the-hard-part-wasnt-the-button-141m) *(3rd party)*).
- Add a "Recently connected" line ("Claude Code · 2 min ago · 3 sessions"), built from the `clientInfo` each MCP `initialize` sends. **This needs the server to record it**; today nothing in `lib/` or `server.js` keeps `clientInfo`.

**10. Settings marks what you changed.** VS Code puts a coloured bar beside each changed setting, "similar to modified lines in the editor". It has an `@modified` filter, and each setting's gear menu has Reset Setting and Copy Setting ID ([VS Code settings](https://code.visualstudio.com/docs/configure/settings)). Docker Desktop keeps Cancel and Apply & Restart at the bottom, and Apply stays disabled until something changes ([Docker 4.2](https://www.docker.com/blog/docker-desktop-4-2-release-save-your-battery-with-pause-resume-and-say-goodbye-to-the-update-pop-up/)).
For us:
- Every Uploads, Machine and Rojo setting that differs from its default gets a left bar and "Reset".
- A "Changed (4)" chip at the top lists them. That answers "what did I turn off?", which matters most for the safety switches (Lock uploads, Auto-approve when clear).
- This sits alongside Gemini's sticky unsaved bar.

---

## 1. Machines and Studios

Our job: three machines (hub, MacBook over SSH, a friend's PC over SSH), each connected / down / reconnecting / sign-in needed / behind on version, with the Studios open on each, restart, and error counts.

| Product | Pattern worth copying | Source |
|---|---|---|
| **Tailscale Machines** | LAST SEEN column: green "Connected" or a grey date. Version column with a **grey arrow (update) or red arrow (security update)**. Filter chips you can remove (`version:update-available`) that are saved in the URL. Recovery actions appear only in the state that needs them: "Temporarily extend key" only on expired devices, and "Reauthorize" when it's your own. A red Remove at the bottom of the ⋯ menu. | [filter](https://tailscale.com/docs/features/access-control/device-management/how-to/filter), [update](https://tailscale.com/docs/features/client/update), [key expiry](https://tailscale.com/docs/features/access-control/key-expiry) |
| **Portainer Home** | A strip reading "13 total · 11 up · 2 down" where **each count is a filter**. Cards with Up/Down/Heartbeat pills. Actions hidden when the environment can't be reached. | [Portainer home](https://docs.portainer.io/user/home) |
| **Buildkite agents** | States `connected / stopping / lost / never_connected`. Lost means no heartbeat for 3 minutes. **Draining is its own state.** Pause takes a timeout and an optional note. "Updated 15s ago" on every number. | [agent API](https://buildkite.com/docs/apis/rest-api/agents), [queue metrics](https://buildkite.com/docs/pipelines/insights/queue-metrics), [pausing](https://buildkite.com/docs/agent/self-hosted/pausing-and-resuming) |
| **GitHub self-hosted runners** | Two facts (connected, busy) become three words: **Idle / Active / Offline**, each defined in the docs. Offline lists its three possible causes. | [monitor runners](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/monitor-and-troubleshoot) |
| **Fleet hosts** | A separate **"Missing"** level for long-offline hosts. Each status option comes with its definition. A 30-day connectivity history grid per host. | [Fleet 4.22](https://fleetdm.com/releases/fleet-4-22-0), [Fleet 4.93](https://fleetdm.com/releases/fleet-4-93-0) |

What to copy: idea 2 above, plus:
- **A sign-in fix on the row that needs it.** On a signed-out Studio, put "Open Roblox Studio on Second PC and sign in" on that row only, as Tailscale shows "extend key" only where it applies. Opus already does this in Needs you.
- **Update arrows by the version.** Opus's "v2.0.25 ↑" and its Needs-you "igloo is behind [Update]" already match Tailscale. Copy the grey/red split if updates ever carry a security flag.
- **Counts that filter.** Gemini's clickable summary cards match Portainer. With three machines that's enough. Don't add a machine table.

## 2. Test copies

Our job: short-lived copies agents open on the Mac for playtests, with a limit on how many at once, closed afterwards. Sometimes one opens without MCP and won't close (see the concurrent-launch race).

| Product | Pattern worth copying | Source |
|---|---|---|
| **Docker Desktop** | Compose containers grouped under a parent row you can collapse, with **actions for the whole group**. Collapse state and columns are remembered. Health flags such as "Container keeps restarting". An "Only show running containers" toggle. | [containers](https://docs.docker.com/desktop/use-desktop/container/), [release notes](https://docs.docker.com/desktop/release-notes/) |
| **GitHub ephemeral runners** | One-job runners remove themselves. Offline ephemeral runners are cleaned up after 1 day instead of 14. | [runners](https://docs.github.com/en/actions/reference/runners/self-hosted-runners), [changelog](https://github.blog/changelog/2022-08-02-github-actions-remove-offline-self-hosted-runners/) |
| **Railway deployments** | A plain lifecycle (Initializing → Deploying → Active / Crashed → Removing → Removed). Removed items sit in a faded, collapsible HISTORY. | [Railway](https://docs.railway.com/deployments/reference) |
| **Buildkite queues** | Capacity in plain words: Connected = In use + Idle + Paused + Draining, and jobs "Scheduled (needs agent)". | [queue metrics](https://buildkite.com/docs/pipelines/insights/queue-metrics) |

What to copy: idea 6, plus:
- **Flag the problem case.** Show a copy that came up without MCP as "◐ Opened without connection · can't be closed by agents · Close". That's Docker's "keeps restarting" flag applied to our known launch race.
- **Show waiting playtests when full.** "1 playtest waiting for a free copy", like Buildkite's "Scheduled (needs agent)".

## 3. Approvals (Uploads)

Our job: batch requests, AI screening per image (clear / caution / violation), auto-approve and auto-decline rules, human approve/decline with a reason, 24 h expiry, agent cancel, a desktop notification, and signing with the active account.

| Product | Pattern worth copying | Source |
|---|---|---|
| **Stripe Radar reviews** | **Score chip plus level word**, with a plain-English message and the triggering rule next to the decision buttons. Keys printed on buttons (A / R), J/K to move between reviews. "Assign to me". A timeline that records every action. Rule metrics (how many reviews ended in approval) and **shadow-testing rules** against history. Honest "not evaluated" states. | [transaction reviews](https://docs.stripe.com/radar/transaction-reviews), [risk evaluation](https://docs.stripe.com/radar/risk-evaluation), [rules](https://docs.stripe.com/radar/rules) |
| **Hive Moderation dashboard** | A **three-band threshold slider** labelled by outcome (green no review / yellow needs review / red auto-moderate), the same split as our clear / caution / violation. A Review feed for decisions plus a Content feed of everything decided, automatically or by hand, for QA. Everything is logged. | [Hive blog](https://thehive.ai/blog/introducing-moderation-dashboard-a-streamlined-interface-for-content-moderation), [docs](https://docs.thehive.ai/docs/what-is-the-moderation-dashboard) |
| **Linear Triage** | 1 / 2 / 3 / H for accept / decline / duplicate / snooze. Declining asks for an optional reason. Keys follow the order of the buttons. **AI suggestions show their reasoning** with accept/dismiss, and can be set per team to show, hide or auto-apply. | [triage](https://linear.app/docs/triage), [triage intelligence](https://linear.app/docs/triage-intelligence) |
| **Claude Code / VS Code tool approval** | Allow once is the default. "Don't ask again" names its exact scope, and the saved rules are **listed and revocable**. Unattended runs deny instead of waiting. | [Claude Code permissions](https://code.claude.com/docs/en/permissions), [VS Code approvals](https://code.visualstudio.com/docs/agents/run/approvals) |
| **GitHub PR review / App Store Connect** | "Viewed" checkboxes for each file drive a progress bar and clear themselves when the file changes, like per-image review inside a batch. Merging takes two steps. App Store statuses have colours, and **"Developer Rejected"** is the submitter withdrawing it themselves. | [PR review](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/reviewing-proposed-changes-in-a-pull-request), [App Store statuses](https://developer.apple.com/help/app-store-connect/reference/app-and-submission-statuses) |

What to copy: ideas 1, 5 and 7, plus:
- **Per-image "looked at" ticks** in the detail window for caution batches. "Approve" becomes available once every caution image is ticked, like GitHub's Viewed progress. It can't be a stray click, and it doesn't need a confirm dialog.
- **Status colours:** yellow waiting, green uploaded, red declined or failed, **grey for cancelled by the agent or expired**. That's App Store's "Developer Rejected" idea. The current bands already make cancelled and expired `dim`. Keep it that way in any redesign.
- **The account on the button.** Gemini's "Approve as <Account>" is the strongest single safety pattern here. Nothing comparable does it better.

## 4. Activity and Logs

Our job: every agent tool call (tool, intent, machine, place, duration, ok/error, args/result; reads hidden by default), plus the raw log from the server and three machines.

| Product | Pattern worth copying | Source |
|---|---|---|
| **Datadog Log Explorer** | A facet sidebar with **counts for the current query**. Clicking a value's name shows only that value. Click any attribute to include or exclude it. **View in context.** **Patterns** group similar lines and highlight the parts that vary. | [facets](https://docs.datadoghq.com/logs/explorer/facets/), [side panel](https://docs.datadoghq.com/logs/explorer/side_panel/), [patterns](https://docs.datadoghq.com/logs/explorer/analytics/patterns/) |
| **Grafana Explore (Loki)** | A log-volume histogram above the lines. Colour by level. + and − buttons on fields. **Scrolling up pauses live mode.** Copy line, copy shortlink, show context. | [logs integration](https://grafana.com/docs/grafana/latest/explore/logs-integration/) |
| **Vercel runtime logs** | Log lines grouped under the request that produced them. A right-hand detail panel with an events timeline. "Show New Logs" instead of jumping the list. Shareable URL to an entry. | [runtime logs](https://vercel.com/docs/logs/runtime) |
| **Railway / Render** | Typed filters (`@level:error`, `-@service:x`, `status_code:/4../`). Right-click → View in context. Keys: `/` search, `Ctrl+Shift+C` copy visible. | [Railway logs](https://docs.railway.com/guides/logs), [Render logging](https://render.com/docs/logging) |
| **Langfuse / LangSmith** (agent traces) | A timeline bar per tool call showing its duration, so slow steps stand out. **An "Only" button next to TOOL** to see just tool calls. Saved filter views. | [Langfuse agent graphs](https://langfuse.com/docs/observability/features/agent-graphs), [timeline](https://langfuse.com/changelog/2024-06-12-timeline-view), [LangSmith filters](https://docs.langchain.com/langsmith/filter-traces-in-application) |

What to copy: ideas 4 and 8, plus:
- **Duration bars in Activity rows.** A thin bar in each row scaled to its duration (Langfuse), so a 90-second `run_playtest` stands out among 80 ms reads.
- **Group repeats.** "Get console output ×14 · agent · 3:02–3:09" collapses an agent's polling into one row you can expand (Datadog patterns). Today polling buries the calls that changed something.
- **Facet counts, not checkboxes.** Opus's "Changes · Everything · Failed" switch is right for the main choice. Add counts per machine and per tool (Datadog) instead of more toggles.

## 5. Tools list

Our job: about 155 per-machine switches plus gateway tools. A tool off on one machine is still served by the others, and the user mostly wants the few that are off.

| Product | Pattern worth copying | Source |
|---|---|---|
| **LaunchDarkly flags list** | **Environments as side-by-side columns**, each with its own "Off" filter. Save a set of filters as a shortcut. Search over name, key and description. | [flags list](https://launchdarkly.com/docs/home/flags/list) |
| **Unleash** | Checkbox selection with a **bottom bar for bulk enable/disable**. A Status column written as a sentence. | [Unleash 5.1](https://www.getunleash.io/blog/unleash-5-1-bulk-toggling-improved-login), [bulk API](https://docs.getunleash.io/api/bulk-toggle-features-environment-on) |
| **VS Code "Configure tools"** | Groups (built-in, per extension, per MCP server) with **tri-state checkboxes** that expand to single tools. An explicit cap ("more than 128 tools per request"). Saved separately for each remote host. **Turning a tool off is a different thing from requiring approval for it.** | [VS Code tools](https://code.visualstudio.com/docs/agents/run/tools) |
| **Claude connectors** | Each tool, or a whole category, set to **Always allow / Needs approval / Blocked**. Blocked tools are **greyed out, not hidden**. | [Claude custom roles](https://support.claude.com/en/articles/13930452-manage-custom-roles-on-enterprise-plans) |
| **GitHub fine-grained tokens** | Start empty and "Add permissions". The screen shows only what isn't the default. | [GitHub PATs](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) |

What to copy: idea 3, plus:
- **Group switches with counts.** Group by category (Gemini already does this) and give each group a tri-state switch per machine. "Asset uploads: 13/14 on win".
- **Never hide off tools.** In the "All" view, an off tool stays in its row, greyed out (Claude's Blocked).

## 6. Settings and Updates

Our job: machines (SSH), accounts (Open Cloud keys and cookies that never leave the process), upload rules, the screening model, timeouts, Rojo, git-based self-update, and a version per machine.

| Product | Pattern worth copying | Source |
|---|---|---|
| **VS Code Settings** | Search as you type. **A bar on each modified setting**, an `@modified` filter, and Reset / Copy Setting ID in the gear menu. | [settings](https://code.visualstudio.com/docs/configure/settings) |
| **Vercel env vars** | Secrets are **write-only once saved**. When editing, the current value is hidden: "Provide a new value to rotate the secret". `[REDACTED]` in logs, recorded in the audit log. | [sensitive env vars](https://vercel.com/docs/environment-variables/sensitive-environment-variables) |
| **Docker Desktop** | Cancel / **Apply & Restart** at the bottom, disabled until something changes. Settings search. The version and "Engine running" in the footer. The update pop-up was dropped for a badge on the Settings icon. In the tray, Restart becomes **"Update and restart"**. | [4.2 post](https://www.docker.com/blog/docker-desktop-4-2-release-save-your-battery-with-pause-resume-and-say-goodbye-to-the-update-pop-up/), [4.46 post](https://www.docker.com/blog/docker-desktop-silent-component-updates/), [release notes](https://docs.docker.com/desktop/release-notes/) |
| **Raycast** | Search across settings (Ctrl/⌘F) that jumps to the setting. The hotkey recorder flags conflicts in red and offers to take the key over. | [Raycast settings](https://manual.raycast.com/settings), [hotkeys](https://manual.raycast.com/command-aliases-and-hotkeys) |

What to copy: idea 10, plus:
- **"Set" and "Replace" for secrets.** Accounts already never send secrets to the window. Copy Vercel's wording: "Cookie · set (2 days ago) · Replace", never an empty-looking field.
- **Updates: a badge, not a pop-up.** Gemini's U1 (a neutral "Local changes" tag and a dot only for real updates) matches Docker. For the per-machine version, use Tailscale's arrows (see section 1).

## 7. Connect an agent and onboarding

Our job: point Claude Code, Codex, Cursor, VS Code and others at `http://127.0.0.1:4747/mcp`.

| Product | Pattern worth copying | Source |
|---|---|---|
| **Supabase MCP / Connect** | Clients grouped (CLI / IDE / Web), each with its **exact snippet, login step and "restart the client" note**. Options such as read-only change the generated URL. A Connect button on every page. | [Supabase MCP](https://supabase.com/docs/guides/getting-started/mcp), [Connect changelog](https://supabase.com/changelog/33035-developer-update-december-2024) |
| **Tailscale add device** | The first screen **fills itself in when the device connects**, so setup proves itself. | [quickstart](https://tailscale.com/kb/1017/install) |
| **ngrok** | A "Set up your coding agent" tab next to the human steps, with variants for Claude Code, Codex and Amp. The local inspector at :4040 lists requests with **Replay**. | [getting started](https://ngrok.com/docs/getting-started), [inspector](https://ngrok.com/docs/agent/web-inspection-interface) |
| **LM Studio server tab** | "Status: Running", a switch, and "Reachable at …" with copy, plus live developer logs underneath. Risky server options say so in their labels. | [server settings](https://lmstudio.ai/docs/developer/core/server/settings) |
| **Cursor / VS Code install links** | `cursor://…/mcp/install?name=&config=<base64>` and `vscode:mcp/install?{json}`. VS Code opens a review screen before installing. Wrap the link in `https://vscode.dev/redirect?url=…` on pages that strip custom schemes. | [VS Code MCP guide](https://code.visualstudio.com/api/extension-guides/ai/mcp) |

What to copy: idea 9. The existing dialog already has the endpoint, a tab per client and copy buttons, which matches Supabase. The missing parts are install links and proof that a connection worked.

## 8. Command menu, shortcuts, tray

| Product | Pattern worth copying | Source |
|---|---|---|
| **Superhuman** | The same key opens and closes the menu. **Every row shows its shortcut** "so you learn it for next time". Typo-tolerant search with aliases shown ("title (matching alias)"). | [Superhuman blog](https://blog.superhuman.com/how-to-build-a-remarkable-command-palette/) |
| **GitHub command palette** | Prefixes switch the mode (`>` commands, `#` issues, `@` users, `?` help). A breadcrumb shows the scope; Tab narrows it and Backspace widens it. | [GitHub palette](https://docs.github.com/en/get-started/accessibility/github-command-palette) |
| **cmdk** | Group headings, an Empty state, `keywords` for aliases, a stack of sub-pages (Esc or Backspace on an empty search goes back). | [cmdk](https://github.com/dip/cmdk) |
| **Docker / Tailscale tray** | The tray menu **starts with a coloured status line** ("Docker Desktop is running", "Tailscale · Connected", "This device: …"), then the main actions, then Quit. | [Tailscale Windows](https://tailscale.com/kb/1022/install-windows), [Docker 4.2 post](https://www.docker.com/blog/docker-desktop-4-2-release-save-your-battery-with-pause-resume-and-say-goodbye-to-the-update-pop-up/) |

What to copy:
- **Shortcuts in the menu.** Both redesigns have Ctrl+K and Opus has a `?` sheet. Add Superhuman's shortcut hint on every row, and aliases such as "approve", "uploads", "waiting" and "assets" all finding Uploads.
- **Tray.** Make the first menu line "● 3 machines connected · 2 uploads waiting", then Open, then Quit.

---

## Already covered by a redesign

Patterns from these products that one or both redesigns already have, so they need no new work:

| Pattern | Reference product | Where |
|---|---|---|
| One "needs you" inbox with a fix on each item | Sentry "For Review", Linear Triage | Opus Home › Needs you; Gemini "Needs attention" banners |
| Counts that are filters | Portainer, Fleet "Missing" card | Gemini clickable stat cards |
| Version arrow and "behind" in the inbox | Tailscale Version column | Opus "v2.0.25 ↑" and Needs you |
| Ctrl+K menu that only navigates | Linear, GitHub, cmdk | Both; Opus adds `?` |
| Collapsing short-lived items | Docker Compose groups | Gemini "3 test copies ▸" |
| Approve shows the signing account | (stronger than any comparable) | Gemini "Approve as <Account>" |
| Approve only when clear, otherwise Review | Linear auto-apply vs. suggest | Opus inline approve on Home |
| Sticky unsaved bar | Docker Apply & Restart | Gemini Settings |
| One page for calls and raw logs | Vercel request grouping | Gemini Activity › Calls / Raw logs |

## Gaps in this research

- No verified public screenshots for Parsec, Azure Content Safety Studio, Linear's Cmd+K, Supabase's Connect dialog, or GitHub's Idle/Active/Offline runner list (GitHub removed those images).
- Reddit's mod-queue help pages block automated fetching, so Reddit is left out.
- No product found documents an "inbox zero" empty state or desktop or taskbar notification behaviour in detail. The redesigns' own choices (Opus's single green "Nothing needs you" line, Gemini's centred "All caught up") stand on their own.
