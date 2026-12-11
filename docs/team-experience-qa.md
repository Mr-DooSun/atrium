# Team experience redesign: UX audit and acceptance matrix

**Baseline:** `4f7a52d` (`origin/main`, team composition review). The redesign concerns the team experience, not the Toolbox or ordinary agent session behavior. This document separates existing behavioral evidence from redesigned-screen acceptance. A test of an old screen or a mocked RPC is not evidence that the new rendered screen works.

## Journey audit

| Journey | Baseline friction | Redesigned experience |
| --- | --- | --- |
| Discover a team | A global directory, project menus, workspace panel, session panel, and session-row actions overlap. A new user cannot tell which is the main home. | Directory is the team home. Project/source-session shortcuts retain context but lead into the same creation flow. Active team title opens its dashboard; session rows open actual chats. |
| Find a team | Five overlapping categories, visible refresh, details disclosure plus a second manage action, repeated member counts and paths. | Two meaningful scopes (current and history) with clear status; search by team/project. One obvious row destination. Refresh on failure or secondary action. Lifecycle cleanup and clone remain available without crowding the list. |
| Start a new team | Long form requests goal, name, planner, separate leader, roles, limits and path before there is a plan. Two competing actions (save draft / generate team). | Goal and planner first, optional name. A single high-prominence "generate proposal" action; save draft a secondary action. Show project explicitly; details (provider parameters, limits, worktree path, source context) only on demand. |
| Source conversation | Raw session ID and full context can dominate before the goal is written. | Explain source context and whether it is included. Inclusion stays opt-in; editable preview on disclosure; a preview failure is recoverable and not silently substituted for approval. |
| Waiting for planning | Form stays long while planner status, retry, send, refresh and open conversation compete. | Focused progress view; real state, not a synthetic completion percentage. Show actionable recovery when blocked, unavailable or missing a proposal. |
| Proposal review | The same review exposes inline editor, manual editor, revision chat, approve/start and other buttons simultaneously. | Readable goal/team roster first; visually distinguish lead and role templates. Inline edits or a single editing mode; refinement secondary. One primary action to explicitly approve and start the exact reviewed revision. |
| Start and operate | Management is a series of cards with limits and raw values, every session's controls and message composer, repeated management header/panel links. | A visual graph of actual lead/member delegation is the main operational view. State and next action are prominent. Click a node for scoped details / open real chat. Configured but unlaunched roles are visibly distinct from actual sessions; history, worktrees, limits and risky operations are disclosed. |
| Finish or interrupt | Completion, pause/resume, replace leader, abort, retry and archive can receive similar visual weight. | Primary action follows lifecycle state. Completion report and explicit human confirmation are prominent when needed. Pause/stop/abort semantics remain distinct; destructive actions require precise target and consequences before confirmation. |
| Return to ended work | Inspection, cleanup and deletion require path and branch evidence scattered across rows; archived team rows can be mistaken for restorable ordinary sessions. | History remains discoverable. Worktree inspection and safe cleanup are contextual and show ownership/dirty/unmerged/in-use status; history is read-only unless explicitly supported. A cloned team is a new draft, not a restored old run. |

## Design invariants

- **Identity is explicit:** host + project + team + session/workspace IDs; never infer membership or delegation from titles, branch names or shared workspaces.
- **Truth over animation:** actual session states, parent member relationships and lifecycle revision drive the dashboard; a role template, queue reservation and persisted session are different objects. Avoid fabricated progress %, elapsed estimates or communication edges.
- **Action hierarchy:** one primary task per state. Secondary operations are discoverable, not merely removed. Disabled actions have a meaningful explanation or are omitted when irrelevant.
- **Approval is revision-bound:** confirm the exact displayed composition; incoming revisions or dirty/local changes invalidate approval; recovery never silently starts a newer plan.
- **Scope and concurrency:** busy guards prevent duplicate dispatch; stale/foreign RPC results cannot overwrite newer local state; lost subscription and offline states do not look like a healthy zero count.
- **Safety:** no automatic inclusion of source chat context, no implicit archive of unrelated sessions and no deletion of dirty, unmerged, in-use, unknown or non-owned worktrees.
- **Accessibility:** text labels for state (not color alone), focusable native buttons, selected/expanded states, logical tab order, keyboard activation, no graph-only route to a session, no clipped controls at compact widths or in translated strings.
- **Visual system:** host theme colors and readable contrast, coherent spacing/type hierarchy, dense list vs spacious detail page, horizontal overflow only for explicitly navigable content. Long names/goals/paths wrap or use intentional previews; text truncation must never hide the target of a confirmation.

