# Changelog

All notable changes to Atrium are recorded here. Atrium Toolbox has its own
[CHANGELOG](plugins/atrium-toolbox/CHANGELOG.md). The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/). Before 1.0, bug fixes go in a patch release (0.1.x), and new
features or behavior changes go in a minor release (0.2.0).

## [Unreleased]

## [0.57.0] - 2027-01-01

### Changed

- A team made by another program on this computer no longer stays stopped after a usage limit whose reset time nobody knows. Atrium tries it again an hour after the last limit, then after 2 and 4 hours, then every 5 hours, and starts at an hour again once a turn finished on that profile. Each try is one message to go on; the original instruction is not sent again. A reset time that becomes known, or another listed profile that renews first, is used instead. The count and the next time survive a restart. Nothing is tried after a cancel, during a pause, or once you or another tool went on with the session; turning the switch off ends the wait for good, also when it is turned on again. While it waits, the team status still reports `needs-person` with `reset-unknown`, as in 0.56.0, and `external.info` names the new behaviour as `limit-retry`. **A team that 0.56.0 left stopped for this reason can start working again by itself after the update**, at once if its last limit is more than an hour ago.

## [0.56.0] - 2027-01-01

### Added

- Other programs on the same computer can run agent teams: create one, read its status, message its lead, cancel it and close it. These teams start and close without your approval; teams made by people are approved as before. It is off until you turn on the switch under Settings → Plugins → Atrium → External programs, and Paseo notifies you when it is turned on. **These agents run without anyone watching, by default in the mode that asks for no permission, in any project and with any AI profile**, so turn it on only if you trust the programs on this computer. Atrium does not check who calls: while it is on, any process that can reach the Paseo daemon can use it. A program names itself, which keeps the teams of several programs from being mixed up by mistake; under one name there can be five open teams. A program can close a team only after its lead reported completion or after cancelling it, and never while a session works. Conversations and unmerged worktrees stay. The status names the team's folder and the branch checked out there at that moment, also after the branch was switched or Paseo restarted. How to call it: [docs/external-team-api.md](docs/external-team-api.md) (Korean).
- Teams made by another program on this computer go on after a usage limit. With Paseo 0.23 or later a stopped session moves to the next profile the program listed and keeps its session, team tools and worktree; it never moves to a profile outside that list. With earlier versions, or when all listed profiles are used up, it waits for the reset and then goes on. The original instruction is not sent again, only one message to read the team briefing and the ledger. The wait survives a restart and ends with a cancel, a pause or when the switch is turned off. `external.info` names what works as `limit-resume` and `profile-switch`, and the team status reports the wait in `limit`. Teams you make yourself behave as before.

### Fixed

- With Paseo 0.23, a team on another host can be approved and sent messages again, and Atrium notices what its sessions do. Before, most requests after the first ended with an error, because Paseo 0.23 closes a request's connection once it is answered and Atrium went on using it.
- With Paseo 0.23, a closed or cancelled team's temporary folder is cleaned up again, by itself and with the cleanup button. Before, it was kept with "Atrium couldn't check whether the folder is safe to delete."
- With Paseo 0.23, closing a team whose sessions had been archived before removes its merged, clean worktrees, and reading the list of teams brings them up to date even where no screen is following them.
- After Paseo restarts, the disk usage list names the branch of a team's own worktree even if no app has looked at that worktree yet.

## [0.55.0] - 2026-12-30

### Added

- When Atrium cannot tell whether a message to a team session arrived, the team screen says so, names the session and the message, and offers **Release** after you checked the conversation. Releasing asks for confirmation, works only while the session is at rest, and sends nothing again. If the team changed since the confirmation was opened, it has to be confirmed again. A message still waiting in Paseo's queue can arrive later even so.

### Fixed

- A team no longer stays "working" for good because of a message that Paseo refused or whose sending got no clear answer, including teams an earlier version left that way. Atrium looks for that very message in the session's conversation: if the session answered it, or if its ID was already used for another text and Paseo therefore refused it, the session is free again, and the team can be approved and archived. A message that was refused is noted in the plugin log, without its text. If the conversation shows neither, nothing is guessed: the team shows "Check delivery" instead of "working", and approval and archiving wait until you release the message.
- `team_message` tells its sender when an earlier message to the same session is still unconfirmed (`message-unconfirmed`) and to repeat the message later under the same ID, instead of a general `request-conflict`. The same ID with another text is answered with `message-id-used` in that case too.
- A message that was never confirmed to a session that no longer exists does not keep its team from being archived.
- Approving a completion report no longer ends a session that went to work while the approval was being checked. All sessions are looked at once more right before, and one that starts even later is archived once it rests. **Retry closing team** still closes it at once.

## [0.54.1] - 2026-12-30

### Fixed

- A project removed from the sidebar comes back when a workspace is added to it later, also when an agent, the `paseo` command or Paseo's own screens add it. Before, only **Add workspace to sidebar** and **Add projects to sidebar** in Atrium did that, and any other new workspace was missing from the sidebar without a word. Workspaces the project already had do not bring it back, and neither do a team's workspaces or those started from another workspace of the same project. For projects removed with an earlier version, workspaces added after this update count.

## [0.54.0] - 2026-12-29

### Added

- Atrium removes Cargo `target` folders over 10 GB that nothing has used for two hours, from the worktrees it made for teams and from the temporary folders of teams at work. It stays with a file at its top or beside the programs of a profile that Cargo did not make, and with any file in its `tmp` or `package`; folders deeper down, such as `deps`, are not searched for files of your own. It also stays while a process, a build in its workspace or a session at work in that worktree uses it, or one of those programs is run, when Git tracks a part of it or a link leads to it, and when deleting it would free almost nothing. Your own checkout is never cleaned. `ATRIUM_CARGO_TARGET_LIMIT_GB` changes the limit or, with `off`, switches this off. The Agent Teams list shows what was removed and why a large target stays.
- The disk display says how much room deleting build output would really make when that differs from its size. On macOS, copies share their data: three worktrees of 22 GB each can hold 25 GB together, and deleting one of them may free almost nothing. An estimate is marked as one.

### Changed

- One repository with unsaved work no longer keeps all of an ended team's temporary folder. Atrium keeps the repositories that may hold work and everything they are linked to (worktrees, submodules, borrowed objects, local remotes, symbolic links and paths in their settings), deletes the rest, including loose files, and shows what is left and why. If the links cannot be told, or a process, session or anything else about the folder as a whole is in the way, all of it stays as before. This also applies to folders kept by earlier versions.
- Repositories made by Atrium's own tests or by pytest no longer keep an ended team's temporary folder. Only a marker or link that the test run itself left and that names that very directory counts. A repository with a remote, worktree, main repository or borrowed objects elsewhere is still checked like any other, and so is one whose links cannot be told.
- For an ended team's temporary folder, the list also shows how much space deleting it would really free.
- **Archive** no longer disappears from a session's menu while something is still running. It stays, dimmed, and says what it waits for: a running session, background tasks, or other work in the same workspace.

### Fixed

- Empty temporary folders left in `~/.atrium/t` by test daemons whose home directory is gone are deleted together with their records, once nothing has changed them for a day.
- If something makes a new folder under a temporary folder's name while Atrium has it aside for a check, an empty one makes way and the folder gets its name back. Otherwise both stay, and the team shows where each of them is.
- An agent team can be archived from its lead's row while its sessions only have background work left, such as a script watching CI. **Archive team** was missing there until that work ended, although the team could be closed. The confirmation names each session whose background work will be stopped. While a session is in the middle of a turn, the entry is dimmed and says so.
- The number of sessions hidden under a folded row is no longer cut off in a narrow sidebar. The branch beside it is shortened instead.

## [0.53.0] - 2026-12-28

### Added

- While an agent team works, Atrium removes installed packages and caches nobody has used for two hours from the team's temporary folder: a `.venv` made by uv, a `node_modules` made by npm, `__pycache__`, `.mypy_cache` and `.ruff_cache`. An environment goes only if every file in it matches the original its tracked lock file names in the local package cache, so it can be made again exactly; anything edited, added, in use or in doubt stays. Build output, source and uncommitted work are never touched. `ATRIUM-REMOVED.md` in that folder says what went and how to get it back, and the team's tools mention it. The disk gains less than the sizes shown, because uv shares its files with its cache. It does not need an update of running sessions, and the folder still goes when the team ends.
- The lead and members of an agent team read their current instructions again after their context is compacted, also in the middle of a turn. They get a new tool, `team_briefing`, that returns their own instructions as they are now and in full: the user's messages to them, the goal, the lead's or role's instructions, the first assignment, the user's answers from the team's design, the temporary folder and the team rules. A standing instruction that compaction does not remove tells them to read it before they go on. It needs an AI app for which Paseo applies such instructions. That takes about 5,000 tokens per compaction in a team without long user messages. In a test with several long ones, the lead read about 17,000 characters per compaction and a member about 38,000. A user message too long for the first page is marked as cut there and opened with one more call; of a very long one that call shows both ends, says that the rest is unread and names the call for the whole text.
- A session on a host without Atrium gets the same text as one message after a compaction, instead of a brief that is cut off.
- A lead that replaces another one can read the messages the user sent to the previous lead, but not that lead's answers or the team's messages.

### Changed

- Members of a new agent team decide by themselves when to split their work. A role the planner proposes, or that you add, may now request team members in their own sessions by default; before, it could only use its AI app's subagents unless this was turned on. The planner is told to lower a role only for a reason, such as an independent check, and to say why. Members are told to do small work themselves, use the app's subagents for small independent parts, and request a team member only for large ones. Creating worktrees is still a separate permission, off by default.
- Saved drafts and approved teams keep their permissions. When the planner revises a draft, a role already in it keeps its permissions unless you ask to change them.
- When a member's request is refused or queued by the team limits, the answer says what to do instead. The limits and their defaults are the same.
- On phones and other narrow touch screens, a role in a team proposal or a team's configuration opens on its own page instead of unfolding inside the list. Its name, current AI and permissions, and the close button stay in view, and Instructions, AI settings and Permissions are separate tabs. The instructions field fills the page and shrinks to fit above the keyboard, and reasoning and mode are shown without unfolding. The save bar stays at the bottom while there are changes, and what you typed is kept when you close the page, rotate the device or the draft changes elsewhere. Wide screens keep the panel beside the list.
- In the role list, a chip marks a role that may only use app subagents or works alone; requesting team helpers is the default and has no chip. The team lead no longer shows a "Several" chip. On narrow touch screens, each execution limit has its own row.
- The brief Atrium sends after a compaction is short for a session that has already used `team_briefing`, and is not sent when the session has read everything again since the compaction. Every other session gets the full-length brief as before, which now also names the temporary folder and where to read what it cuts off. On a host without Atrium, where each brief and each answer to a written tool call starts a turn, they stop after three briefs or about thirty turns in a row without a new message or any work. With work in between, the limits until the next message are 12 briefs and about 200 turns.

