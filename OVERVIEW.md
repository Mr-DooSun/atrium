Atrium is for people who run many agents at once in Paseo. It adds an agent tree sidebar where agents started by other agents nest under their parent, and where the built-in subagents of Claude Code and Codex show as small rows under the agent that launched them while they run. The Panes screen opens many agent chats side by side in a split view. Atrium also shows usage limits for your extra Claude and Codex accounts, and its `/mcp` and `/plugins` screens manage MCP servers and plugins for Claude Code, Codex and Antigravity.

## Agent tree sidebar

Turn it on under Settings, Sidebar, Sidebar view, Atrium. Sub-agents show under the agent that started them, at any depth, even when they run in their own worktree workspace. Rows show the provider and whether an agent is running, waiting for permission or failed.

- Each Git session shows its branch under its title, with one color per linked worktree. Paseo’s default sidebar can also show the badge from its Show menu.
- Each project header shows a tile with the project's first letter in the project's own color. The project's panes show the same tile, and Hidden projects shows it faded.
- Drag projects and sessions to set your own order, which every client sees. On mobile, long-press a project header instead.
- Rename a workspace; the name is saved as its Paseo title, so every client shows it.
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

## Usage for additional accounts

Paseo's usage panel covers your default Claude and Codex accounts. Atrium adds a card for each other account configured as a Paseo provider, for example a custom provider that extends `claude` with its own `CLAUDE_CONFIG_DIR`. The Claude profiles and Codex profiles sources preserve the configured profile names. A card shows the plan, the 5-hour, weekly and model-specific limits with reset times, and local token totals. On Paseo 0.17.1, the quota window length and observation time also support Paseo’s usage forecasts. More detail is in [the usage monitor notes](https://github.com/Mr-DooSun/atrium/blob/main/docs/usage-monitor.md).

## MCP and plugin toolbox

In an agent chat, `/mcp` and `/plugins` open full screens in place of the providers' own commands. The Command Center has the same items.

- `/mcp` lists, adds and removes MCP servers for Claude Code, Codex and Antigravity. For Claude-hosted connectors it offers to continue sign-in in the browser. For other servers it shows how to sign in with the provider's CLI.
- `/plugins` manages Claude Code, Codex and Antigravity plugins by profile. Claude Code and Codex have searchable catalogs and installed lists. Claude Code also supports enabling, disabling and updating plugins, and Antigravity supports enabling and disabling them. You can install from a GitHub URL or local folder for Antigravity, or from a marketplace not added yet for Claude Code.
- The Paseo tab directs you to the selected host’s Settings → Plugins, where Paseo handles browsing, installation and updates.
- Each account is its own profile, and one change can run on several profiles. Every change asks for confirmation first. Plugin and marketplace changes and MCP additions also show the exact command for each profile, its source and any warnings; removing an MCP server shows a warning instead of a command.

## Setup

Requires Paseo 0.16.1 or later. Only the tree needs to be turned on (see above); panes, usage cards and the toolbox work right away.

- The toolbox uses the CLIs installed on the daemon host: `claude`, `codex` and `agy`. A missing CLI shows as not installed.
- Worktree badges need `git` on the daemon host and are left out without it.
- Usage cards need the extra account configured as a Paseo provider and logged in.

The sidebar, panes and toolbox are available in English, Korean, Japanese, Simplified Chinese, Spanish, French, Portuguese (Brazil), Russian and Arabic, following the app language.

## Data access and limits

Atrium runs on the daemon host with your user's permissions. It sends nothing to its author and collects no telemetry. Account emails appear on usage cards and in the toolbox. MCP environment values and headers are not sent to the app, and the toolbox masks tokens and other secrets it finds in command output.

**Network requests the plugin makes**