## Acceptance matrix

Mark each row with actual commands, fixture identifiers or visual observations on the redesigned commit. Existing test references identify useful baseline coverage, not a blanket pass.

| ID | Scenario | Expected | Existing evidence / needed verification |
| --- | --- | --- | --- |
| E01 | Global team directory, project shortcut, workspace new tab, ordinary session source shortcut | Same creation UX; correct project/host; source-session context only when supplied | `team-create-screen.test.ts`, `client-team-sidebar.test.ts`; open each route in host |
| E02 | Current/history, search, empty directory, two projects with same team name | Distinct projects; terminal records excluded from current only; useful empty and no-results states | `team-directory.test.ts`, `team-lifecycle-regression.test.ts`; search and switch tabs visually |
| E03 | Project unavailable, cross-host identical IDs, loading/failed list and lost live stream | No foreign team leak; honest unavailable/stale state and retry; no invalid mutations | `team-create-screen.test.ts`, `team-directory.test.ts`, `team-view.test.ts`; mocked negative cases |
| C01 | Empty goal, missing/disabled provider/model, optional team name | Generate disabled or actionable validation; never silently substitute an unrelated profile | `team-create-screen.test.ts`, `team-ai-select.test.ts`, `team-provider-catalog.test.ts`; real empty form |
| C02 | Generate a plan with valid provider | Exactly one stable draft and planner; no leader/member before approval | isolated smoke, `team-create-screen.test.ts`; create manually |
| C03 | Source chat preview, include/exclude/modify, failure/retry | Opt-in off initially; only approved bounded context sent; identity safe | `team-create-screen.test.ts`; inspect source entry |
| C04 | Save and reopen draft; clone an ended/active team | Composition preserved; no shared old workspace/session/context on clone | `team-create-screen.test.ts`, `team-lifecycle-regression.test.ts`, `team-store.test.ts`; manual reopen/clone |
| C05 | Planner creating/running/blocked/failed/missing proposal | Truthful state; relevant retry/refinement/open conversation; no approval while prohibited | `team-create-screen.test.ts`, `team-refinement.test.ts`; observe actual planning transition |
| C06 | Proposal with multiple providers, roles, permissions, model and leader changes | Clearly identifiable roster; edit round trip; limits supported including unlimited; no duplicate roles | `team-ai-select.test.ts`, `team-create-screen.test.ts`, `team-model.test.ts`; inspect/edit proposal |
| C07 | Modify proposal then approve or request refinement; concurrent newer proposal | Dirty draft preserved; save/discard required; stale approval cannot proceed | `team-create-screen.test.ts`, `team-refinement.test.ts`, isolated smoke stale revision |
| C08 | User explicitly confirms a valid proposal | One transition to starting/active; planner archived; real leader and dedicated worktree | isolated smoke, `team-sessions.test.ts`, `team-operations.test.ts`; click and verify transition |
| D01 | Active team with actual leader/member(s), waiting role and queued requests | Visual distinction and count/date/status consistency; adjacency from real relationship only | `team-view.test.ts`, graph tests required; inspect fixture active team |
| D02 | Multiple/nested members, repeated role names, long names, past leader and planner | No identity collisions; true hierarchy; historical sessions out of active graph/count; readable compact fallback | graph tests required; resize with fixtures |
| D03 | Select and open session, send message, stop, retry, member archive | Real session opens with host scope; unavailable actions gated; destructive confirmation identifies exact session | `team-management-ui.test.ts`, `team-operations.test.ts`; UI chat and archive controls |
| D04 | Pause and resume, deferred launch, failed leader replacement | State-appropriate actions and revision-bound commands; paused does not generate new work | `team-management-ui.test.ts`, `team-operations.test.ts`; visual state changes |
| D05 | Active configuration edit vs new revision; existing used role removed | Retain existing role IDs; no operations on uncommitted/stale configuration | `team-management-ui.test.ts`, `team-create-screen.test.ts`; edit/return dashboard |
| D06 | Completion report, closing, closure blocker, retry | Completion needs explicit user confirmation; actual impacted sessions listed; truthful closure progress and retry | `team-management-ui.test.ts`, `team-operations.test.ts`, isolated smoke restart recovery |
| H01 | Archive member vs archive team from sidebar | Only member archived or entire explicit team; unrelated descendants preserved; no implicit ordinary restore | `team-archive-integration.test.ts`, `team-archive.test.ts`, `team-archive-rpc.test.ts`, isolated smoke archive preview |
| H02 | Ended safe/dirty/unmerged/in-use/non-Git worktree | Cleanup only confirmed safe targets; retain other paths; conflict/stale inspection blocks action | `team-directory.test.ts`, `team-cleanup.test.ts`, isolated smoke management |
| H03 | Delete ended record, stale revision, unresolved retained worktree | Record-only deletion only when backend permits; stale request and unsafe cleanup blocked | `team-directory.test.ts`, `team-operations.test.ts`, isolated smoke management |
| R01 | Plugin reload and isolated daemon restart | Persisted team identities, real session IDs, branches/worktree linkage intact | isolated smoke |
| V01 | Desktop wide (>1100 px) and narrow (<500 px, or compact host layout), dark/light | No overflow/overlap or unreadable text; expected controls reachable and modal scroll works | Real host screenshots and interaction; native sandbox unit tests do not establish layout |
| V02 | Korean and English, long names and goal, accessible controls | Labels fit or wrap; state legible without color; keyboard/focus order logical; graph has accessible session navigation | i18n tests; manual inspection |
| V03 | Console + daemon plugin logs during all above | No uncaught render/RPC/registration errors; controlled failures shown in UI | Real host devtools + exact runtime ID |