### Fixed

- A replaced lead's successor starts with the answers the user gave while the team was designed. They were lost with the first lead.
- A team message sent with an ID that was already used for another message no longer leaves its recipient marked as sending, which refused every later message to it. The sender is told that the message was not delivered and needs a new ID. If a send fails without a clear answer, the mark stays as before, because the message may have arrived. A session that an earlier version left marked this way is not freed by the update: stop it from the team screen while it is working.

## [0.52.0] - 2026-12-26

### Added

- The Agent Teams list shows the free disk space and how much build output the working folders of the current teams hold, per host. Open it for the size of each folder; those with 5 GB or more are marked, and installed packages are listed but not counted. When less than 20 GB (or a tenth of a smaller disk) is free, the list says so and one notification is sent; another can follow only after free space has risen to 25% above that limit. It only shows sizes and deletes nothing. Teams on a host without Atrium show none.

## [0.51.0] - 2026-12-26

### Changed

- The lead and members of an agent team are told to delete build output while the team works: before they report, and when it has grown large. Until now it was only removed with the worktree after the team ended, so a long-running team could fill the disk. They delete only what they built themselves, can build again and no longer need, never while something uses it, and keep dependencies they need again soon. They follow a project's own cleanup rules within these limits. The lead also checks the worktrees of members whose work is merged. This goes to sessions started from now on, on hosts without Atrium too.

## [0.50.1] - 2026-12-26

### Fixed

- Text you typed into **Create team** and did not send is still there when you leave and open it again for the same project and host: the goal, team name, planner AI and the question setting. It was lost as soon as you went back. It also survives a reload of the app. A line above the goal says the text came back, with **Clear and start over**. Attached images and your choice about the source conversation are kept until the app reloads. Once the draft is created, **Create team** opens empty as before.
- **Generate team proposal** goes on when you leave the screen, or the connection drops for a moment, right after pressing it. Only the draft was made and its planner never started. If the draft or the planner fails after you left, the text or the draft shows the error when you open it, and you can try again.
- Deleting a session or a project, and archiving a session, is refused while one of its sessions still has background work running, such as a shell command. The sidebar only hid the buttons on that session's own row, so a session above it could still be deleted or archived and the work ended with it. This also holds for a host without Atrium. Closing an agent team works as before.

## [0.50.0] - 2026-12-26

### Added

- Each new agent team gets its own temporary folder on the daemon host, and its planner, lead and members start with `TMPDIR`, `TMP` and `TEMP` (and on macOS `MAC_CHROMIUM_TMPDIR`, which Chrome reads instead) pointing at it. Temporary files, test homes and repository copies piled up in `/tmp` after teams ended. Atrium deletes the folder once the team is closed or cancelled and every session is archived.
- A folder that is in use, cannot be checked or holds uncommitted or unpushed work is kept. The ended team in **Agent Teams** shows the reason and size with **Clean up again**, and asks once more before deleting commits that have no remote. The team record cannot be deleted while the folder is there.
- Teams created before this have no folder. Teams on a host without Atrium get none either.

### Changed

- In the sidebar, a session's own state and its background work are shown apart. A small magenta terminal appears while the session has background work, and the turning blue ring only while the session itself is at work, so both can show at once. A session with only background work left had the same turning ring as one at work. One that only waits on other agents shows an empty grey ring, and a folded project or section with only background work left shows the terminal. Such a session is still not offered for archiving.
- Select the background line under a session to see each task with its command and how long it has run, oldest first, and stop the ones you do not need. Commands that only wait for something (a polling loop, `tail -f`, a monitor) are marked **Watching**. The line only opened the chat before, and sessions of a team had none.
- The Agent Teams map is one canvas for every host shown. With several hosts, each host is a box around its projects' areas, with its name and counts. Each host had a canvas of its own.
- On that map a team's members stand in one column under each other, and teams, projects and hosts stand side by side where there is room, in the arrangement that shows the map largest. The page is wider in the map view and the canvas taller. It still opens showing the whole map; zoom in to read it. The running subagents of an AI app (Claude Code, Codex) show there as nodes under their session, with what they are working on: a round outline with a bot, apart from the square cards of sessions. They were only a count beside the node.
- The map view of Agent Teams has two titled parts, **Teams by host** and **Agent map**, with a line between them. The map looked like one more host in the list.
- On team maps, a session waiting for your answer has a thick amber ring that slowly pulses, so it stands out even zoomed out. A closed role group has it when one of its members is waiting. With reduce motion the ring stands still.
- Dragging and zooming a team map is smoother, most of all with many sessions on it. Only the map's position changes now; its nodes are no longer drawn again at every step.
- Archiving a session or workspace asks at once, with what the sidebar already knows, instead of showing "Checking affected sessions…" first. The host still checks: confirm before it ends and the archive follows the check, and if the check finds more than the dialog said (another session, one still working, a team) the dialog comes back and nothing is archived. After confirming, the dialog closes and the rows leave the sidebar right away, as with a team; if the archive fails they return with a message. If you were viewing the session, the main pane moves on at that moment too. Closing a team still waits for the check, which lists its sessions.
- That check is shorter. Atrium remembers the last list of sessions from the Paseo CLI and uses it to describe the archive; it reads a new list when the target is a team or a chat with no project, or the remembered list says it cannot be archived, and always before anything is archived.
- The team list and its sidebar row follow background shells and monitors with fewer requests. When one session starts or ends such work, Atrium asks about that session only, not about every session again.
- On desktop and web, Atrium uses much less CPU while sessions are running. The turning rings and the moving marks on team maps look the same.
- The sidebar asks Git less about worktrees and branches. Folders of one repository share the answer to what is the same for all of them; with 30 worktrees that is about a third of the Git runs, every 20 seconds.
- Teams on a host without Atrium use less of the connection to it. Atrium still checks their sessions every four seconds, but reads a session's last turn again only when it can have finished a new one, and once a minute to be safe.
- When many sessions of a team change at the same time, Atrium checks the team once for the changes that are waiting, not once per change. Messages and team tool calls wait less behind those checks.
- Agent team screens get smaller updates. Atrium no longer sends each session's starting instructions, which no screen shows, with every change to a team. With many teams that is over a third less data each time.
- Atrium reads the saved teams from disk only when the file has changed. It read every team again for each session event and each team tool call, which grew slower with every team kept.

### Fixed

- Going back and forth between Agent Teams, Panes and other screens no longer slows the app down. Paseo keeps every screen you open, and each one kept updating behind the others, so the app did more work and used more memory with every visit. A covered screen now stops, and comes back as you left it: search, filters, map position, open details and scroll. A screen with unsent text, unsaved changes, an open dialog or a request in progress is left running.
- On the web and desktop, a message you were typing in a pane is still there after you look at another screen. It was lost. The pane also returns to where you had scrolled, with the older messages you had loaded.
- The app no longer fills with copies of the team list while teams work, which could take gigabytes and crash it on a host with many teams. Each change now sends only the team that changed. A host with an older Atrium still sends its whole list; the app keeps far fewer copies of it.
- The sidebar no longer keeps old copies of itself, with the team list of each moment, while sessions and teams change. They added up the longer the app stayed open.
- The team list, the sidebar's teams and **Create team** no longer wait while every unfinished team is checked against its sessions. The saved teams show at once and changes follow as each check ends. On a busy host with several unfinished teams that wait could reach 30 seconds and fail.
- In **Create team** you can write the goal and choose the AI while the team list is still loading. Only the buttons that create the team wait for it.
- A chat pane stays smooth while a long conversation is being answered. Each new piece of the answer redrew the finished replies and tool lines around it too; now only the line that changed is drawn again. Dragging the line between two panes no longer redraws the chats beside it.
- The sidebar no longer redraws every row each time it refreshes branch names or teams and nothing changed. With many sessions open it stutters less.
- While a team works, each change in it redraws the sidebar once. It was drawn twice.
- With many sessions in the sidebar, opening it and following running sessions takes less work, so the app responds faster.
- Dragging a project or session in a long sidebar follows the pointer smoothly.
- If a session is archived elsewhere while you drag it toward the panes, that drag ends. The next drag used to stay on screen after you let go, and the list could keep scrolling by itself.
- Rows under **Completed** no longer jump back into the tree for a moment when a terminal opens or closes.
- The sidebar no longer offers to archive or delete a session while that session still has background work running. The actions could show for a session under another one, for a **General** chat, and for a session with an unread reply or an open permission request.

## [0.49.0] - 2026-12-25

### Changed

- The team planner's questions are easier to tell apart. Each question is a card with its number and title at the top and its options as a list inside, and chosen options stand out. The team goal and its images are under their own heading below the questions.

### Fixed

- **Create team** opens an empty form every time, even while another team draft in that project is still being set up. It opened that draft instead. Earlier drafts stay in the team list and the sidebar, and a screen that comes back after a reconnect still shows the draft it was making. With several hosts, the host whose Atrium opens the team screen needs this version.

## [0.48.0] - 2026-12-24

### Added

- Agent teams can run on a host without Atrium. Register that host on the daemon whose Atrium draws your sidebar (`paseo host add`), and that Atrium keeps the team's records and drives its sessions there through the daemon's host connection. Those sessions call the team tools by writing tagged JSON in their replies; Atrium runs each call as that session, with the same checks as the plugin tools, and answers in its next message. Such a team works in the project folder (no team worktrees), and pausing interrupts the running turn with a stop request.

### Changed

- With several hosts, each host's line in General has its own new chat button. The button in General's header shows only while General is folded, when it asks which host to start on, or with a single host.
- General's host filter moved from its own line into the gear menu. The gear stays highlighted while only one host is shown.

### Fixed

- A new chat in General opens Paseo's New workspace screen with No project chosen, ready to type in. It made an empty workspace first and opened that, which showed a New tab page instead. Nothing is made on the host now until you send the first message. A host whose Paseo has no workspaces without a project shows that screen's project choice instead of opening `~/.paseo-chat`.

## [0.47.0] - 2026-12-24

### Added

