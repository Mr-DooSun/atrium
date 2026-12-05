# Subagent timeline probe (2026-12-05)

Method: real agents started with `paseo run --new-workspace local --cwd /tmp/atrium-probe/proj`. Claude was `claude-opus-5-5`, Codex was `gpt-6.2-sol`. I read the timeline with `paseo logs <id> --json [--tail N]` every 4–8 s and saved the snapshots.

`paseo logs` is the **projected** view, the same one `server/chat.ts` uses, so it shows what Atrium sees. I did not run the SDK directly, so I did not capture raw `seq`/`epoch` values.

## Answers

**Are `description` and `subAgentType` filled?**
- Claude: both are filled. `subAgentType` is `Explore` or `general-purpose`, and `description` is the short task text.
- The one exception is a transient first emission with `detail.type:"unknown"` (see sample A). It has no `subAgentType`, but `detail.input.description` and `detail.input.subagent_type` are there.
- Codex: both are filled, but the fields are swapped. `subAgentType` holds the task label ("Count f1") and `description` holds an id-like string ("count_f1"). Two extra `sub_agent` items had `subAgentType:"Sub-agent"` and no `description` (probably wait/close calls).

**Does `status` go running → completed?**
- Only for **foreground** subagents (`run_in_background:false`).
  - The item is first emitted as `running` with `detail.type:"unknown"`, then re-emitted as `running` with `detail.type:"sub_agent"`.
  - It then flips to `completed`, with the same `callId`.
  - Observed: running for about 25 s on a `sleep 30`.
- **In this environment Claude's Agent tool defaults to background mode.**
  - Paseo marks the item `completed` immediately, a few seconds after launch, while the subagent keeps working for another 10–40 s.
  - The model told me this itself: "In this environment the default is background".
  - Result: `status` cannot be used as a "currently running" signal for background subagents. In my first two runs every subagent was already `completed` by the first poll, including the `sleep 25` and `sleep 40` ones.
- The tool-call `name` is **not stable**. The same call appeared as `Agent` and as `Task` in different snapshots (the same `callId` was `Task` while running and `Agent` when finished). Don't key on `name`; key on `detail.type === "sub_agent"`.

**Failed or canceled**
- I canceled a running foreground subagent with `paseo stop`.
  - The item went to `status:"canceled"` (`detail.type` stayed `sub_agent`).
  - A **second item with the same `callId`** was then emitted: `name:"tool"`, `status:"failed"`, `detail:{type:"unknown",input:null,output:null}`, and `error.content` was a long "tool use was rejected… stopped while running" text. It is about 1 KB.
  - So a canceled call is represented twice. Merging by `callId` is required, and the later `failed` item has no description.
  - I didn't produce a genuine failure.

**Can parallel calls be told apart? Updated in place or re-emitted?**
- Yes. Each call has a stable `callId` (`toolu_…` for Claude, `call_…` for Codex).
- Updates are re-emitted items with the same `callId`. They are not separate `seq` rows and not new ids. The projected tail replaces the earlier item in place (it stays at its original position).
- The `callId`-keyed transitions (unknown/running → sub_agent/running → completed, or → canceled plus a `failed` duplicate) must be handled by upsert-by-`callId`, not append. Check that `toChatItem` keeps `callId` as the key.
- Item order in the timeline is launch order, not completion order.

**What does `childSessionId` point to?**
- It was **never set** in any sample (Claude or Codex). There is nothing to open.

**Size of `log` / `actions[]`**
- They were always `""` and `[]`, in every sample, for both providers, including completed calls. Nothing needs trimming today.
- Keep a defensive cap anyway (the type allows an unbounded `log`).
- The largest field I saw was `error.content` on the failed duplicate (about 1 KB).

**Do subagent internals leak into the parent timeline?**
- No. The parent timeline has only the `sub_agent` tool-call item plus the parent's own messages. There are no inner tool calls or messages from the child.
- Completion of a background subagent shows up only as later parent `assistant_message`s ("Two of the three have finished…"). There is no structured completion event on the parent timeline.

