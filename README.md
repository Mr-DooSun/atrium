# Atrium

A Paseo plugin with an agent tree sidebar and split-view panes for working with many agents at once. Agents started by other agents nest under their parent, even in another worktree of the same project, and Claude Code and Codex subagents show as rows under their parent. Panes open many agent chats side by side. Atrium also provides agent team management, named project and session groups, Collapse all with an option to start parent rows collapsed, and worktree badges.

> **MCP, plugins and usage limits moved to [Atrium Toolbox](https://github.com/Mr-DooSun/atrium/blob/main/plugins/atrium-toolbox/README.md).** The `/mcp` and `/plugins` screens and the usage cards for additional Claude and Codex accounts are now a separate plugin, `mr-doosun/atrium-toolbox`. Update Atrium first, then install Atrium Toolbox (see [Install](#install)).

![Organize projects and sessions, and create a chat or team from the sidebar](assets/listing-02-project-sidebar.jpg)

![Monitor parallel agent chats in split-view panes](assets/listing-03-panes.jpg)

![See the whole agent team at a glance: a node graph with a color per role](assets/listing-00-agent-teams.jpg)

![Choose AI provider profiles and models for each team role](assets/listing-01-team-profiles.jpg)

## Features

- **Agent tree sidebar.** Workspaces and agents as a tree built from Paseo's parent agent records; within one project, agents in their own worktrees show under the agent that started them. Drag projects and sessions to reorder them (long-press menu on mobile), rename workspaces, archive sessions, remove projects from the sidebar and add them again without unregistering them, and keep project-less chats in a pinned General section. Connected hosts have a section even when they have no workspaces.
- **Built-in subagents.** Claude Code Agent-tool and Codex subagents appear as small rows under the agent that started them, with their type and task while they run. Select one to watch it live in a read-only subagent panel inside the parent's pane, with no message box, which closes a few seconds after the subagent finishes. Finished and failed ones leave the sidebar, and their history stays in the parent's chat. See [OVERVIEW.md](OVERVIEW.md#built-in-subagents).
- **Panes.** A split view that puts the chats of many agents next to each other, across projects. Drag a session out of the sidebar to add it, split or maximize panes, and save a split view by name. See [OVERVIEW.md](OVERVIEW.md#panes).
- **Collapse all.** Choose Collapse all from the ⋯ menu beside Add to fold visible rows with sub-sessions or built-in subagents. A device setting starts such rows collapsed. Rows you open by hand stay open, and opening a session under a folded row opens the rows above it.
- **Project aliases.** Rename a project from its ⋯ menu; the actual folder name remains visible below.
- **Project groups.** Bundle project folders on the same host under a named, colored header. Add or remove folders with checkboxes, drag folders into groups, and change names or colors immediately.
- **Session groups.** Put the sessions you pick, from any project, under names of your own at the top of the sidebar; every client sees the same groups.
- **Worktree badges.** A linked Git worktree shows its branch and a colored bar on session rows. A folder with a distinct name gets its own badge. Select the session's ⋯ menu to see line counts when the worktree has changes.
- **Agent teams.** Create independent teams from a project or session menu, with an AI-assisted plan using the host’s available Claude, Codex and other provider profiles, chat-based proposal refinement, your explicit approval, and an editable choice of provider, profile and model for each role. New teams receive their own Git branch and worktree automatically (ordinary folders use the project path), and can delegate across additional worktrees; manage their roles, execution limits, messages and completion from Atrium. Each role is either a pool (a new member per independent or parallel task) or a single owner that receives follow-up work by message, and the sidebar groups same-role members into one `Role ×N` row showing each request ID. If you switch a running team session to another Claude or Codex account or model (for example when a usage limit is reached), it stays in its team, and the team map shows the account it actually runs on next to the approved one. The team lead always talks to you in your own language, whatever language its members use among themselves. Each team keeps a task ledger that the lead and members update as they work; the lead can report completion only when every task is done or dropped with a reason, and a lead or member whose context is compacted gets a brief with its role, goal and tasks so the work carries on. Open **Agent Teams** in the sidebar header to browse current and ended teams across projects, create a team in a selected project through a goal-first guided flow, or open its live delegation map. The map opens first and fits the whole team on one screen as a node graph (lead → members → their members), with a muted color per role shared with the compact view and each session's provider mark (Claude, Codex, Antigravity); select a node to inspect or open the conversation. The Agent Teams list draws every project's teams on one zoomable, draggable grid canvas, an area per project. Regular sessions that start child sessions also show up as read-only automatic teams, so ad-hoc multi-agent work gets the same map. Closing a team preserves worktrees and conversation history. Clean, merged team-owned worktrees can be removed through a separate explicit cleanup action when no session or terminal occupies them. See [OVERVIEW.md](OVERVIEW.md#agent-teams).

The sidebar, panes and team controls are available in English, Korean, Japanese, Simplified Chinese, Spanish, French, Portuguese (Brazil), Russian and Arabic.

See [OVERVIEW.md](OVERVIEW.md) for the full description.

## Requirements

- Paseo 0.16.1 or later.
- For stopping team sessions, deleting sessions and projects, and archiving or deleting chats with no project: the `paseo` CLI installed on the daemon host.
- For team-owned worktree cleanup and worktree badges: `git` installed on the daemon host. Without it the sidebar works as usual, just without badges.

## Install

From the Paseo plugin registry:

```bash
paseo plugin add mr-doosun/atrium
```

Or install directly from Git:

```bash
paseo plugin add git:Mr-DooSun/atrium
```

You can also paste either identifier into **Settings → Plugins → Plugin source** and select **Install plugin**.

Atrium switches the sidebar to its agent tree the first time it runs on each device. To go back to Paseo's own sidebar, or on Paseo versions before the sidebar view picker came to plugins, use **Settings → Sidebar → Sidebar view**. Atrium picks only once per device, so your choice sticks. Panes work without further setup.

For `/mcp`, `/plugins` and the usage cards, install Atrium Toolbox after updating Atrium:

```bash
paseo plugin add mr-doosun/atrium-toolbox
```

Or from Git: `paseo plugin add git:Mr-DooSun/atrium:plugins/atrium-toolbox`.

## Data access

Atrium runs on the daemon host with your user's permissions and sends no telemetry. In short:

- It talks only to the Paseo daemon and the Paseo hosts the app is connected to.
- It runs read-only `git` for worktree badges and team cleanup checks, and uses the `paseo` CLI for requested team stops, confirmed deletes and the session checks before an archive or a delete. Eligible team-owned workspaces are archived through Paseo, never forcibly removed by Atrium.
- When you start a team from a session, it reads recent conversation text for an editable preview. Only context you choose to include is persisted and sent to the selected planner and leader providers through Paseo.
- It reads `$PASEO_HOME/server-id` when needed for the host ID, and persists team records under `$PASEO_HOME/atrium/team/` alongside its existing sidebar, pane and chat data. It uses registered Paseo provider/profile identifiers and advertised model, reasoning and mode choices, not authentication credentials.

The complete list of commands, files and network requests is in [OVERVIEW.md, Data access](OVERVIEW.md#data-access-and-limits). What Atrium Toolbox reads and runs is in [its overview](plugins/atrium-toolbox/OVERVIEW.md#data-access-and-limits).

## Development

```bash
npm install
npm run typecheck
npm test
```

Tests use Node's built-in test runner (`node --import tsx --test tests/*.test.ts`) with fixtures and temporary directories.

To try a local checkout, install its absolute path on the daemon host:

```bash
paseo plugin install /absolute/path/to/atrium
```

Branching, release and review rules are in [RELEASING.md](RELEASING.md).

## License

[MIT](LICENSE)