- Panes now show chats of agents on another host, with or without Atrium there, instead of a notice to open them in Paseo. History, live rows and sending go straight through that host's connection in the app, with the same checks before sending as on the plugin's own host.
- Linked worktrees on another host show their branch and folder badge too, from what Paseo reports about that host's workspaces; no Atrium is needed there. Paseo does not report a default branch or detached HEAD for other hosts, so their main checkouts show no badge.
- Claude Code and Codex subagent rows show under sessions on a host without Atrium too. The app that draws the sidebar reads that host's subagent events and timelines through Paseo, with the same limits as Atrium's own server; a host with Atrium still sends its own.
- A worktree with no sessions on a host without Atrium can be archived from here when Paseo reports it clean with nothing unpushed. Anything unknown counts as changed, team checkouts are left to their team, and otherwise the dialog points to that host.
- When you create a team, the team planner can ask you questions first (up to three at a time, at most twice), but only if the answers would change the team. Answer them on the team screen by picking options or typing, or continue with assumptions. Until then the draft shows as waiting for your reply in the team list and the sidebar. **Ask me questions first if needed** under the goal turns this off; the choice is remembered on this device. The host needs this version of Atrium.

### Changed

- Asking the planner for changes to a team draft now puts the cursor in the request field, and on phones keeps the field and the Send button above the keyboard until you type or scroll.

### Fixed

- On the phone app, the Atrium sidebar no longer fails with "Sidebar view failed to load" when several hosts are connected. The phone runs plugin code with one variable per loop rather than one per pass, so callbacks made in a loop saw the last host. Per-host session states, permission requests and subagent rows now stay on their own host there, and drag targets measure the right rows. This was also the cause of a phone showing one host's sessions under another.
- If Paseo switched a device back to its default sidebar while it could not load Atrium (for example during a failed plugin build or reload), Atrium now selects its sidebar view again the next time it runs. A switch you make yourself while Atrium runs is kept. A device that already fell back before this release needs to pick Atrium once more under Settings → Sidebar → Sidebar view.
- A host without Atrium no longer shows a permanent "?" in the host filter. After a short wait it counts as not installed, and its sessions and counts show as usual.
- When Paseo warns about a workspace archive (it then changes nothing), the archive reports that instead of saying it is done.
- Changing the model of a team lead, role or planner keeps the reasoning effort. A model without that effort gets the closest one it offers, and the screen says reasoning was adjusted.
- A team draft being edited stays on screen while its host reconnects, for example when a phone comes back from the background. It was replaced by an error and rebuilt at the top, which lost unsaved edits. Actions are disabled until the host is back.
- With the keyboard open, a long instructions field no longer jumps between its end and its first line, or back to its end while you edit the middle. The page scrolls to a field taller than the space left once each time you focus it.
- Chats with no project (Paseo 0.22 and later) can be archived and deleted from General. Paseo does not show these sessions to a plugin's server, so Atrium answered that the chat could not be checked or was not found. Atrium now reads them through the Paseo CLI and applies the same checks as for any other session. After archiving or deleting the chat you had open, a new chat opens on that host.
- The confirmation for deleting a session now also counts open sub-sessions in another project or in a workspace with no project. Sub-sessions you archived earlier are deleted too, as before, but are not in the count.

## [0.46.0] - 2026-12-23

### Changed

- General now starts a new chat as a Paseo workspace with no project, the same kind Paseo's own No project button makes, and lists Paseo's No project chats with its own. An empty workspace with no project that was never prompted is opened again rather than made anew. Chats in `~/.paseo-chat` keep showing in General, and a host too old for workspaces with no project still opens that folder.

### Fixed

