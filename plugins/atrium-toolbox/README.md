# Atrium Toolbox

A Paseo plugin that manages MCP servers and plugins for Claude Code, Codex and Antigravity, and shows usage limits for your additional Claude and Codex accounts. `/mcp` and `/plugins` (or `/plugin`) open full screens in an agent chat: list, add and remove MCP servers, browse marketplace catalogs, and install, update, enable, disable and remove plugins per profile (account). Plugin and marketplace changes and MCP additions show the exact command before they run.

Atrium Toolbox used to be part of [Atrium](https://github.com/Mr-DooSun/atrium/blob/main/README.md), the multi-agent sidebar. It works on its own; you don't need Atrium installed.

![Plugin catalogs in Atrium Toolbox](assets/listing-03-plugins.jpg)

![Install review showing the exact command](assets/listing-04-install-review.jpg)

![Usage cards for additional Claude and Codex accounts](assets/listing-05-usage.jpg)

## Features

- **MCP manager.** `/mcp` lists, adds and removes MCP servers for Claude Code, Codex and Antigravity. Claude-hosted connectors can continue sign-in in the browser; other servers show how to sign in with the provider's CLI.
- **Plugin and marketplace manager.** `/plugins` has searchable catalogs and installed lists for Claude Code and Codex, enable, disable and update for Claude Code, enable and disable for Antigravity, and installs from a marketplace not added yet (Claude Code) or a GitHub URL or local folder (Antigravity). The Paseo tab sends you to Paseo's own Settings → Plugins.
- **Profiles and install review.** Each account is its own profile, and one change can run on several profiles. Every change asks first; plugin, marketplace and MCP additions show the exact command for each profile, its source and any warnings.
- **Usage limits for additional accounts.** Cards in Paseo's usage panel for each extra Claude or Codex account configured as a Paseo provider: plan, 5-hour, weekly and model-specific limits with reset times, and local token totals.

Available in English, Korean, Japanese, Simplified Chinese, Spanish, French, Portuguese (Brazil), Russian and Arabic.

See [OVERVIEW.md](OVERVIEW.md) for the full description.

## Requirements

- Paseo 0.16.1 or later.
- The agent CLIs you want to manage (`claude`, `codex`, `agy`) installed on the daemon host. A missing CLI shows as not installed.
- For usage cards: a Claude or Codex account configured as a Paseo provider (for example a custom provider that extends `claude` with its own `CLAUDE_CONFIG_DIR`) and logged in.

Usage also recognizes existing CLI directories that match a configured provider ID, such as `~/.claude-pb1` for `claude-pb1` or `~/.codex-work` for `codex-work`. This applies to standard CLI commands when no login directory or external endpoint is configured. Toolbox reads the CLI login and usage directly. To show a newly configured provider ID as its own card title, reload Atrium Toolbox.

## Install

From the Paseo plugin registry:

```bash
paseo plugin add mr-doosun/atrium-toolbox
```

Or install directly from Git:

```bash
paseo plugin add git:Mr-DooSun/atrium:plugins/atrium-toolbox
```

You can also paste either identifier into **Settings → Plugins → Plugin source** and select **Install plugin**. Everything works without further setup.

### Coming from Atrium 0.15 or earlier

Atrium 0.15 and earlier register the same usage sources (`claude-profiles`, `codex-profiles`) as Atrium Toolbox, and the daemon refuses a second copy. Install in this order:

1. Update Atrium to the version that no longer includes the toolbox and usage cards.
2. Install Atrium Toolbox.

If you install Atrium Toolbox while an older Atrium is still enabled, the daemon rolls the install back with `Duplicate usage source: claude-profiles`. If Atrium Toolbox is already installed and shows as failed, update Atrium, then reload Atrium Toolbox in **Settings → Plugins**.

Because both versions use the same usage source IDs, your usage cards keep their order, hidden state and sidebar pins.

## Data access

Atrium Toolbox runs on the daemon host with your user's permissions and sends no telemetry. In short:

- It sends each additional Claude account's OAuth token to `https://api.anthropic.com/api/oauth/usage` to read that account's limits.
- It runs the `claude`, `codex` and `agy` CLIs (and, on macOS, `/usr/bin/security` to read Claude logins from the Keychain). Changes run only after you confirm.
- It reads Paseo's provider config, the additional accounts' identity, credential and session-log files, and MCP config files. It writes Antigravity's `mcp_config.json` only when you change an Antigravity MCP server.

The complete list of commands, files and network requests is in [OVERVIEW.md, Data access](OVERVIEW.md#data-access-and-limits). Usage details are in [docs/usage-monitor.md](https://github.com/Mr-DooSun/atrium/blob/main/plugins/atrium-toolbox/docs/usage-monitor.md).

## Development

Atrium Toolbox lives in the Atrium repository. Run checks from the repository root:

```bash
npm install
npm run typecheck:toolbox
npm run test:toolbox
```

Branching, release and review rules are in [RELEASING.md](https://github.com/Mr-DooSun/atrium/blob/main/RELEASING.md).

## License

[MIT](LICENSE)