**Codex**
- Codex emits `sub_agent` items (name `Sub-agent`), all `completed`, with the field quirks above. Both subagents completed without a visible `running` state in my polls (a short task, so this is not conclusive).

## Raw samples (trimmed)

A. Claude, first emission of a foreground call (transient):
```json
{"type":"tool_call","callId":"toolu_01BWkGfJYruzEpjtSmKKX6Kr","name":"Agent","status":"running","error":null,
 "detail":{"type":"unknown","input":{"description":"Sleep 10 then say A","subagent_type":"general-purpose"},"output":null}}
```

B. Claude, same kind of call, running, then completed (`log` is `""`, 0 bytes; `actions` is `[]`):
```json
{"type":"tool_call","callId":"toolu_01KS3SikPUzMhdMy5MY1S1TD","name":"Agent","status":"running","error":null,
 "detail":{"type":"sub_agent","subAgentType":"general-purpose","description":"Sleep 30 then say C","log":"","actions":[]}}
```
The same payload came later with `"status":"completed"`.

C. Claude, canceled (the first item was named `Task` while running; the `canceled` one is `Agent`), then the duplicate:
```json
{"callId":"toolu_01NoBTswA528CNhVQRofME8Q","name":"Agent","status":"canceled",
 "detail":{"type":"sub_agent","subAgentType":"general-purpose","description":"Sleep 60 then say D","log":"","actions":[]}}
{"callId":"toolu_01NoBTswA528CNhVQRofME8Q","name":"tool","status":"failed",
 "detail":{"type":"unknown","input":null,"output":null},
 "error":{"type":"tool_result","content":"The user doesn't want to proceed with this tool use… [~1 KB]"}}
```

D. Codex:
```json
{"callId":"call_94cfdc37de7140cebc6da3eb115292d5","name":"Sub-agent","status":"completed","error":null,
 "detail":{"type":"sub_agent","subAgentType":"Count f1","description":"count_f1","log":"","actions":[]}}
{"callId":"call_20f42ed393d248f1a2a5a7b43208cbe8","name":"Sub-agent","status":"completed","error":null,
 "detail":{"type":"sub_agent","subAgentType":"Sub-agent","log":"","actions":[]}}
```

## SDK notes for the server role

Paths are under `node_modules/@getpaseo/`.

- **Reading a timeline:** `paseo.agents.ref(id).timeline.refetch({direction, cursor, limit, projection, wholeTurns})` (`client/dist/index.d.ts:278-297`).
  - `direction` is `tail` | `before` | `after`, and `cursor` is `{epoch, seq}` (`protocol/dist/messages.d.ts:3071-3095`).
  - It **can read only the tail**: `direction:"tail", limit:N` (used at `server/chat.ts:91`; older pages at `server/chat.ts:238`).
- **Live updates:** `timeline.subscribe(handler)` (`client/dist/index.d.ts:297`).
  - It delivers live events only, with no history. After a reconnect it emits `subscription_restored` and you must refetch. `replacement` invalidates the epoch.
  - Atrium handles this in `server/chat.ts:117-175`, with the pending buffer and snapshot-then-append logic at `:86-115`.
  - `DaemonClient.observeTimeline(agentIds[])` (`client/dist/daemon-client.d.ts:1065`) can observe many agents at once, but it is not on the plugin handle.
- **Agent running/idle for many agents:**
  - `paseo.agents.list({filter, includeBackground, page})` (as at `server/chat.ts:256`), and `list({subscribe:{}})` returns a subscription (`client/dist/index.d.ts:394-401`).
  - `paseo.agents.subscribe(handler)` receives `agent_update` (`client/dist/index.d.ts:251-257, 408`).
  - Status values: `initializing | idle | running | error | closed` (`protocol/dist/agent-lifecycle.d.ts:1`).
  - The handle also exposes `status`, `activeTurn`, `pendingPermissions` (`client/dist/index.d.ts:333-355`).