- The sidebar no longer fails when a host has a workspace with no project (Paseo 0.22 and later). Those workspaces stay out of the project tree and show in General.
- A workspace that is idle but waiting on background work or other agents (Paseo's new waiting state) shows as running, and is not offered for archiving.
- While another host is disconnected, its card keeps only its header and a status line until it reconnects; its projects and workspaces, which cannot be used meanwhile, are hidden.

## [0.45.0] - 2026-12-22

### Added

- On Paseo versions that let a plugin pick the sidebar view, Atrium switches each device to its agent tree the first time it runs there, so a fresh install needs no trip to Settings. It does this once per device: if you then choose Paseo's default sidebar, Atrium leaves it alone. On older Paseo versions, choose Atrium under Settings → Sidebar → Sidebar view as before.

## [0.44.0] - 2026-12-21

### Changed

- A team that reported completion goes back to work on its own: asking its lead for more in the lead's chat (the lead requesting a member, messaging one, or adding or updating a task), writing to the lead from the team panel, or approving a configuration change sets the team active again and clears the report. The "Resume team" action now appears only for a paused team.
- "Create team" is also offered on a team's own sessions and on a team that is still being set up. The new team gets its own workspace.

### Fixed

- A team whose lead failed on its first turn (for example after an API or gateway error) no longer stays stuck starting. Retrying the start checks the lead again and, if it is still failed, starts a new lead with the same title and instructions; the failed one is kept in the team's history. The team panel shows the start as failed, with Retry and End team right there.

## [0.43.2] - 2026-12-21

### Fixed

- A session whose last turn failed (for example after a failed API call) can be deleted again. The sidebar offered delete for it, but the server refused it as still running. Sessions with a live turn or a pending permission are still kept.

## [0.43.1] - 2026-12-21

### Fixed

- The listing's overview now describes subagent rows as they work since 0.43.0: a "Subagent" tag, opening the parent's chat, and the subagent count beside team map nodes. It no longer mentions the removed read-only panel.

## [0.43.0] - 2026-12-21

### Changed

- A running subagent's line in the sidebar now reads as a one-off subagent, not a session: a bot mark instead of a session's status ring, a "Subagent" tag, and no "general-purpose" in front of its task. Pressing it opens the parent's chat, where the subagent's call is, instead of opening Panes.

### Removed

- The read-only subagent panel inside a pane is gone, since a subagent line now opens the parent's chat. The server no longer keeps each subagent's messages for it.

### Fixed

- The Agent Teams map shows the subagents running under a team's lead and members, as each team's own map already did. Before, only sessions outside a team showed them.

## [0.42.1] - 2026-12-21

### Changed

- Archiving a team takes it and its sessions off the sidebar as soon as you confirm, instead of waiting for merged worktrees to be cleaned up. Cleanup continues in the background. If archiving fails, the rows come back and a toast says why.

### Fixed

- Create team no longer says "No AI profiles are currently available" when the host has ready profiles. Paseo 0.22 can send the profile list in a compact form, which Atrium now reads too.

## [0.42.0] - 2026-12-20

### Changed

- With several hosts, each host's projects sit in their own card. Its header folds the whole host (remembered on this device), shows how many sessions are running or waiting there even while folded, and has a ⋯ menu to start a chat on that host, fold or expand its projects, or show only that host.
- When a team's AI profiles cannot be loaded, Create team now shows the host's reason under "No AI profiles are currently available" instead of only the empty list.
- General shows its first chats and a "Show more" for each host, on desktop as well as phones, so one busy host no longer hides another host's chats. The chat limit setting now counts per host.
- General has its own host filter, separate from the project list's, and starts new chats on the host it shows.
- General takes at most about a third of the sidebar, on phones too, and scrolls its chats inside that space, so the project list above stays the larger one.
- The gear in General opens a small menu under it, like the ⋯ list menu: pick how many chats each host shows (1, 3, 5 or 10), with a check on the current one.
- The list menu (⋯) opens as a small popup under the button, like the + menu, instead of a centered dialog. "Start parent rows collapsed" is a switch that flips without closing it, a divider separates view settings from management actions, and "Add projects to sidebar" matches the other items, with its count as a badge.
- The host filters (projects and General) open as the same small popup under the filter button instead of a centered dialog, with compact rows, a host icon, and the chosen host in bold with a check.
- These popups stand apart from the sidebar: a lighter surface, a clearer border, a deeper shadow and a light dim behind them.

## [0.41.0] - 2026-12-20

### Added

- Check archive state from the ⋯ menu beside Add. For every host it lists sessions a closed team ended that are open again, empty workspaces Paseo still lists, workspaces kept and why (uncommitted changes, not merged, pinned, open terminal), and teams still closing. Archive on a host archives the idle sessions and empty workspaces it found; busy sessions, sessions with another open session under them and unmerged worktrees stay.
- See requests for a reply and unconfirmed completions in the sidebar host picker, with totals across hosts and an indicator for incomplete data.
- Search hosts in Agent Teams and browse separate maps for each host. Open standalone project sessions and General chats alongside teams, directly on the host where they run.
- Add a workspace bar from the sidebar by choosing a host and an existing folder or project.
- Filter projects, workspaces, session groups and General chats together from the top of the sidebar. Choose All hosts to restore the full list.

### Changed

- Move Collapse all and Expand all into the ⋯ menu beside Add and the host filter, freeing one row for the project tree.

### Fixed

- Stop reporting a failure when archiving from the sidebar if the host's Atrium already archived the emptied workspace a moment earlier. The workspace was archived either way.
- Clean up a team worktree whose base was recorded as a commit rather than a branch, once it is clean and its work is pushed or already on the remote's default branch. Previously such worktrees were always reported unknown and stayed.
- Recognize a worktree's work as kept when each of its commits was cherry-picked or squashed onto the base through another branch, matched by patch against the base and the remote's default branch. Tauri's generated `src-tauri/gen/` folder and Claude Code's `.claude/state/` no longer count as uncommitted changes. Previously such worktrees stayed after their sessions were archived.
- Archive a workspace once every session in it is archived, however the sessions were archived (another device, a closed team, another tool). Previously Paseo's own sidebar kept listing these empty workspaces. A plain folder is archived and its files stay. A worktree is archived only when it holds no uncommitted changes and its commits are already on the project's branch or on a remote branch; Paseo removes the folder and keeps the branch. Pinned workspaces, workspaces with an open terminal and workspaces of active teams are left alone. Build output, caches and agent state such as `.ruff_cache`, `*.tsbuildinfo`, `next-env.d.ts`, `test-results` and `.codex/state` no longer count as uncommitted changes, and a pushed branch counts as kept work for worktree cleanup.
- Stop archived work from reappearing in Paseo's own sidebar. Closing a team now removes the worktrees whose work is already on the base branch. Previously every team worktree stayed an active workspace, so switching to Paseo's sidebar listed them all again. Worktrees with dependency or build folders such as `node_modules`, or with squash-merged branches, also count as merged now. A worktree whose branch is not merged can be cleaned from the team directory after a warning; its branch and commits are kept. Rows in Completed workspaces can now be archived from the Atrium sidebar too.
- Move a project's own checkout (such as `main`) into Completed workspaces once every session in it is archived, as worktrees already were. Previously it stayed in the tree as an empty row named after its last session.
- Show new sessions and workspaces when a host's session list stops updating, as after the mobile app resumes. Previously they stayed hidden from the sidebar until the app was reloaded. A session that is really gone is checked once and stays hidden. While a host's list keeps failing, as over an unreliable relay, sessions it never listed stay visible and sessions confirmed archived stay hidden.
- Show every session of a host in the iOS app when the host's session list comes back with another connected host's sessions. Previously all sessions of that host disappeared from the Atrium sidebar on the phone while the web and desktop apps showed them.
- Show subagent lines under sessions on every connected host, not only the host whose Atrium draws the sidebar. A session on another host showed none, even while its subagent was running. The team panel also counts subagents for teams on other hosts.
- Keep project names, hidden projects, project order and project groups the same whichever host's Atrium draws the sidebar. Settings for a host's projects are stored on that host when its Atrium is reachable.
- Close a team on another host from the sidebar through that host's own Atrium. Archiving its lead no longer leaves members running and the team group stuck.
- Archive sub-sessions that run in another workspace together with their parent instead of leaving them as stray running rows.
- Let an approved team close when a member lost its parent link after the lead was archived elsewhere.
- Delete sessions and start teams on another host when its Atrium is reachable.
- Stay on the current screen after archiving a row you are not viewing.
- Let a team member whose worktree failed to start be retried with a corrected branch or base.
- Show team groups sooner after a reload, and reopen an unfinished team draft instead of an empty form after a reconnect.
- Keep empty team worktrees out of active chats when the remote team registry is unavailable. A leftover team label still protects the folder during archive.
- Move retained, idle worktrees into Completed workspaces after their last session is archived on another device. Restoring a session brings the row back without removing the folder.
- Keep folded rows and open panes when the sidebar switches between Atrium installations. Distinguish hosts with the same display name.
- Let a sidebar session drop onto a Panes screen from another installation. Exclude archived sessions from family suggestions.
- Reconcile sessions, General chats and workspace titles with the host that owns them after an archive, restore, rename or reconnect.
- Keep unrelated sessions and team workspaces safe when an archive target changes during confirmation or another host uses the same parent ID.
- Show teams from connected Atrium installations and open their management screen on the owning host. Ignore late replies from disconnected hosts when opening chats and workspaces.
- Refresh sidebar preferences when another client saves to the same daemon. Reject conflicting order and group edits so they can be retried without overwriting another client's changes.
- Hide the Start chat prompt when the project already shows team sessions or a team creation in progress.
- Allow archiving a verified empty local checkout or folder on another host. Previously, the missing session alone caused a team management warning. Archiving keeps the source folder and its files.
- Allow archiving an idle agent team session on another host. Previously it always failed with "Archive unavailable. Check team management and try again." The dialog now says it is a team session on another host, and that host's team records it as archived. Busy sessions are still refused, and a whole team on another host is closed from Atrium on that host.
- Archive the workspaces a session on another host leaves empty, after checking again that each has no live or busy session. Previously they stayed behind and showed as ghost sessions on mobile.

## [0.40.0] - 2026-12-16

### Changed

- Show current teams as project cards above the Agent Teams map. Creation stages are labeled, and a team that has started shows “Team created” alongside its live activity. The list view also shows when creation is complete.

### Fixed

- Scroll the team proposal review to the revision form when you select Request changes, so the input is visible above the fixed action bar.

## [0.39.0] - 2026-12-16

### Added

- Show team creation progress in the Agent Teams map and list and under the owning project in the sidebar. Open the team from its status row before its lead session is ready.

## [0.38.0] - 2026-12-15

### Added

- Switch the Agent Teams list between a map view and a list view (a card per team); the choice is kept on the device.
- The map view is one canvas for every project, each project an area of its own in its color with its name, running and waiting counts and sessions per provider. A faint grid behind it moves and scales with the map: zoom with the mouse wheel, a trackpad pinch or the corner buttons, and drag it anywhere (some of it always stays in view). Role groups start open so every member shows. Under the canvas, each project lists its teams as rows with their providers and member count.
- Show which AI provider each session runs on: its mark (Claude, Codex, Antigravity) on every node of the team maps.
- Show sessions waiting for your answer (a permission request or a question): a summary at the top of the Agent Teams list that can filter to those teams, a count on each project and team, and a question mark on the node in the map.

### Changed

- Team map nodes are cards with the role's color as a bar on the left and the provider's mark on the right; the lead is drawn inverted, and only running connections are colored.
- The sidebar's Agent Teams row counts automatic teams too, so it matches what is running. It shows separate marks instead of one word: failures, sessions waiting for your answer (in a team or on their own), and the number of working teams inside a turning ring.

## [0.37.0] - 2026-12-15

### Changed

- Group current teams by project in the Agent Teams list, with one team map per project: every team of the project, automatic teams included, as its own tree with its lead labeled by the team name. Select a node to open that team. Cards under the map leave out the project name and the member dots the map already shows.

### Added

- A team screen starts with "‹ Agent team" to go back to the team list, followed by the team's project.

## [0.36.0] - 2026-12-15

### Added

- Open a running subagent in a live, read-only panel inside its parent's pane. It has no message box, shows what the subagent says and does, and closes a few seconds after the subagent finishes unless you keep it open. A failed subagent's panel stays until you close it.
- Keep "Open lead conversation" on the team screen next to the main action, so the lead's chat stays reachable when the team is done or paused.

### Changed

- Stop counting a team whose lead reported it done as "Awaiting approval". The sidebar and team list now show it in green as "Reported done", after anything that still needs you. "Awaiting approval" is kept for a team plan waiting for your go-ahead, and "Awaiting reply" for a member waiting on a permission or question.
- Put Atrium on the 4px spacing grid: panes, the subagent panel, team screens, project and session groups, permission cards, pane groups, archive and rename dialogs. Chat rows, the subagent panel and the message box share one left edge, and the subagent panel only takes the height it needs (up to under half the pane) with a single divider above the message box.
- Keep a session row to one line when it has nothing to show under its title, with its menu on the title line instead of a line of its own.

### Fixed

- Say what is under a collapsed row once, in one line (for example "↳ 2 nested · 1 running · feat/x"), instead of repeating the count next to the title and in two more places.
- Stop repeating child sessions and running subagents in the activity line when their own rows are drawn right below it.

## [0.35.0] - 2026-12-15

### Changed

- Show connected hosts in the sidebar even when they have no workspaces. Give host headers more space and add a New chat button below each empty host.

### Fixed

- Preserve project groups and nested session rows when host sections change. Keep live subagent rows visible during brief reconnections.
- Keep provider icons visible when sessions are collapsed or hovered. Place the expand and collapse button at the end of each parent row.
- Keep the title line clear by putting row actions below the title and Git change counts in the session menu. Hide a worktree folder badge when its name repeats the branch with hyphens.

### Removed

- Remove the Recently archived section and its sidebar setting.

## [0.34.0] - 2026-12-15

### Changed

- On mobile, show the configured number of General chats per host and let each host expand independently in one scrollable list.

### Fixed

- Remove the extra space below General chats on mobile when Paseo already clears the floating buttons, leaving more room for the project list.

## [0.33.0] - 2026-12-15

### Added

- Agent teams now shows read-only maps for sessions with visible children, running subagents, or background work. Select a node to open its conversation.

### Changed

- Drop the dot-and-line activity map in front of the sidebar's "Child sessions", "Subagents" and "Background tasks" line; the line now starts with the running mark like other subagent lines, since its text already says what is running.
- Show the team map immediately after the team summary, align wide session details with the map, and collapse background work into a count row below it.
- Draw the detailed team map as a node graph that fits the whole team on one screen (left to right, top to bottom on phones), with same-role groups that open in place, zoom and drag only when nodes would get too small, and a muted color per role shared with the compact rows.
- Spread the team role colors further apart, so neighbouring roles such as teal and sky no longer look alike in the dark theme.

### Fixed

- A session whose only background work is a heartbeat no longer shows up as an automatic team, and a team map that must zoom no longer leaves an empty band below it when the details panel is open.

## [0.32.0] - 2026-12-14

### Added

- Attach images to an Agent team goal: pick files, paste or drop up to 5 PNG, JPEG, WebP or GIF images (5 MB each, 16 MB in all) under the goal, with thumbnails and per-image removal. On the web and desktop app, an image over the size limits (up to 50 MB) is scaled down in the app to at most 2048 px on its long edge and saved as WebP (JPEG where the browser cannot write WebP) instead of being refused; an animated GIF keeps its first frame. A notice says when an image was scaled down or left out. The planner receives the images with its instructions, and the lead and every member get the saved files' paths to open. The files are kept next to the team record, not in a workspace, stay when the team is closed or archived, and are removed when the team record is deleted. Once a team with images is saved, Atrium 0.31.0 and earlier cannot read that host's team file.

## [0.31.0] - 2026-12-14

### Added

- Group live background work by team session, with short command previews, elapsed time, filters, and confirmed bulk stopping.
- Turn the Agent team list into team cards: a row of member status dots (failures and waiting first, at most 8 with "+N"), the latest task-ledger activity as one line, and "Tasks done/total" progress.
- Show a compact activity map under regular sidebar sessions with running child sessions, provider subagents or background tasks. Animations pause when the screen is hidden or reduced motion is enabled.
- Show the AI app's own subagents (Claude Code and Codex) under each session on the Agent team map, as the sidebar does: the running ones as light lines under the session's card, more as "N more running". A line opens that session's conversation. They are not team members, so they get no card or edge of their own and stay out of the team's counts. The sidebar's Subagent rows setting turns them off here too.
- Give each agent team a task ledger. The lead and members record tasks with an owner, a status, done criteria, decisions and outputs (`team_task_add`, `team_task_update`, `team_tasks`). A member can change only tasks it owns or created; the lead can change any. The lead can report the team complete only after every task is done, or dropped with a reason.
- When a lead's or member's context is compacted, send that session one brief so it can pick up where it was: its role, the team goal, who it reports to and its tasks, and for the lead the whole ledger.
- Switch the Agent team map between Compact and Detailed. Compact shows the lead and then one row per role, with its state, a dot for each session (up to five, then +N) and how many sessions are in each state, failures first. Pressing a row opens its only session or the role. The choice is kept on this device; until one is picked, a team with eight or more live sessions opens compact.
- Make the Agent team map show its work: a running card's bar breathes, a small dot flows along the lead-to-member connection of a running member, colors change smoothly (web), a member that joins fades in with its connection, and a card that runs into trouble brightens twice. At most eight loops run at once (four flows), the newest running first, so big teams stay smooth; the others keep the same still look. With reduce motion, or while the screen is hidden, nothing moves, and the running ring in the sidebar stands still too.

### Fixed

- Show failed agent team members as a separate warning in the sidebar and team directory. A team stays active while its lead and other members keep working.
- On wide screens in the Paseo iPad app, scroll the Agent team page back so a session's details are in view when you open them from a card far down the map.
- Count a same-role group's sessions that finished their turn as "Idle", the word the session itself shows, instead of "Done".

### Changed

- On wide Agent team screens, open a session's or role's details beside the map rather than beside the background work, so they appear next to the card you pressed, and keep the panel in view while the page scrolls (web). Opening it no longer rearranges the map, and the card or row it shows is marked. A role's details list its sessions; one opened from there has a way back to the role. The panel and the narrow-screen sheet are titled with the role or lead they show. Esc closes the panel on the web.
- On wide screens, open a role's details beside the team roster instead of under its row, in a pane as tall as the roster. Choosing a role shows its full instructions, profile, reasoning, mode and permissions, or its editor while the team can be changed. Choosing another role replaces the pane; choosing the role again, its close button or Escape closes it. Narrower screens still expand the row in place. Team creation and configuration screens grow from 760px to 920px wide to make room.

## [0.30.0] - 2026-12-14

### Changed

- Set the sidebar apart from Paseo's own items above it: the tree sits in a panel with its own surface, a border and a rounded top edge, like General below. Each host after the first starts under a full-width line, and host names are brighter.

### Fixed

- In the Paseo iOS and Android apps, keep the field being typed in above the on-screen keyboard on Agent team screens (goal, team name, role instructions, change requests, session messages) and in Panes (the message box). The screen now shrinks above the keyboard, so the bottom action bar stays visible, and scrolls the focused field into view.

## [0.29.0] - 2026-12-13

### Changed

- Show General as its own docked panel at the bottom of the sidebar: its own surface, a rounded top edge and a bolder header set the chats apart from the workspaces above.

### Fixed

- In the Paseo iOS and Android apps, keep General clear of Paseo's floating buttons. Folded, its header was hidden under them; open, they covered the last chats and "Show more".

## [0.28.0] - 2026-12-13

### Changed

- Show only running built-in subagents in the sidebar. A subagent's row disappears when it finishes or fails, and its history stays in the parent's chat; the "Subagents done" line and failed rows are gone. A folded agent or workspace row now also counts the running subagents it hides, its own and those of the sessions below it.

## [0.27.0] - 2026-12-12

### Changed

- Group sessions of one role on the team map, as the sidebar does. When the same parent runs two or more sessions of a role, the map draws one flat role card (Role ×N, "Same role, N sessions" and the running and done counts) under that parent with the sessions below it, instead of identical cards side by side. The card is only a picture: the sessions keep their real parent, status counts still count sessions, and pressing the card shows the role.
- Make a new team role one member by default (`single`), like a person on a team. The lead sends further work for that role, including parallel pieces, to its one member, which splits the pieces itself with its AI app's subagents (or helpers of its own role if it may delegate), so that work appears under it instead of as identical sessions beside it. The planner chooses `pool` only for requests that must be judged independently of one another, and a role it sends back without staffing keeps its current staffing. Roles added on the review screen also start as one member, and the review row now marks pool roles with a "Several" chip instead of marking single ones. A single member splits several pieces only as its subwork step allows. Existing teams and roles saved without staffing stay `pool`.
- Ask the team planner to name roles after the work they do (for example "PR review"), not as a person or numbered member such as "Member C". It applies to new proposals and revisions.
- Rollback caution: because new roles are now `single`, most teams created from this version on cannot be read by Atrium 0.23.0 or earlier, and rolling back to such a version makes the whole team file on that host unreadable.

### Fixed

- The team AI selector and the review rows no longer show a stored model, reasoning or mode ID. A saved model, reasoning level or mode that the profile no longer offers reads as "Unavailable model" or "Unavailable setting", and a mode the catalog does not name reads as "Unknown mode". A profile that is gone still shows its ID, which is the name its owner gave it in Paseo.
- Open **View planner conversation** with Enter. The text link was a `role="link"` element without an address, which the web does not activate from the keyboard; it is now a button that looks like a link.

## [0.26.0] - 2026-12-12

### Added

- Device settings for showing subagent rows, worktree badges, Recently archived, and Panes shortcuts in the sidebar. All four are on by default.
- Choose how each team role may split its own work, in three steps on the review screen: **Alone** (does the whole task in its session), **App subagents** (may use its AI app's own subagents, such as Claude Code's Task tool or Codex subagents, inside its session; the default, and what roles saved before this did) and **Team helpers** (may also request team members). The member's launch prompt says which applies. Only "Alone" is written to the team file (`appSubagents: false`), so older versions still read every other role.
- A member allowed to request team members can now request a helper of its own role, without the planner adding a separate role for sub-members. The helper reports to that member, and a single-staffed role stays with the member that holds it.

### Changed

- The marketplace listing now leads with the agent tree sidebar and split-view panes. The display name is "Atrium: Agent Tree Sidebar" (the plugin ID `atrium` is unchanged), the description is one sentence naming the sidebar, subagent rows, worktrees, Claude Code, Codex, split-view panes and agent teams, and the description is translated into the eight supported languages (this reverses the English-only listing of 0.18.0). The screenshots now start with the sidebar tree, then panes, then agent teams. OVERVIEW.md, OVERVIEW.zh-CN.md and README.md put the tree and panes first and the rest of the features below.
- The proposal's team roles read as a tree: the lead on top, members hanging under it on a guide line, and "Add role" as its last branch. Each row shows the provider mark, the role name with its trailing parenthesis (a PR scope, "no code changes") as a dimmed note, and model · reasoning. A profile is named only where the team uses several of one family or the provider has no mark. Chips show only what differs from the usual: team helpers, alone, worktree, one member, mode. The heading counts AI families with their marks, and the collapsed execution limits show "Concurrent 5 · Total 20 · Depth 3".
- The proposal review has one scroll region: the page title scrolls with the roles, and the button bar stays below. The bar has one filled button, **Start team**; **Request changes** is a secondary button and **View planner conversation** a text link, which stays available while edits are unsaved.
- The **Start team** confirmation no longer repeats the roles. It says what starting does: the lead starts now on its model (by display name, such as "Opus 5.5"), members are created only when needed, the planner session is archived, the member limits, and how many roles may request team helpers and place them in new worktrees. Its buttons sit on the right, with the confirming button last; the delete-draft and approve-changes confirmations use the same order.
- Review rows and the start confirmation never show a stored model or reasoning ID: while the catalog loads, or for a model it no longer lists or lists without a name, they say so instead. A profile goes by the name its host gives it (never an account email), with its ID only where two profiles share that name.

### Removed

- The one-time "Moved to Atrium Toolbox" notice at the top of the Atrium sidebar, with its strings in every language and its device setting `toolboxMovedDismissed`. `/mcp`, `/plugins` and the usage limits stay in Atrium Toolbox; OVERVIEW still describes the move. A saved `toolboxMovedDismissed` value is ignored and dropped the next time the sidebar settings are saved; the settings version stays 1.

### Fixed

- Keep the count and states of a sidebar role group visible with a long role name. The Role ×N heading had them on one line, so a long name cut off "×N" and the running and done counts and the group read like a single member with sub-sessions under it. The count now stays beside the name and a second line says "Same role, N sessions" with the running and done counts.

## [0.25.1] - 2026-12-12

### Fixed

- Tell the team lead to speak to the user in the user's own language (taken from their latest message, or the team goal before they write), even when members write in another language. The lead translates member reports before relaying them and keeps code, paths and identifiers as written. It applies to teams started after the update; members may still report to the lead in any language.

## [0.25.0] - 2026-12-12

### Added

- Show the AI a team session actually runs on when you have switched it to another provider account or model in Paseo. The team map card shows the actual and approved accounts on one line (for example "Actual claude-pb10 · approved claude-pb11", with models only when they differ; compact cards show a switch icon), the session details show both in full, and `team_roster` gives the lead and each member an `actualAi` (null for an archived session). It is read from the live session and never saved; the approved AI is unchanged.

### Fixed

- Keep a team session in its team after you switch it to another provider account or model in Paseo (for example when a usage limit is reached). Team tools no longer refuse the lead or a member with `ownership-mismatch`; ownership is checked by the session ID, the team metadata and the real parent, not by the AI the session currently runs on.

## [0.24.0] - 2026-12-12

### Added

- Choose a staffing mode for each agent team role: `pool` (default, each request starts a new member, as before) or `single` (one member keeps the role and receives follow-up work by message). The planner suggests `single` for roles that carry context such as implementation, and `pool` for independent verification; the review screen has a "one member only" switch. Existing team files keep working unchanged.
- Group members of the same role under one parent into a single sidebar row, `Role ×N` with running and done counts. Inside the group each member shows its request ID and the first line of its task; groups with nothing running start collapsed.

### Changed

- Tell team leads to send follow-up work on something a member already did to that member with `team_message`, and to request new members only for independent or parallel work. Members are told whom to report to.
- `team_message` now also accepts a team member's agent ID, not only its team session ID, so follow-ups no longer fail with `session-unavailable`.
- A request for a `single` role that already has a member is refused with `role-has-member` and that member's session ID, or with the pending request and what to do while it has not started. Reservations left by a replaced lead no longer block reassignment or hold a lifetime member slot when they can never start.
- Rollback caution: if any role uses `single`, rolling back to Atrium 0.23.0 or earlier cannot read the team file at all (every team on that host), because older versions validate the file strictly. Teams that only use the default `pool` are unaffected.

## [0.23.0] - 2026-12-12

### Added

- Edit provider profiles, models, role instructions, permissions, goals and limits inline on generated team proposal cards, without leaving the review screen.
- Suggest a short team name from the goal when the name is left blank; it stays editable, and the planner may refine it while it is still automatic.
- Add UI/UX standards for Atrium screens (information density, one primary action per area, status, empty and error states, narrow widths, light/dark and Korean/English) and apply them across the sidebar, Panes and agent team screens.
- Show live counts of agent teams generating, working, waiting for input or awaiting approval beside the Agent Teams sidebar entry, with animated indicators for active work.
- Show remaining team background commands and their start times in the directory and management view; allow stopping individual verified tasks after confirmation.

### Changed

- Prefer equivalent Claude account profiles with fresh remaining weekly and five-hour quota when proposing new roles, while preserving explicit account choices and approved teams.
- Keep the model, reasoning effort and execution mode when switching a role or lead between account profiles, changing only what the new profile does not support and saying what changed. An execution mode with no safe equivalent is left for the user to choose again before the team starts; a permission is never widened automatically.
- Default new leads and roles to unattended execution: Bypass for Claude and Full access for Codex. User choices are kept.
- Let the planner propose the team lead's AI for the goal instead of copying the planner's own settings; a lead must be chosen before the team starts. Ask planners and leads to size delegation to the work rather than following a fixed set of roles.
- Name new team branches after the team with a short unique suffix (`atrium-team/<name>-<hash>`) instead of a long hexadecimal ID. Existing teams keep their branches.
- Quieter screens: the Agent Teams sidebar entry shows one status and a count; worktree badges hide workspace IDs; Atrium tree rows fit two lines; Panes headers keep only status and close until hovered or selected. The team directory is a divided list with a ⋯ menu; the dashboard shows a one-line summary, moves team actions into a ⋯ menu and opens session details beside the map on wide screens; proposal review shows profile, model and reasoning on one line. Team terms are simplified, and touch targets are at least 44 pt.
- Fold a team session's shared operating instructions in Panes under its goal, role and task.
- Ask team leads and members to clean up temporary background commands before reporting results, while preserving services the user still needs.
- Rebuild team creation as a goal, composition and review journey. Keep the first step focused on the goal and planner; disclose execution details and optional context separately. Review role summaries, edit only the settings needed, and approve the saved proposal before execution.
- Replace the team directory's overlapping lifecycle filters with current and ended views, project search and a single creation entry. Open team dashboards directly from team management actions while keeping ordinary session navigation unchanged.
- Add a live delegation map to team management with actual leader/member relationships, assigned tasks, provider models and session states. Select a session or unassigned role for its details; retain historical sessions, worktrees, limits and secondary operations behind disclosures. The map adapts to narrow layouts without inventing links or progress.
- Show generating status for drafts whose planner is active, edit limits in place after opening the limits disclosure (a blank value means unlimited), and show provider marks with team-role badges on sidebar rows.
- Plan role-specific AI selections from the current host's available provider profiles and models, favoring complementary Claude and GPT/Codex roles when appropriate rather than copying the team lead. Validate proposed selections against the actual execution workspace catalog.

### Fixed

- Restore an archived General chat from Recently archived: archiving a General chat now keeps its workspace, and a shared General workspace is archived only when its last chat is deleted. Chats archived together with their workspace by an earlier version point to Paseo History.
- Archive a team even when a non-team session (a new tab or helper agent) was opened under one of its sessions: unused ones are archived along, and used ones are listed and archived only after you choose Archive all. Another team's sessions still block the archive.
- Recheck a workspace for new sessions right before archiving it on delete, and protect archived chats in General worktrees.
- Keep the team directory working on mobile runtimes without `Intl.RelativeTimeFormat`, and show relative times in the app language.
- Approve configuration changes to teams started before this version, and keep a user-chosen lead when the same lead is sent again.
- Keep the isolated and browser smoke tests aligned with the retained-worktree closure policy and their required flags.
- Keep a submitted completion report visible but defer completion approval while any team session is still active or blocked, and recheck live session status before allowing approval. Include the team lead in the directory running count.
- Reopen terminal team snapshot subscriptions and retain the last known roster during reconnect. Distinguish planning and proposal-ready drafts, identify duplicate project names by their paths, and prevent selection of a filtered-out project.
- Keep the tree guides and the worktree color bar continuous through planned team roles in the sidebar.
- Quiet team rows in the sidebar: idle and running are left to the status orb, member counts to the rows below, and a worktree chip is shown once per run of rows on the same checkout.
- Prevent approval of a stale team proposal while the planner is processing a revision. Keep existing running sessions unchanged by draft edits.
- Stop team proposals from drifting to a single provider family. A new team no longer pre-fills the lead AI remembered from an earlier team. The planner prompt and roster record whether the lead was inherited, chosen by the user or proposed, without quoting the lead's or the planner's model IDs. A first proposal with two or more roles must spread the roles themselves across Claude and GPT/Codex unless a single-family reason is given.

## [0.22.0] - 2026-12-10

### Changed

- Show active member and running counts on team rows, counts on lifecycle filters, and clearer team versus member archive actions and closure confirmations.
- Merge an operating team's title into its leader row, show the team status and checkout together, and present team members one level below without changing session ownership.
- Replace project settings with an anchored menu and dedicated rename dialog. Remove projects only from the sidebar instead of unregistering them; add them again via list options without affecting their sessions or files.

### Fixed

- Route team-aware sidebar archive actions through the owning team lifecycle: closing a team or its lead archives its team sessions while preserving team history and worktrees; archiving a member keeps the team open. Show the affected sessions before confirmation, refuse unsafe or ambiguous targets, and distinguish pending closure from completed closure.
- Reconcile archived team members whose live parent links have been cleared by Paseo, resume previously confirmed team closures on reconnect or refresh, and show closure progress and unresolved blockers without deleting worktrees.

## [0.21.0] - 2026-12-10

### Added

- A host-scoped Agent Teams directory with project selection, search, lifecycle filters, and access to team details and retained worktree management.

### Changed

- Separate team creation, operational navigation, and lifecycle management. Show teams in a compact list with details on demand, and automatically archive the temporary planner after successful leader initialization. Preserve worktrees on closure and require a separate explicit cleanup action. Keep terminal records outside the default active list.
- Scope agent teams to projects, automatically provision independent execution workspaces, and allow creating a team from a session with explicitly reviewed context. New Git teams automatically receive independent branches and worktrees; ordinary folders use the project root. Existing teams retain their workspace bindings.

## [0.20.0] - 2026-12-09

### Added

- Generate a project-aware team proposal in one action from a feature description; derive an optional team name and keep proposed roles editable before approval.
- Create a child Paseo session from its parent row using the parent's provider and model.
- Reopen and delete saved drafts, with a visible proposal status, retry action and review of individual role profiles before team execution.

### Changed

- Use anchored session menus, consistent add/menu controls, distinct project and session grouping labels, and clearer project settings with separate destructive actions.
- Prioritize the selected team's proposal, hide empty configuration sections while it is being generated, and prevent conflicting edits or duplicate requests during planning.

### Fixed

- Display independent root sessions sharing a workspace as siblings, not a synthetic parent chat; share workspace actions only when the represented session owns the workspace.

## [0.19.1] - 2026-12-09

### Changed

- Give team creation a guided, responsive form with accessible input states and separate management and configuration views.
- Make sidebar row menus available without hover and expose opening a session in panes on desktop and compact layouts.
- Improve spacing, action hierarchy, wrapping and localized guidance in team, pane and group dialogs.

### Fixed

- Preserve explicit pane opens until the daemon acknowledges them so a second pane is not lost during layout restoration.
- Distinguish permission waiting from an executing agent in the pane composer.
- Reopen and verify the original workspace before restoring a single archived session; direct multi-session workspace recovery to Paseo history and keep deliberately archived team sessions out of quick restore.

## [0.19.0] - 2026-12-09

### Fixed

- Toggle project group membership with one click, keep the dialog open, and retain empty groups for reassignment.
- Add back navigation from the project group picker and new-group editor to project settings without undoing saved changes.

## [0.18.0] - 2026-12-09

### Added

- Project display aliases with the real folder name shown below.
- Open team creation and management directly from Paseo’s workspace New tab (+) menu.
- User-confirmed team closure archives owned sessions and checks team worktrees for clean, merged and unused state before automatic cleanup.
- Team management panel with live team and session state, approved configuration edits, member controls, completion review and worktree history.
- Team badges and waiting roles in the Atrium sidebar, with team creation and management actions from project and workspace rows.
- Team creation and configuration screen with registered provider profiles, a separate conversational planner, role permissions, execution limits, saved drafts and cloning, and explicit user approval.
- Approved team lifecycle, planner proposals, role-scoped collaboration tools, persisted delegation queues, and team session controls.
- Team session and worktree SDK adapters with explicit provider profiles, parent links and idempotent creation.
- Host-scoped team draft storage with revision checks, configuration cloning, and live snapshots.
- Internal team domain model for multiple teams per workspace, role instances, role permissions, delegation and configurable concurrent, lifetime and depth limits.

### Changed

- Refresh the marketplace with an English description and four current interface images.

- Edit project names and see the current group directly in project settings; use the compact project + menu to choose a new chat or agent team.
- Consolidate sidebar row actions into a single ellipsis menu; bring hidden projects back and remove the send-to-panes row button.

### Fixed

- Keep team-owned worktrees when open terminals use their workspace or reported working directory, or terminal occupancy cannot be verified.
- Remove project header initial tiles so project names are visibly separated from sessions without extra indentation.
- Reject ambiguous default model identities before launching a team session.

## [0.17.0] - 2026-12-09

### Added

- Named project groups: organize project folders on the same host under a colored, collapsible header. Choose a color, check or uncheck folders with immediate saving, rename the group, and drag folders onto another group header to move them. Drag group headers and member folders to reorder; each project retains its session tree and new-workspace action.

## [0.16.0] - 2026-12-07

### Changed

- `/mcp`, `/plugins` (and `/plugin`), their Command Center items, the MCP and plugin manager screens and the usage limits of extra Claude Code and Codex profiles moved to Atrium Toolbox, a separate plugin in this repository (`plugins/atrium-toolbox`). Atrium no longer registers them, so it cannot hide Atrium Toolbox's own slash commands. The usage sources keep their IDs (`claude-profiles`, `codex-profiles`) and account keys, so card order, hidden cards and sidebar pins carry over once Atrium Toolbox is installed. Update Atrium first, then install Atrium Toolbox. While an Atrium release from before the split is enabled, it holds these usage sources and the daemon refuses Atrium Toolbox (`Duplicate usage source: claude-profiles`): installing it is rolled back, and enabling an installed copy leaves it failed. After updating Atrium, install Atrium Toolbox, or reload it (Settings > Plugins, or `paseo plugin reload`) if it was already installed.

### Added

- A one-time notice at the top of the Atrium sidebar says that `/mcp`, `/plugins` and the usage limits moved to Atrium Toolbox. Closing it keeps it closed on that device (sidebar setting `toolboxMovedDismissed`). The notice is temporary: remove it, with its strings and the setting, in the second Atrium minor release after the one that ships this change.

## [0.15.0] - 2026-12-07

### Added

- Collapse all / Expand all, at the top of the sidebar: folds or opens every agent or workspace row that has child sessions or built-in subagents at once. Projects, session groups and General keep their own fold. The ⋯ next to it holds Start parent rows collapsed, a setting for this device: rows that have children start folded, including ones that get their first child later, and a row you open by hand stays open. Turning it off leaves the rows you folded yourself folded. Opening a session that sits under a folded row opens the rows above it once, so it shows in the tree.

### Changed

- A folded project or session group header counts only its top-level sessions, the rows you see when you open it. Sub-sessions are already counted on their parent row, so they are no longer counted twice. The most urgent state shown on the header still covers every session below.

## [0.14.0] - 2026-12-06

### Added

- Recently archived, at the bottom of the sidebar: the last three sessions archived in the past day, each with Restore. In Paseo, closing an agent's tab (Cmd+W included) archives and stops it with no undo; Restore brings the session back with its conversation and opens it. A session archived within the last minute is highlighted and the section opens by itself, so a tab closed by mistake is one press away. A sub-agent archived with its parent is folded into the parent's row. If its workspace was archived too, the restored session may stay out of the tree until the workspace is restored in Paseo.
- Session groups: put the sessions you pick, from any project, in named groups at the top of the sidebar. A row's group button (Layers icon; long-press menu on mobile) adds the session to a group or starts a new one. A grouped session leaves its project's tree, with the sessions under it, shows its project's name, and goes back when taken out. Group headers fold, show how many sessions they hold and the most urgent state when folded, and their menu renames, moves or deletes the group (its sessions go back to their projects). Drag a group's sessions to reorder them. Groups are kept by the daemon in `project-order.json` (`groups`), so every client sees them; older clients ignore them.
- Local development installs can show `Atrium Dev` in the plugin list, the sidebar view picker and the top of the sidebar.

## [0.13.0] - 2026-12-05

### Added

- Built-in Claude Code and Codex subagents show as small dimmed rows under the agent that started them, with a running or failed mark; finished ones fold into one "Subagents done: N" line, and selecting a row opens the parent in Panes at that call.
- Delete a chat for good from its row in General, as in the tree: the trash button on hover, or Delete session in the long-press menu on touch. It takes the chat's sub-sessions and archives the chat's workspace when nothing else is left in it.

### Fixed

- Deleting a session no longer leaves an empty workspace behind in Paseo's sidebar. The workspace it leaves without a session is archived with it; an empty worktree goes with its folder unless it has uncommitted changes, and a toast says when one stays. The confirmation lists what goes.

## [0.12.0] - 2026-12-04

### Added

- Each project has its own color, shown as a small tile with the project's first letter. It sits between the chevron and the name in the sidebar's project header and before the project name on each of the project's panes, so a pane can be matched to its project at a glance. The colors are muted so they don't read as family, worktree or status colors, which keep their meaning; the tile never colors a pane's border. Hidden projects show the tile faded, and so do panes of archived or removed sessions while the pane still knows their project. The color comes from the project's host and folder, so the same folder on two hosts is two projects, and two projects can share a color; their letters usually still tell them apart. Choosing a project's color is not available yet.

## [0.11.0] - 2026-12-03

### Added

- Panes can arrange chats in a balanced grid, select a chat by keyboard, maximize it, and restore the previous split. Named views let you recall a set of panes with their sizes or dock it beside the selected pane. In an aligned grid you can resize one segment of a divider independently.
- Each daemon can restore its own open panes and selection. An existing v0.10.0 browser layout seeds the first save. Concurrent saves use a revision check.

## [0.10.0] - 2026-12-03

### Changed

- Dragging a session out of the sidebar is one smooth motion: a card with the session's title lifts off the row and follows the pointer across the sidebar's edge, saying what letting go will do ("Drop to open here" over the panes, "Release to open in panes" elsewhere; dimmed and silent back over the sidebar, where letting go cancels). A drag that starts sideways becomes a pane drag at once, instead of first moving the row up or down.
- On a wide screen the Panes screen tiles the panes to fill the screen instead of scrolling sideways. Dropping a session on the left, right, top or bottom edge of a pane splits that pane in two, with a preview of the half it will take (red, and nothing happens, when the halves would be too small). A pane's grip moves it the same way. The lines between panes drag to resize and double-click to share the space equally. Closing a pane gives its space back to its neighbor. Sub-agents opened with their parent go below it. The layout is saved per browser (`atrium.panes.tiles.v1`); the open panes are unchanged, so older versions keep reading them.
- Panes answer what an agent asks, in place, with the same answers Paseo's chat sends: question forms (single or multiple choice, typed answers, dismiss), plan approval with the provider's own actions, and tool permissions (Allow / Deny, or the provider's actions). The "Answer in Paseo" banner only shows while a request hasn't arrived yet.
- Pane chats are easier to read: each tool call shows an icon, its command, file or query in monospace, lines added and removed for edits, and its state; consecutive tool calls fold into one line ("5 tools · Bash, Read, Edit") that opens to list them. To-do lists show as checklists with progress, reasoning folds to one line, errors stand out, your messages are bubbles, and Markdown headings are smaller to fit a pane. The server sends a tool's one-line summary (`tool`), to-do items (`todos`) and an error flag with each row; older clients ignore them.
- On a phone the panes stay in a row: the panes slide apart to open a dashed slot with the session's title where it will land, and the new pane fades in there on drop.

## [0.9.0] - 2026-12-03

### Added

- Delete a session for good from its row, next to Archive. Its sub-sessions and their history go with it; files on disk stay.
- Delete a project from Paseo from its header, next to Hide. Its workspaces and sessions are archived, its terminals stop and its folders stay on disk.
- Both deletes ask first, say they can't be undone, and refuse while a session is running, while a checkout has uncommitted changes (project delete) or when the target is on another host.

## [0.8.0] - 2026-12-02

### Added

- Set how many recent General chats to preview from the gear in the sidebar. The default is three, the count is saved on the device, and Show more reveals the rest.

### Changed

- Show the current Git branch below each session title, including the default branch and sessions that share a checkout.
- On collapsed project headers, show how many sessions are hidden.

### Fixed

- After archiving a session, open Paseo's New Workspace composer for the same project and host.

## [0.7.0] - 2026-11-28

### Changed

- Two or more consecutive rows in one checkout are grouped under a header line that names their branch (and worktree folder) once, lined up with their titles and joined to the color bar. Rows in the group no longer repeat the badge or the small worktree icon, and nothing is indented further: the header takes the place of the badge line the group's first row used to have. A lone row keeps its own badge, and the main checkout off its default branch gets a grey bar in a group. A worktree folder named after its branch (`feat/x` in `x`) no longer repeats as a chip next to the branch, so the branch name has room.
- Group general chats by host and add a host filter. With several hosts, each host previews one chat and expands independently. Empty hosts offer a new chat action.
- Show the number of hidden sessions on collapsed workspace rows.
- Open browser sign-in for Claude-hosted MCP connectors from the toolbox.

### Fixed

- Show general chats from every connected host in the General section.

## [0.6.0] - 2026-11-23

### Added

- A listing image of the usage cards for additional accounts (`assets/listing-05-usage.jpg`), made from sample data.
- "Hide from sidebar" replaces "Remove from sidebar": the current sidebar daemon saves visibility for projects on any host alongside sidebar order, keyed by project host and ID, and "Hidden projects" at the bottom shows a project again. Paseo projects, workspaces, sessions and files stay intact.
- Paseo's own sidebar can show Atrium's worktree badge too (Show menu > Worktree (Atrium)).
- Panes show who sent an instruction to a sub-agent ("From <name>"), the project and workspace under the pane title, and a banner with "Answer in Paseo" while the agent waits for permission.

### Changed

- A worktree's color bar runs unbroken through consecutive rows in the same checkout, so a run reads as one line instead of dashes. Runs follow the rows as drawn: a row after a parent's last child continues that child, and a collapsed row's hidden children do not count. The full badge shows on the first row of each run; a row in another checkout between two rows breaks the run, and the next one shows the badge again.
- A parent row can list the branches its nested sessions work on, under its title, led by an arrow and their count so it never reads as the row's own branch: `5 nested: feat/x` when collapsed, `3 nested: feat/x 2 · main 1` when they span several branches. An expanded row whose nested sessions are all on one branch shows nothing, since their badge and color bar already say it. Branches are in each worktree's color, most used first, collapsed sessions included.
- Panes send every message through the guarded `chat.send`: an archived or vanished session's pane keeps its history, shows its state, and takes no input; a host the server can't confirm gets a notice with "Open in Paseo" instead of a send. Sends keep steer behavior; attachments and interrupts are refused with an explicit error instead of dropping data or interrupting a turn.
- Folded projects, sub-trees and General stay folded across reloads (web, Electron).
- A workspace with no name of its own and one agent is named after that agent, so several workspaces on one branch no longer all read `main`.

### Fixed

- Claude Code messages in the toolbox (missing profile, timeouts, scope and marketplace warnings, sign-in status and MCP sign-in steps) were always shown in Korean. The Claude adapter now sends English like the other adapters, and the app shows them in its own language.
- The Simplified Chinese toolbox used two words for "agent". It now uses one.
- Compact layouts can rename workspaces from the long-press menu, and the empty panes screen explains the long press; compact web panes snap to a pane.
- Archive confirmations put each consequence on its own line, no longer claim shared or externally added worktrees are deleted, and always warn about unpushed changes; a toast says where an archived session went.
- Toolbox: refused source installs say why in the app's language and keep what was typed; MCP names are checked before the preview; MCP confirmations show the entry and what an add writes; the project line shows only where scopes apply.
- Accessibility labels for rows, folding and status marks are translated, and Arabic row text stays beside its icon.
- Pane move arrows are disabled when the family can't move; a workspace with no agent says why it can't open in panes.
- Additional usage cards retain full profile names in account labels and error attribution, show a Profile detail, and use distinct “Claude profiles” / “Codex profiles” source headings so they follow each provider's default card in native default order. Usage failures give concise login or retry steps. Server usage APIs expose no client locale, so these messages use English; per-account card titles and status-based ordering remain controlled by Paseo, and saved user order takes precedence.
- Usage reports include quota window lengths and original observation times, including cached Claude readings and Codex logs past reset, on Paseo 0.17.1 while retaining 0.16.1 support. Default and extra logins with the same known quota identity, and profile path aliases, no longer produce duplicate cards. Unknown identities remain separate rather than merging by email; Codex logins without a user claim stay separate even when they share a team account ID.

### Removed

- Atrium no longer manages Paseo plugins. The `/plugins` Paseo tab points to Settings > Plugins on the host, and the toolbox no longer fetches the Paseo plugin registry or runs Paseo plugin discovery, installation, updates or lifecycle commands. Claude Code, Codex and Antigravity tabs keep their profile, validation and preview behavior.
- Atrium no longer deletes Paseo projects. Removing a project from Paseo is done from Paseo's own sidebar; Atrium only hides it (see Added).

## [0.5.0] - 2026-11-22

### Changed

- A worktree badge shows in full once per run of sessions in the same checkout. A row whose parent or the sibling just above it works in the same worktree and branch shows only the badge's icon, in the worktree's color, on its title line. Before, five sub-agents started in one worktree repeated the same badge five times. A row with no badge or icon still means the main checkout on its default branch.

## [0.4.0] - 2026-11-21

### Changed

- With more than one host connected, the Atrium sidebar is split into a section per host, each headed by the host's name, so every project and session sits under the host it runs on. Projects move and drag within their host's section. The host name beside each project header, added in 0.3.2, is replaced by the section headers. With a single host nothing changes.

## [0.3.2] - 2026-11-21

### Fixed

- With more than one host connected, a folder open on two hosts showed as two project blocks with the same name. Each project header now shows its host's name next to the project name, and the menu and remove dialog name the host too. With a single host nothing changes.
- Two hosts' projects in the same folder shared one place in the hand-set order and moved together. The order now keeps each host's project separately. An order saved before this update still applies to every host's project in that folder until you reorder.

## [0.3.1] - 2026-11-21

Listing and documentation update. The plugin's behavior is unchanged.

### Added

- Simplified Chinese listing: `OVERVIEW.zh-CN.md` and a `zh-CN` name and description in the manifest.

### Changed

- Rewrote the marketplace listing (`OVERVIEW.md`) to be shorter, with the data access section grouped by network requests, commands, files and safeguards. It also corrects two errors carried over from earlier listings: the Paseo CLI subcommands Atrium runs (`plugin add`, `project ls`, `project delete`, not `plugin install`), and `/mcp` sign-in, which happens in each CLI with the toolbox showing the steps.
- The one-line description in the manifest and `package.json` now says what the plugin is for instead of listing its features.
- Replaced the listing images with four screenshots of the real interface, taken with sample data (1600x900 JPG): the agent tree with worktree badges, panes, the plugins screen and the command check before a change. The earlier banner and screenshots are removed, and the README uses the new images.

## [0.3.0] - 2026-11-21

### Added

- Plugin icon (`assets/icon.png`) and a store banner (`assets/hero-dark-1600.jpg`). The manifest now sets `icon` and puts the banner first in `media`.
- Plugin store redesign in `/plugins`: cards with icons (initials when a plugin has none), search, category chips, sort options per ecosystem, a Featured badge, and a detail sheet with version, installs, license, scope, source and homepage.
- Clear install states on cards and in the detail sheet: installing, updating, removing, enabling and disabling with a spinner; installed; update available; and failures with Retry and Dismiss. A running action can continue in the background.
- Installed tab filters (All, Updates, Errors, Enabled, Disabled with counts) and a "Needs attention" sort.
- Install from source: Paseo plugins from a git repository (`owner/repo` or https URL, with an optional branch, tag, commit and subfolder), an npm package or a local folder. Antigravity plugins from a GitHub https URL or a local folder. Claude Code plugins from a marketplace that has not been added yet.
- Install scopes (user, project, local) for Claude Code plugins.
- Previews before adding, removing or updating a marketplace.
- Catalog metadata: author, version, installs, license, featured, updated date, categories and update availability.

### Changed

- A pane whose live updates stopped (daemon restart, lost connection) now reconnects by itself shortly after its host is back online, instead of waiting for the retry button. If that retry fails too, the button stays until the next reconnect.
- A source install is pinned at preview time (git refs to a commit, npm tags to an exact version) and runs only with that single-use preview, within 10 minutes, so it installs exactly what was shown.
- Claude Code marketplace sources must be `owner/repo`, an https or `git@` URL, or an absolute path. Relative paths such as `./foo` are now rejected.
- Commands and errors shown in the app no longer include credentials, query strings or fragments from URLs.
- More natural wording in every toolbox language, including French typography (no-break spaces before `:`, `;`, `?` and `!`) and consistent terms in Russian and Japanese.
- Reworded the General and panes screen text in every non-English language to read like native app text: Korean, Japanese and Simplified Chinese now use one word for "pane" as the sidebar does, French uses its spacing rules and apostrophes, and dashes in sentences are replaced by normal punctuation.

### Fixed

- Panes screen text was only translated into English, Korean and part of Japanese. It is now available in all nine languages the sidebar supports.
- Pane rows no longer show English text made on the server: tool calls show the tool name once with a translated status, and context compaction, plugin and unknown rows are translated in the app. Raw error messages are logged instead of shown.
- Separate assistant replies loaded from history were joined into one paragraph. Only live streaming pieces of the same reply are joined now.
- After a reconnect, retrying a pane keeps the history already loaded, clears the old error, and ignores late events from the previous subscription. While the server is reconnecting by itself, a pane that already shows messages says so instead of offering a retry button.
- Reordering or resizing a pane in the web app was silently cancelled when text was selected on the page.
- A closed pane's width came back when the same session was reopened before a restart. Sessions whose parent links form a loop could disappear from the panes screen.
- Worktree badges disappeared with git older than 2.36.
- With more than one host connected, a remote session could show the worktree badge of a local folder with the same path. Badges are now looked up per host, and are not shown when the plugin cannot tell which host it runs on.
- The Claude Code installed list showed project and local installs from every project on the machine, often many times over. It now shows user-wide installs, plus the project and local installs of the open project, and the catalog marks a plugin installed only on that basis.

## [0.2.1] - 2026-11-21

### Fixed

- Managed installs and updates now build without local development dependencies.

## [0.2.0] - 2026-11-20

### Added

- Panes screen: open many agent chats side by side. Only the panes near the viewport are mounted and subscribed, so there is no fixed limit on how many can be open.
- Drag a session out of the sidebar to open it as a pane. If the panes screen is closed, it opens with the session added. Sessions can also be opened from a hover button, the long-press menu on mobile, and the Command Center.
- Parent and child sessions are grouped: they sit next to each other, parents first, share a color and a connecting line, and move together. Dropping a parent offers to add its sub-agents that are not open yet.
- A composer in each pane. A message sent while the agent is working is added to the current turn instead of interrupting it, and Enter during IME composition (Korean, Japanese, Chinese) does not send.
- Reorder panes by dragging the grip in the pane header, resize panes from their right edge (double-click resets), and keep both across restarts.
- Plugin RPCs `chat.timelines` (live timelines for many agents), `chat.timeline.older` (older history) and `chat.links` (parent and child links).
- Worktree badges on sidebar sessions: a session in a linked `git worktree` shows its branch, the worktree folder and a color bar shared by every session in that worktree. A session in the main checkout shows its branch only when it is off the default branch or on a detached HEAD. Needs `git` on the daemon host; folders outside git show no badge.

### Fixed

- Light themes whose surface color is not a six-digit hex value (for example `#fff` or `rgb(...)`) were treated as dark.

## [0.1.0] - 2026-11-20

First public release.

### Added

- Agent tree sidebar ("Nested agents"): workspaces and agents shown as a tree, with sub-agents nested under the agent that started them, fold and unfold, provider marks, and status and running counts.
- Project and session ordering by drag and drop on desktop and a long-press menu on mobile. The order is kept on the daemon.
- Removing a project from the sidebar, a pinned General section for conversations outside any project, and archiving a session's workspace when nothing else runs there.
- Usage cards for additional Claude and Codex accounts: plan, limit windows with reset times, and local token totals.
- MCP and plugin toolbox: `/mcp` and `/plugins` screens for Claude Code, Codex, Antigravity and Paseo, with a confirmation that shows the exact command before any change.
- Sidebar and toolbox text in nine languages (English, Korean, Japanese, Simplified Chinese, Spanish, French, Brazilian Portuguese, Russian, Arabic), falling back to English.
- Screenshots, `LICENSE` (MIT) and `README.md`.

### Changed

- Renamed from `paseo-nested-agents` to Atrium (plugin ID `atrium`). The sidebar view is now named Atrium.
- Project and session order is stored in `$PASEO_HOME/atrium/project-order.json`. If that file does not exist, the order from the old `nested-agents/project-order.json` is copied once and the old file is kept.
- Rewrote `OVERVIEW.md` for the plugin listing, including the data access it needs.

### Fixed

- Agents waiting for permission, including sub-agents, are shown in amber and are no longer counted as running.
- The toolbox confirmation shows the full command and no longer repeats warnings.
- Calls to the Paseo CLI pass `--home` explicitly, and displayed paths are shortened to `~` only inside the home folder.

[Unreleased]: https://github.com/Mr-DooSun/atrium/compare/v0.57.0...HEAD
[0.57.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.57.0
[0.56.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.56.0
[0.55.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.55.0
[0.54.1]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.54.1
[0.54.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.54.0
[0.53.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.53.0
[0.52.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.52.0
[0.51.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.51.0
[0.50.1]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.50.1
[0.50.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.50.0
[0.49.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.49.0
[0.48.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.48.0
[0.47.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.47.0
[0.46.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.46.0
[0.45.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.45.0
[0.44.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.44.0
[0.43.2]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.43.2
[0.43.1]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.43.1
[0.43.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.43.0
[0.42.1]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.42.1
[0.42.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.42.0
[0.41.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.41.0
[0.40.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.40.0
[0.39.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.39.0
[0.38.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.38.0
[0.37.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.37.0
[0.36.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.36.0
[0.35.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.35.0
[0.34.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.34.0
[0.33.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.33.0
[0.32.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.32.0
[0.31.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.31.0
[0.30.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.30.0
[0.29.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.29.0
[0.28.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.28.0
[0.27.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.27.0
[0.26.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.26.0
[0.25.1]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.25.1
[0.25.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.25.0
[0.24.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.24.0
[0.23.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.23.0
[0.22.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.22.0
[0.21.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.21.0
[0.20.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.20.0
[0.19.1]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.19.1
[0.19.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.19.0
[0.18.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.18.0
[0.17.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.17.0
[0.16.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.16.0
[0.15.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.15.0
[0.14.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.14.0
[0.13.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.13.0
[0.12.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.12.0
[0.11.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.11.0
[0.10.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.10.0
[0.9.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.9.0
[0.8.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.8.0
[0.7.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.7.0
[0.6.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.6.0
[0.5.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.5.0
[0.4.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.4.0
[0.3.2]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.3.2
[0.3.1]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.3.1
[0.3.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.3.0
[0.2.1]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.2.1
[0.2.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.2.0
[0.1.0]: https://github.com/Mr-DooSun/atrium/releases/tag/v0.1.0