## Isolated runtime verification (no production data)

Prerequisites: installed Paseo binary (default `/Applications/Paseo.app/Contents/Resources/bin/paseo`), repository dependencies installed (`npm ci`), local branch pointing to the exact committed redesign. The smoke harness clones a **branch**, so passing a dirty working tree or an older branch doesn't test current changes.

```sh
npm run typecheck
npm run typecheck:tests
npm run sync:common -- --check
npm test
node scripts/team-isolated-smoke.mjs feat/team-experience-redesign --management --archive-rpc --hold-ui
```

The harness creates a fresh temporary HOME and PASEO_HOME, loopback daemon with an ephemeral port, copied plugin checkout and synthetic ACP providers. It exercises two teams and independent Git worktrees, proposal refinement/revision guard, archive preview and execution, replay rejection, restart recovery and cleanup safety. Never target an existing daemon or real account. The hold mode prints `UI READY: http://127.0.0.1:<port>/`, fixture identifiers and its own PID; it stays up for 20 minutes or until Ctrl-C/SIGTERM, then removes the fixture home. The branch needs to contain the final screen changes before this verification. If a test fails, record and fix the actual failure; do not rerun against a different branch or treat backend success as rendered UI proof.

Useful fixture data (all synthetic):
- `fixture-ui-active`: with `--archive-rpc`, an active lead and assigned Reviewer member in a separate Git worktree with a deliberate dirty file. Without that flag, a non-Git lead-only team with an unassigned Reviewer role is available for manual inspection.
- `fixture-ui-completion`: completion pending with actual report.
- `# Fixture UI user title`: unapproved draft with hand-authored prefix.
- Ended clean, unmerged and non-Git fixtures for history/cleanup.
- Project(s) in the fixture HOME, providers fixture-a / fixture-b.

Open URL in browser and select the Atrium Dev sidebar. Inspect the directory, open current fixture, select a graph node, open conversation, check secondary details, pause/resume, review completion confirmation (cancel first), switch to history, inspect worktrees. Create a separate disposable team with fixture provider and revise/approve it. Repeat key navigation after compact layout/dark theme. Check console; record screenshots/control states. To test destructive UI, use only a confirmed synthetic team; check actual subsequent lifecycle records and retained dirty work. Stop harness and observe cleanup messages when done.

## Repeatable browser acceptance run

The script `scripts/team-browser-smoke.mjs` drives the actual Paseo Web UI (not a component mock) and writes screenshots of the main journey. It verifies that the supplied loopback address belongs to the temporary fixture home with only the fixture ACP profiles before opening or mutating anything. It needs a fresh isolated daemon started with **both `--archive-rpc --hold-ui`** as above (`--management` additionally verifies explicit cleanup), Google Chrome installed, and a local Playwright Core installation. Step 03 opens the assigned Reviewer session and checks its task; plain `--hold-ui` creates only an unassigned role, so the browser runner rejects that fixture before launching Chrome. Use the fixture whose harness prints `UI BROWSER SMOKE: ready`. It does not modify ordinary user data, app preferences or the installed production plugin.

```sh
BROWSER_DEPS="$(mktemp -d)"
npm install --prefix "$BROWSER_DEPS" playwright-core
# Use the exact URL and HOME printed by team-isolated-smoke.mjs in another terminal.
ATRIUM_PLAYWRIGHT_DIR="$BROWSER_DEPS" node scripts/team-browser-smoke.mjs \
  'http://127.0.0.1:PORT/' 'UI_HOME' /tmp/atrium-team-browser-evidence
```

