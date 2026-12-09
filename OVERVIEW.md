Atrium is for people who run many agents at once in Paseo. It adds an agent tree sidebar where agents started by other agents nest under their parent, and where the built-in subagents of Claude Code and Codex show as small rows under the agent that launched them while they run. The Panes screen opens many agent chats side by side in a split view. MCP management, plugin management and usage limits now live in a separate plugin, Atrium Toolbox (see [Moved to Atrium Toolbox](#moved-to-atrium-toolbox)).

## Agent tree sidebar

Turn it on under Settings, Sidebar, Sidebar view, Atrium. Sub-agents show under the agent that started them, at any depth, even when they run in their own worktree workspace. Rows show the provider and whether an agent is running, waiting for permission or failed.

- Each Git session shows its branch under its title, with one color per linked worktree. Paseo’s default sidebar can also show the badge from its Show menu.
- Each project header shows a tile with the project's first letter in the project's own color. The project's panes show the same tile, and Hidden projects shows it faded.
- Drag projects and sessions to set your own order, which every client sees. On mobile, long-press a project header instead.
- Rename a workspace; the name is saved as its Paseo title, so every client shows it.
- Organize project folders on the same host under named, colored project group headers. Choose a group from a project header, drag a folder onto another group header, or edit membership with checkboxes. Name and color changes save immediately. Fold each group and its folders independently, and drag group headers or member folders to reorder them.
- Group the sessions you pick, from any project, under names of your own at the top of the sidebar. Add a session from its row's group button (long-press menu on mobile); it moves out of its project into the group, with the sessions under it, and shows its project's name. Take it out and it goes back. Fold, rename, reorder or delete a group from its header; deleting a group only puts its sessions back. Every client sees the same groups.
- Collapse all, at the top of the list, folds every agent or workspace row that has sub-sessions or built-in subagents at once; Expand all opens them again. Projects, session groups and General keep their own fold. The ⋯ next to it holds Start parent rows collapsed, a setting for this device: such rows start folded, including ones that get their first child later, and a row you open by hand stays open. Opening a session that sits under a folded row opens the rows above it. A folded project or group header counts its top-level sessions.
- Hide a project from the Atrium sidebar and bring it back from Hidden projects. Its workspaces, sessions and files remain available in Paseo. Archiving a session also archives its workspace when nothing else runs there. The sidebar then opens Paseo's New Workspace composer for the same project.
- Recently archived, at the bottom of the sidebar, lists the last three sessions archived in the past day, each with Restore. In Paseo, closing an agent's tab (Cmd+W included) archives and stops it; Restore brings it back with its conversation and opens it. A session archived within the last minute is highlighted and the section opens by itself. A sub-agent archived with its parent shows under the parent's row only. If the session's workspace was archived too, the restored session may stay out of the tree until the workspace is restored in Paseo.
- Delete a session for good from its row, or delete a project from Paseo from its header. Both ask first and say the delete can't be undone. Deleting a session removes it and its sub-sessions, with their conversation history, and leaves their files on disk. A workspace the delete leaves without a session is archived too, so it doesn't linger in Paseo's sidebar; an empty worktree goes with its folder unless it has uncommitted changes, in which case it stays. Deleting a project removes it from Paseo, archives its workspaces and sessions and stops their terminals; its folders stay on disk. Atrium refuses either delete while a session in it is running, refuses a project delete while one of its checkouts has uncommitted changes, and only deletes on the host its daemon runs on.
- Chats that belong to no project live in a General section pinned at the bottom. General shows three recent chats by default. Use its gear to change the preview count or Show more to see the rest. Filter by host to narrow the list. A chat can be deleted for good from its row, the same way as a session in the tree. An empty host offers to start a chat; on a remote host its chat folder must already exist. Collapsed workspaces show how many sessions they hide. On web and desktop, folded rows and sections stay folded across reloads.

## Built-in subagents

Claude Code's Agent tool and Codex's subagents run inside the agent that started them, so Paseo does not show them as sessions of their own. Atrium lists them as small rows right under their parent, both in the agent tree and under chats in General, with the subagent's type and task and a mark for running or failed. Several parallel subagents show as several rows, up to six per parent, and any beyond that count as "more running".

- Finished subagents fold into one line that counts them (for example "Subagents done: 3"). A failed one stays visible as its own row for ten minutes first, up to 20 per parent. The line counts up to 50 and disappears 30 minutes after the parent's last subagent ends.
- Select a row to open the parent agent in Panes, scrolled to that subagent's call when it is in the loaded part of the chat.
- Collapsing the parent hides its rows. A collapsed parent, project or General section still shows as running while one of its subagents runs, unless something there needs attention first, such as a permission request or a failure.
- These rows are read-only. They have no menu, drag or delete, and they do not count as sessions when you archive or delete.
- Rows cover agents on the host the plugin runs on.

Limits: a subagent counts as done when its own turn ends, which can be before a command it started in the background finishes. A subagent with no news for two hours is shown as done; this is a guess for a missed finish, and the row comes back if the subagent reports again. After the plugin restarts, or after more than 10 minutes with no app connected, background Claude subagents that are still running show as done, because Paseo's timeline marks them finished about a second after launch; a reload or reconnect within 10 minutes keeps them running. After a reconnect, a subagent that finished while no app was connected can keep showing as running for about 11 minutes, and one waiting more than 10 minutes on a single long command can show as done early. Subagents older than the parent's last 50 timeline entries are not found. Nested subagents (a subagent that starts another) are not shown. For Codex only the subagent's title is shown, because the description Codex reports is an identifier.

## Panes

The Panes screen puts the chats of many agents next to each other, across projects. Drag a session out of the sidebar to add it, or use the Command Center. On mobile, use the long-press menu.

- Parents and their sub-agents stay together and share a color.
- Each pane shows its project's tile before the project name, in the same color as the project's sidebar header, so you can see which project a pane belongs to. The family color frames the pane; the project color stays in the tile.
- Each active pane has its own text box. Messages join an active turn, and panes keep the chat history available when a session becomes read-only. Panes show who sent instructions to a sub-agent. When an agent asks something, the pane answers it in place: pick options or type an answer to a question, approve or reject a plan, allow or deny a tool call. Each pane also links to the original Paseo chat.
- Tool calls show what they ran or touched (the command, the file, the query) and how they went; runs of tool calls fold into one line. To-do lists show as checklists and reasoning stays folded until opened.
- On a wide screen the panes fill the screen without scrolling. Drop a session (or drag a pane by its grip) onto the left, right, top or bottom edge of a pane to split it there; drag the lines between panes to resize them, and double-click a line to share the space equally. Sub-agents open below their parent. On a phone, panes sit in a row and page sideways.
- Select a pane to make it active. Maximize it to read one conversation, then restore the split. Rebalance arranges the sessions in a grid. Save a split view by name to reopen the same set of conversations and their layout, or place the saved split beside the selected pane. Chats that are already open keep their positions.
- While using the Panes screen, Cmd/Ctrl+1 through 9 selects a pane by position. Cmd/Ctrl+Shift+[ and ] step through the panes.

## Moved to Atrium Toolbox

The `/mcp` and `/plugins` screens and the usage cards for additional Claude and Codex accounts moved from Atrium to Atrium Toolbox (`mr-doosun/atrium-toolbox`), a separate plugin you can install from the same plugin registry. Update Atrium first, then install Atrium Toolbox; the usage cards keep their order, hidden state and sidebar pins. Atrium no longer registers `/mcp` or `/plugins`, so Atrium Toolbox's commands are the ones that open. A notice about the move appears once at the top of the Atrium sidebar, new installs included; after you close it, it stays hidden on that device. The notice is removed in the second minor version after this one.

## Setup

Requires Paseo 0.16.1 or later. Only the tree needs to be turned on (see above); panes work right away.

- Worktree badges need `git` on the daemon host and are left out without it.
- Deleting sessions and projects uses the `paseo` CLI on the daemon host.

The sidebar and panes are available in English, Korean, Japanese, Simplified Chinese, Spanish, French, Portuguese (Brazil), Russian and Arabic, following the app language.

## Data access and limits

Atrium runs on the daemon host with your user's permissions. It sends nothing to its author and collects no telemetry.

**Network requests the plugin makes**

- The team management panel reads the selected host’s team, role, task, completion report, session and owned-worktree records and displays the actual workspace and branch from Paseo snapshots. User actions send exact team/session IDs, revision-checked team commands or configuration edits, or message text and a retry ID through the corresponding team RPC.
- The sidebar subscribes to the daemon’s own team snapshots to show team names, roles, status and waiting assignments alongside the existing actual agent and Worktree hierarchy. It drops the display on disconnection and retries the same host.
- The team configuration screen reads registered provider/profile IDs, display labels, model choices, reasoning options and execution modes from the selected host’s Paseo provider catalog. It sends team goals, role instructions, selected AI IDs, permissions, limits and planner messages to that host through team RPCs. It does not read raw daemon authentication configuration.
- Team operations reserve session and worktree IDs in the local team store before making SDK creation requests. Planner proposals update the draft only; starting the coordinator requires explicit user approval. The coordinator and approved roles can read their own team roster, request approved members within the configured limits and send messages within the team. Agent lifecycle events refresh the stored status and may admit an already requested team member when there is capacity. For a pending send, the completed turn's recent timeline may be read to match the exact message ID; timeline text is neither retained by Atrium nor sent elsewhere. Paused, completion-pending and closing teams do not admit queued work. Pausing a team stops its sessions; resuming permits queued work and allows the coordinator or user to send continuation messages to stopped sessions. Limits apply to Atrium-managed collaboration; ordinary Paseo sessions and direct messages are outside the managed queue.
- The team session adapter uses the selected host’s Paseo SDK to resolve provider models, create sessions and workspaces, verify team ownership, send messages and archive sessions. Session metadata carries the team, project, session and role identifiers.
- Team draft RPCs check project and workspace ownership against the selected Paseo daemon before saving, and send stored team snapshots only to the connected Paseo app on request.

- Panes reads timelines, parent links and open permission requests through the Paseo daemon. Answering a request in a pane sends your choice (the picked options or typed answer, or the selected action) to the agent through Paseo's agent API, the same answer Paseo's own chat sends. The `chat.send` RPC passes message text and the host and agent IDs to the daemon. It checks the target host, agent, workspace and project before sending the text through Paseo’s agent API. On the server, pane sends are text only and steer active turns.
- While at least one Paseo app has the sidebar open, the plugin keeps one daemon event subscription for built-in subagents. It carries every agent's subagents: their IDs, parent agent, provider, type, description, status, times and token use, and the subagents' own messages. The messages are discarded on arrival. When the subscription starts, Atrium lists the host's agents and reads the last 50 timeline entries of each agent that is running or was updated in the last 30 minutes; it does the same when an app returns after the last one left. When the subscription reconnects, it reads the last 50 entries again only for parents with a running subagent and for parents whose earlier read failed. Every 60 seconds it refreshes each parent it still tracks, to forget archived or deleted ones; it also retries timeline reads that failed, and after a reconnect re-reads the timeline of a parent whose running subagent the provider has been silent on for 10 minutes. At most four of these reads run at once. When the last app disconnects, the subscription closes at once; what Atrium knows stays in memory for 10 minutes, so a reload or short disconnect does not lose it, and is then cleared. The result is sent to the connected Paseo app, which may run on another device: per parent, up to six running and 20 failed rows (call ID, type, task text of at most 120 characters, status, time), the total running count, and the done counts with the time of the last finish. Nothing is written to disk or sent anywhere else.
- General reads chat and workspace metadata across the app's configured Paseo hosts. Starting a chat uses that host's existing connection to open its chat project.
- Recently archived lists up to 50 closed agents per online host, archived ones included, through the app's connection to that host, and keeps the list live while the sidebar is open: each agent's ID, title, archive time and labels. Nothing is stored. Restore, only when you press it, reloads that agent through Paseo's agent API, which takes it out of the archive.

**Commands it runs on the daemon host** (separate processes, no shell, each name, source and option value passed as its own argument)

- After the user confirms team completion, only a team-owned worktree is considered for cleanup. The daemon enumerates all relevant agents and workspaces, resolves canonical paths and checks Git ownership, branch, base, cleanliness and whether HEAD is already included in the target branch, using read-only `git rev-parse`, `worktree list`, `symbolic-ref`, `show-ref`, `check-ref-format`, `ls-files`, `merge-base` and `status` in the expected project/worktree. The worktree is retained on uncertainty, unmerged work, ignored/untracked files, unusual index flags, submodules, foreign usage or ownership mismatch. Eligible workspaces are archived through the Paseo SDK; no forced Git removal is performed. Paseo does not supply an atomic archive precondition, so external changes after the final check remain an SDK limitation.

- When a team session is stopped, the adapter verifies the exact agent ID with the daemon-local Paseo CLI and invokes `stop <agent> --json` for that agent.

- Read-only `git` (`rev-parse`, `worktree list`, `symbolic-ref`, `for-each-ref`) in each session's folder for worktree badges and the default branch. It runs against the session's folder, not any `GIT_DIR` or similar variables set for the daemon, and each folder's answer is reused for a few seconds.
- Only after you confirm a delete in the sidebar: the Paseo CLI with the daemon's own home (`paseo --home $PASEO_HOME`). It reads `inspect <agent> --json`, `project ls --json` and, when a workspace folder is unknown, `workspace ls --background --json`, then runs `delete <agent> --json` for the session and each sub-session, or `project delete <project> --json`. After a session delete it archives each workspace left without a session through the daemon API, first running the same `git status` in a worktree's folder. Before a project delete it runs `git status --porcelain --untracked-files=all --ignore-submodules=none` in each workspace folder, without taking optional locks. The daemon API also lists agents and workspaces, archived and background ones included, to check that nothing is running.

**Files it reads**

- Atrium checks `$PASEO_HOME/server-id` when the daemon API cannot provide its host ID for worktree badges, project visibility changes or pane messages.

**Files it writes**

- Paseo saves the last selected planner, lead and role AI configuration for team creation in this plugin’s device settings, scoped to the selected host. Only provider/profile, model, reasoning and mode IDs are stored, without authentication credentials.
- `$PASEO_HOME/atrium/team/<host-hash>.json` stores the daemon’s team records, including names, goals, role instructions, task and launch reservations, selected provider/profile IDs, model and reasoning options, execution limits and permissions. Writes are revision-checked and atomic. No authentication credentials are read or stored.

- `~/.paseo/atrium/project-order.json` (or under `$PASEO_HOME`) stores project and session order, `hiddenProjects`, a list of host and project IDs, `groups`, each a name you chose with the session IDs in it, and `projectGroups`, containing each group’s ID, display name, host ID, member project root paths and optional color choice. Deleting a project removes its entries and group membership for that host. If the file does not exist yet, an earlier version’s `nested-agents/project-order.json` in the same daemon home is copied once.
- The daemon stores its own open agent references, pane dimensions, tile arrangement and focused pane in `$PASEO_HOME/atrium/pane-layout/<host-hash>.json` (under `~/.paseo` by default). The client reads and saves this through the pane layout RPCs. On first use it can initialize the layout from the existing device state.
- Web and Electron use local storage for folded sidebar rows and the rows you opened by hand, open panes, pane widths, focus, tile arrangement and named split views. Views spanning multiple hosts are kept on the device. Paseo saves the General preview count, Start parent rows collapsed and whether you closed the Atrium Toolbox move notice in the plugin's device settings.
- The `~/.paseo-chat` folder for General chats.

**Safeguards and limits**

- Panes show agents of the host the plugin runs on. Agents from other hosts open in Paseo instead.