- Each additional Claude account's OAuth token goes to `https://api.anthropic.com/api/oauth/usage` to read its limits, at most once a minute per account. Redirects are refused, and the token is not logged, stored or returned to the app.
- Panes reads timelines, parent links and open permission requests through the Paseo daemon. Answering a request in a pane sends your choice (the picked options or typed answer, or the selected action) to the agent through Paseo's agent API, the same answer Paseo's own chat sends. The `chat.send` RPC passes message text and the host and agent IDs to the daemon. It checks the target host, agent, workspace and project before sending the text through Paseo’s agent API. On the server, pane sends are text only and steer active turns.
- While at least one Paseo app has the sidebar open, the plugin keeps one daemon event subscription for built-in subagents. It carries every agent's subagents: their IDs, parent agent, provider, type, description, status, times and token use, and the subagents' own messages. The messages are discarded on arrival. When the subscription starts, Atrium lists the host's agents and reads the last 50 timeline entries of each agent that is running or was updated in the last 30 minutes; it does the same when an app returns after the last one left. When the subscription reconnects, it reads the last 50 entries again only for parents with a running subagent and for parents whose earlier read failed. Every 60 seconds it refreshes each parent it still tracks, to forget archived or deleted ones; it also retries timeline reads that failed, and after a reconnect re-reads the timeline of a parent whose running subagent the provider has been silent on for 10 minutes. At most four of these reads run at once. When the last app disconnects, the subscription closes at once; what Atrium knows stays in memory for 10 minutes, so a reload or short disconnect does not lose it, and is then cleared. The result is sent to the connected Paseo app, which may run on another device: per parent, up to six running and 20 failed rows (call ID, type, task text of at most 120 characters, status, time), the total running count, and the done counts with the time of the last finish. Nothing is written to disk or sent anywhere else.
- General reads chat and workspace metadata across the app's configured Paseo hosts. Starting a chat uses that host's existing connection to open its chat project.
- Recently archived lists up to 50 closed agents per online host, archived ones included, through the app's connection to that host, and keeps the list live while the sidebar is open: each agent's ID, title, archive time and labels. Nothing is stored. Restore, only when you press it, reloads that agent through Paseo's agent API, which takes it out of the archive.
- For a Claude-hosted connector, the daemon passes the Claude authorization link to the Paseo client. The client opens it on `claude.ai` only when you select the browser sign-in action.

**Commands it runs on the daemon host** (separate processes, no shell, each name, source and option value passed as its own argument)

- Each profile's own CLI with that profile's environment: `claude` (`auth status`, `mcp`, `plugin`, `plugin marketplace`), `codex` (`login status`, `mcp`, `plugin`, `plugin marketplace`) and `agy` (`--version`, `plugin`). Listing runs when a screen opens; changes run only after you confirm. These CLIs may contact their own services, for example to check MCP servers or download plugins.
- For a Claude-hosted connector, `claude mcp login --no-browser -- <name>` requests an authorization link using the selected profile after you confirm.
- Plugin changes: `claude plugin install`, `uninstall`, `enable`, `disable` and `update` (with `-s` for the scope, and `--marketplace` when the marketplace is not added yet) and `claude plugin marketplace add`, `remove` and `update`; `codex plugin add` and `remove` and `codex plugin marketplace add`, `remove` and `upgrade`; `agy plugin install`, `uninstall`, `enable` and `disable`.
- Read-only `git` (`rev-parse`, `worktree list`, `symbolic-ref`, `for-each-ref`) in each session's folder for worktree badges and the default branch. It runs against the session's folder, not any `GIT_DIR` or similar variables set for the daemon, and each folder's answer is reused for a few seconds.
- Only after you confirm a delete in the sidebar: the Paseo CLI with the daemon's own home (`paseo --home $PASEO_HOME`). It reads `inspect <agent> --json`, `project ls --json` and, when a workspace folder is unknown, `workspace ls --background --json`, then runs `delete <agent> --json` for the session and each sub-session, or `project delete <project> --json`. After a session delete it archives each workspace left without a session through the daemon API, first running the same `git status` in a worktree's folder. Before a project delete it runs `git status --porcelain --untracked-files=all --ignore-submodules=none` in each workspace folder, without taking optional locks. The daemon API also lists agents and workspaces, archived and background ones included, to check that nothing is running.
- On macOS, `/usr/bin/security find-generic-password` to read an additional Claude account's login from the Keychain.

**Files it reads**