- **Authoritative subagent lifecycle exists, but may not be reachable from plugins:**
  - **`DaemonClient.listProviderSubagents(parentAgentId)`** and `fetchProviderSubagentTimeline(parent, subagentId)` (`client/dist/daemon-client.d.ts:1048, 1064`).
    - The protocol has an `agent.provider_subagents.update` push.
    - Each subagent carries `id`, `parentAgentId`, `parentSubagentId`, `title`, `description`, **`status: running|completed|failed|canceled`**, `createdAt/updatedAt`, `toolCallId` (which should match the timeline `callId`) (`protocol/dist/messages.d.ts:14075-14100`).
    - Capability flags: `providerSubagents`, `projectedSubagentTimeline`, `providerSubagentNesting` (`:8481-8486`).
  - **`agent.backgroundWork`** (list/subscribe/stop) is exposed on the plugin handle (`client/dist/index.d.ts:300-322, 355`).
    - Items are `{id, kind, description, command?, startedAt, canStop?}` (`protocol/dist/messages.d.ts:14105`).
    - This is likely the right way to see *background* subagents that are still running. I did not test it (the plugin SDK is not runnable from the CLI).
  - Neither `listProviderSubagents` nor `fetchProviderSubagentTimeline` appears on `PaseoAgentHandle`. I could not confirm they are reachable from a plugin.
  - Plugin providers can also report `session.opened` with `parentSessionId` and `toolCallId` (`plugin/dist/server/provider.d.ts:606`).

## Surprises / design implications

1. Claude's background-by-default Agent calls are marked `completed` immediately by Paseo. The timeline alone cannot show "still running" for them. A "running" row would need `backgroundWork`, `listProviderSubagents`, or a heuristic: the parent agent is `running`/has an active turn and a later assistant message mentions pending work (fragile).
2. Tool-call `name` flips between `Agent`, `Task` and `tool`. Key on `detail.type` and `callId`.
3. A canceled call produces a second `failed` item with the same `callId` and no description. Dedupe by `callId`.
4. `childSessionId`, `log` and `actions` are never populated, so a light row only has `subAgentType`, `description` and `status`.
5. Codex swaps the meaning of `subAgentType` and `description`, and adds label-less `Sub-agent` items. Use `description ?? subAgentType`, and skip items with neither.
6. `paseo run --cwd` is ignored when run from inside an agent. It takes the caller's workspace unless `--new-workspace local` is given. My first attempt landed in the Atrium repo workspace; I stopped and deleted it before it did anything.

## Cleanup

Both probe agents were deleted (`paseo delete`). The two local workspaces `/tmp/atrium-probe/proj` (created by `--new-workspace local`) were not archived; they are only a temp dir. Snapshots are in `/tmp/atrium-probe/snaps`.

## Background work follow-up

Method: `/tmp/atrium-probe/sdk/probe.mjs` and `probe2.mjs` use `createHostClient("127.0.0.1:6767")` from `@getpaseo/client/dist/node` and `createPaseoApi(daemon)`. The latter is the same `PaseoApi` a plugin receives. Every 3 s the script recorded `agent.backgroundWork.list()`, `agent.refresh()`, the timeline tail, and `daemon.listProviderSubagents(parent)`. It also subscribed to `backgroundWork.subscribe` and the timeline.

Run 1: a Claude agent (opus 5.5) launched 3 background subagents ("sleep 20/40/60") and 1 foreground Explore subagent. Run 2: a Claude agent with 2 background subagents ("sleep 15/30") plus a Codex agent with 2 subagents, observed through `api.observeEvents`.

### Bottom line