The runner exercises the Korean locale, wide and compact widths, light/dark themes, explicit review/approval, real ACP fixture role/session creation, nested delegation and running-to-idle observation. A screenshot is not a synthetic mockup. All fixture data is deliberately generated for this test.

## Verified result (2026-12-10)

Implementation tested from the isolated folder-source plugin at `e05c021` (production code at `111e6dc`); subsequent commits changed documentation and browser-test selectors only. The user’s existing worktrees and installed plugin were not modified.

| Acceptance group | Evidence |
| --- | --- |
| E01–E03: entry, scope, discovery | Actual project menu, ordinary source-session row menu, native workspace New tab, and directory all open the same creation UI. Atrium Dev's nested sidebar hides ended teams, preserves distinct member worktrees and opens the team map via the leader shortcut; the separate row still opens the chat. Current/ended search scopes and project routing are tested by directory, sidebar, and creation tests, including duplicate names, unavailable projects, foreign hosts and lost streams. |
| C01–C08: creation/repair/review | Actual browser flow with fixture providers: empty goal disabled; select profile; generate a real proposal; edit an instruction; only Save and Discard appear while dirty; save and explicitly approve in compact sheet; persisted leader becomes active. Additional actual no-proposal recovery: open saved draft, planner returns without proposing, manual roster edit, save, Start becomes enabled. Actual cloned ended configuration has no workspace, planner, leader or member. Source context disclosure is opt-in. Revision, profile errors, retry, limits and pending/edit races have targeted tests. |
| D01–D06: operating | Actual UI selected a member, inspected its true task, paused and resumed team, and sent fixture messages to launch three roles plus a nested reviewer under the designer. Verified persisted membership has exactly those four members and the fourth has a parentMemberId. Running frontend node and its connecting edge appeared blue; the live label/counter returned to idle without refresh. Actual completion dialog was cancelled, reopened and confirmed, ending the team and archiving the lead. Replacement, stop/retry, conflict, configuration approval and closure retries have targeted management and backend tests. |
| H01–H03: closure/history/worktree safety | Actual sidebar member archive confirmation states the target and that the team and worktree are retained. Reopened actual team remained active after only its member disappeared from the active graph; the dirty fixture file was verified present and the member record archived. Actual completion moved the team to ended history. Actual ended inspection and clone were exercised; backend isolated smoke verifies clean/dirty/unmerged/non-Git, wrong scope, stale revision, retained worktree, explicit cleanup and record-only deletion. |
| R01: persistence | Isolated daemon and plugin reload/restart smoke preserved independent Git branches, roster identities and closure recovery. |
| V01–V03: visual/locale/runtime | Actual Paseo 0.20.2 Web UI at 1440×1000, 1440×1200 and 420×900, Korean and English, dark and light. Native compact bottom sheet and fixed footer inspected. Graph and roster remain scrollable at small widths. Nine locale resource tables checked. Browser runner passed with no console/page errors; isolated plugin status was running with no load errors. Physical mobile hardware and arbitrary custom themes were not exercised. |

Automated gates: `npm run typecheck`, `npm run typecheck:tests`, `npm run sync:common -- --check` and `npm test` passed (963 Atrium + 307 Toolbox = **1,270 tests**, zero failures). Isolated lifecycle smoke and the browser acceptance runner both passed, with no production data or real provider usage. The graph is driven by actual persisted state, not simulated progress; the test ACP provider is deterministic to make the end-to-end checks reproducible.

### Actual screenshots

These are captured from the isolated host, with synthetic names and data. The dark map highlights a truly running member; the light map is the same real team after it returned to idle.

- [Current team directory](team-experience-evidence/team-directory.png)
- [Goal step](team-experience-evidence/create-goal.png)
- [Wide proposal review](team-experience-evidence/proposal-review.png) · [compact proposal review](team-experience-evidence/proposal-compact.png)
- [Recovered proposal](team-experience-evidence/recovered-proposal.png) · [source-context opt-in](team-experience-evidence/source-context.png)
- [Running delegation map](team-experience-evidence/dashboard-running.png) · [light map](team-experience-evidence/dashboard-light.png) · [compact map](team-experience-evidence/dashboard-compact.png) · [English map](team-experience-evidence/dashboard-english.png)
- [Session inspector](team-experience-evidence/session-inspector.png)
- [Member archive confirmation](team-experience-evidence/member-archive-confirm.png) · [active team after member archive](team-experience-evidence/member-archive-result.png)
- [Ended history](team-experience-evidence/ended-history.png)