- `~/.paseo/config.json` (or `$PASEO_HOME/config.json`) to find the configured providers. Atrium checks `$PASEO_HOME/server-id` when the daemon API cannot provide its host ID for worktree badges, project visibility changes or pane messages.
- Claude account state comes from `.claude.json` in the config directory, with `~/.claude.json` as a fallback when no config directory is set. Atrium reads `oauthAccount` for email, organization and plan metadata and hashes `accountUuid` with `organizationUuid` to identify duplicate accounts. For additional accounts it reads token counts from session logs under `projects/` and, outside macOS, the OAuth login from `.credentials.json` in the credential directory.
- Codex account state comes from `auth.json` in each config directory. Atrium decodes local token claims for email and plan. For duplicate detection it hashes `tokens.account_id` (or `chatgpt_account_id` from the ID token) together with the ID token’s `chatgpt_user_id` (or `sub`). The two `chatgpt_*` fields come from the ID token’s `https://api.openai.com/auth` claim. For additional accounts it reads token counts and limit snapshots from logs under `sessions/`.
- Toolbox, Claude Code: `.claude.json` in the profile's config directory (or `~/.claude.json`) and the chat folder's `.mcp.json` (MCP names only); `plugins/known_marketplaces.json` in the config directory and each added marketplace's `.claude-plugin/marketplace.json` (plugin names, versions, authors, homepages, categories, licenses).
- Toolbox, Codex: the chat folder's `.codex/config.toml` (names only).
- Toolbox, Antigravity: `~/.gemini/antigravity-cli/settings.json` and the two `mcp_config.json` files listed below.

**Files it writes**

- `~/.paseo/atrium/project-order.json` (or under `$PASEO_HOME`) stores project and session order, `hiddenProjects`, a list of host and project IDs, and `groups`, each a name you chose with the session IDs in it. Deleting a project removes its entries for that host. If the file does not exist yet, an earlier version’s `nested-agents/project-order.json` in the same daemon home is copied once.
- The daemon stores its own open agent references, pane dimensions, tile arrangement and focused pane in `$PASEO_HOME/atrium/pane-layout/<host-hash>.json` (under `~/.paseo` by default). The client reads and saves this through the pane layout RPCs. On first use it can initialize the layout from the existing device state.
- Web and Electron use local storage for folded sidebar rows and the rows you opened by hand, open panes, pane widths, focus, tile arrangement and named split views. Views spanning multiple hosts are kept on the device. Paseo saves the General preview count and Start parent rows collapsed in the plugin's device settings.
- The `~/.paseo-chat` folder for General chats.
- Antigravity's `~/.gemini/config/mcp_config.json` or `<project>/.agents/mcp_config.json`, only when you add or remove an Antigravity MCP server.

**Files the CLIs write when you confirm a plugin change** (Atrium does not edit them)

- Claude Code: user scope changes `settings.json` in the profile's config directory, project scope the chat folder's `.claude/settings.json`, local scope its `.claude/settings.local.json`. Installing from a marketplace not added yet also adds it to the profile's user settings. Plugin files go to `plugins` in the profile's config directory.
- Codex and Antigravity store plugins in their own locations.

**Safeguards and limits**

- The Toolbox validates sources for the provider that accepts them. It checks source formats such as marketplace names, GitHub URLs and existing local directories, and masks credentials in displayed URLs and command output.
- Usage discovery compares extra profiles with the default and daemon-configured Claude and Codex homes. It groups matching homes and matching hashed account identities. If the identity fields are missing, the config directory is the fallback. The raw account IDs and Codex tokens stay on the daemon host.
- Claude limits come from Anthropic's usage endpoint; accounts that use an API key, a custom base URL, Bedrock, Vertex or Foundry show no limits, and an expired login shows Paseo's re-login prompt.
- Codex limits come from the newest snapshot in local session logs, shown with the time it was recorded; they can be out of date, and a window past its reset time shows 0%.
- Panes show agents of the host the plugin runs on. Agents from other hosts open in Paseo instead.
- Codex MCP servers are user scope only. The toolbox shows sign-in steps for MCP servers that require authentication in the CLI. Antigravity plugins are browsed in Antigravity itself.