1. **`agent.backgroundWork` does NOT list background subagents.**
   - It lists only shell commands and monitors, i.e. the `sleep` commands that the subagents themselves backgrounded.
   - `kind` was `shell` (`sleep N`) or `monitor` (the model's own wait helper).
   - Nothing in it carries the subagent's description or the timeline `callId`. Do not use it to detect subagents. If you did, you would also have to filter out the shell items.
2. **The authoritative source is provider subagents** (`DaemonClient.listProviderSubagents` and the `agent.provider_subagents.update` event stream).
   - Each item has:
     - `id == toolCallId == the timeline sub_agent callId` (`toolu_…` for Claude, and `call_…` for Codex's `toolCallId`);
     - `description` (equal to the timeline `description`);
     - `title` (the subagent type, e.g. `general-purpose`);
     - `status: running | completed | failed | canceled`;
     - `createdAt` and `updatedAt`;
     - `subtitle` (e.g. `general-purpose · Opus 5.5 · Medium · 31.4k tokens`).
   - Statuses were accurate in time. In run 1, X20 `running` → `completed` at 15:20:47, 21 s after its start. In run 2, Y15 completed at 15:23:40.85, which is about 17 s after creation. This contrasts with the timeline, which says `completed` after about 1 s.
   - One caveat: the "sleep 60" subagent was marked `completed` after about 3 s. That subagent started its own background sleep and returned early, and the model later reported X60 when its own background sleep finished. So provider status means "this subagent's turn finished". It does not mean "its backgrounded work finished".
3. **A plugin can reach it through `paseo.observeEvents`.**
   - `PaseoApi` (`client/dist/index.d.ts:496-506`) has no `listProviderSubagents` or `fetchProviderSubagentTimeline`, and the plugin context type is `{paseo: PaseoApi}` (`plugin/dist/server/contracts.d.ts:9`). So the one-shot list call is not available.
   - But `observeEvents` is exposed (same place) and accepts `"agent.provider_subagents.update"` and `"agent.background_work.update"` (`protocol/dist/messages.d.ts:5041-5061`).
   - Usage: `const sub = paseo.observeEvents(["agent.provider_subagents.update"]); sub.subscribe({ snapshot, update })`. It works, and it fires for **all agents**, with no per-agent filter. The `snapshot` callback gives only `{requestId, subscriptionId}`, not the current state. You get only changes after subscribing (no initial list), so it must be combined with the timeline `callId`/status for anything already running, or be started before the agent runs.
   - Updates are `kind:"upsert"` (a subagent descriptor) or `kind:"timeline"` (the subagent's **internal timeline item, with `seq`/`epoch`**). The latter is high-volume and should be ignored or dropped before it reaches the client.
   - `DaemonClient.listProviderSubagents` itself works fine from a plain client script, so it exists in the package. I did not find it on `PaseoApi`.
4. **Parent status:** the parent does **not** stay running while subagents run.
   - Run 1: the parent went `running` → `idle` (`activeTurn:null`) at t=21 s, while the X20 subagent was still `running` (until 47 s) and the shell items were still alive.
   - The parent flips back to `running` with an `autonomous-turn-…` when a background result arrives (observed at t=18 s and at t=30 s).
   - So "parent running" is not a usable proxy for "has live subagents".
5. **Background items disappear when their work finishes**, with `bwCount.count` falling accordingly (0 → 2 → 3 → 1 → 0). The `sleep 40` shell item left the list between 30 s and 54 s, and the last one at about 75 s. I did not pin it to the exact second (3 s polling). The `backgroundWork.subscribe` callback fired 10 times in run 1 and repeated the same list often (it fires more than once per change), so dedupe by item ids.
6. **Snapshot field:** `agent.refresh()` snapshots have `backgroundWork: {count}` (absent at first, then present). It counts shells and monitors only.
7. **Shells are listed** (that is all that is listed), so any use of `backgroundWork` must filter by `kind`. For subagents it is the wrong source anyway.

### Codex

- `agent.backgroundWork.list()` returned `[]` for the entire run (24 polls), even while two subagents ran with `sleep 20` shells.
- Provider subagents work for Codex. `listProviderSubagents` and the event stream gave `provider:"codex"`, `title:"Sleep one"`, `description:"sleep_one"`, `status: running → completed`, and `toolCallId: call_…` (matching the timeline `callId`). So the Codex field quirk is the same here as on the timeline: description is an id-like string.
- Codex's subagent `completed` is accurate in time (running about 25 s here).

### Raw samples

`backgroundWork` item (shell started by a Claude subagent; the first emission had no `command`):
```json
{"id":"by2tnx0up","kind":"shell","description":"Wait 40 seconds in background","command":"sleep 40",
 "canStop":true,"stopToken":"18a06419-9f90-4920-b6da-bcece245db75","startedAt":"2026-12-04T15:20:30.286Z"}
{"id":"b4m28ii02","kind":"monitor","description":"wait for background sleep 40 to finish","canStop":true}
```

Provider subagent (Claude), `running` then `completed`. The id equals the timeline `callId`:
```json
{"id":"toolu_01GNbTWsCyE8xZnBzSE7HdWj","parentAgentId":"6f3150b5-…","provider":"claude","title":"general-purpose",
 "description":"Sleep 20 then say X20","status":"running","createdAt":"2026-12-04T15:20:26.069Z",
 "updatedAt":"2026-12-04T15:20:27.101Z","toolCallId":"toolu_01GNbTWsCyE8xZnBzSE7HdWj","cwd":null,
 "subtitle":"general-purpose · Opus 5.5 · Medium · 26.7k tokens","parentSubagentId":null}
… later: "status":"completed","updatedAt":"2026-12-04T15:20:47.897Z", subtitle "… 31.4k tokens"
```

Event stream (`observeEvents`) messages:
```json
{"type":"agent.provider_subagents.update","payload":{"kind":"upsert","subagent":{"id":"01a241a7-1d31-7000-b1b9-6a7d9cc991a0",
 "parentAgentId":"f4fdbec0-…","provider":"codex","title":"Sleep one","description":"sleep_one","status":"running",
 "toolCallId":"call_208b6786fe984802bb4b619e27620bb5", "...":"..."},"subscriptionId":"…"}}
{"type":"agent.provider_subagents.update","payload":{"kind":"timeline","parentAgentId":"b0d46759-…","subagentId":"toolu_0166Vn4c…",
 "provider":"claude","item":{"type":"user_message","text":"Run `sleep 15` via the Bash tool…"},"seq":1,"epoch":"096c19e1-…"}}
{"type":"agent.background_work.update","payload":{"agentId":"b0d46759-…","items":[{"id":"b23nj5433","kind":"shell",
 "description":"Wait 30 seconds in background","canStop":true,"stopToken":"…","startedAt":"…"}]}}
```
`agent.background_work.update` carries the full list for one agent each time (an empty `items` is also sent), so it can serve as an all-agents push instead of per-agent `backgroundWork.subscribe`.

Timeline vs provider status for the same call (run 1, `callId …E7HdWj`, the 20 s subagent): the timeline said `completed` at about 1 s (t=8 s); provider status said `running` until t=30 s (15:20:47).

### Design implications

- For "is this subagent still running", subscribe to `paseo.observeEvents(["agent.provider_subagents.update"])` once on the server and keep `Map<parentAgentId, Map<toolCallId, descriptor>>`.
  - Ignore `kind:"timeline"` rows.
  - Join with the timeline `sub_agent` item by `callId === toolCallId`.
  - Seed state for subagents already running at plugin start from the timeline (provider status is unavailable then; treat the timeline status as final only for foreground items, or accept "unknown").
- The same stream works for Codex. Claude and Codex both supply `description` and `status`, so no per-provider status code is needed, only the Codex label quirk.
- Do not rely on parent `status`, `activeTurn` or `backgroundWork.count` for subagent activity.

### Cleanup

I deleted all three probe agents (`probe-claude2`, `probe-claude3`, `probe-codex2`), and the two earlier ones remain deleted. All five `/tmp/atrium-probe/proj` workspaces are archived. Probe scripts and outputs are in `/tmp/atrium-probe/sdk/`.
