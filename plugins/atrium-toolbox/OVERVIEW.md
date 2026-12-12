Atrium Toolbox is an MCP and plugin manager for Claude Code, Codex and Antigravity in Paseo, plus usage limits for your additional Claude and Codex accounts. In an agent chat, `/mcp` lists, adds and removes MCP servers, and `/plugins` browses marketplace catalogs and installs, updates, enables or disables plugins, per profile (account), after showing the exact command. Usage cards in Paseo's usage panel show the plan, 5-hour, weekly and model-specific limits of each additional Claude or Codex account in a multi-account setup.

Atrium Toolbox works on its own and does not need Atrium. It is the toolbox and usage part that used to ship inside Atrium; the Atrium sidebar and panes stay in Atrium.

## MCP and plugin management

In an agent chat, `/mcp` and `/plugins` open full screens in place of the providers' own commands. The Command Center has the same items.

- `/mcp` lists, adds and removes MCP servers for Claude Code, Codex and Antigravity. For Claude-hosted connectors it offers to continue sign-in in the browser. For other servers it shows how to sign in with the provider's CLI.
- `/plugins` manages Claude Code, Codex and Antigravity plugins by profile. Claude Code and Codex have searchable catalogs and installed lists. Claude Code also supports enabling, disabling and updating plugins, and Antigravity supports enabling and disabling them. You can install from a GitHub URL or local folder for Antigravity, or from a marketplace not added yet for Claude Code.
- The Paseo tab directs you to the selected host’s Settings → Plugins, where Paseo handles browsing, installation and updates.
- Each account is its own profile, and one change can run on several profiles. Every change asks for confirmation first. Plugin and marketplace changes and MCP additions also show the exact command for each profile, its source and any warnings; removing an MCP server shows a warning instead of a command.

## Usage limits for additional accounts

Paseo's usage panel covers your default Claude and Codex accounts. Atrium Toolbox adds a card for each other account configured as a Paseo provider, for example a custom provider that extends `claude` with its own `CLAUDE_CONFIG_DIR`. The Claude profiles and Codex profiles sources preserve the configured profile names. A card shows the plan, the 5-hour, weekly and model-specific limits with reset times, and local token totals. On Paseo 0.17.1, the quota window length and observation time also support Paseo’s usage forecasts. More detail is in [the usage monitor notes](https://github.com/Mr-DooSun/atrium/blob/main/plugins/atrium-toolbox/docs/usage-monitor.md).

## Moving from Atrium

Atrium versions before the split included these screens and usage cards. Update Atrium first, then install Atrium Toolbox: both use the same usage source IDs (Claude profiles and Codex profiles), so the cards keep their order, hidden state and sidebar pins, and Paseo refuses a second copy of the same source instead of showing duplicate cards. Atrium no longer registers `/mcp` or `/plugins`. If Atrium Toolbox was installed while an older Atrium was enabled and shows as failed, update Atrium, then reload Atrium Toolbox in Settings, Plugins.

## Setup

Requires Paseo 0.16.1 or later. `/mcp`, `/plugins` and the usage cards work right away.

- MCP and plugin management uses the CLIs installed on the daemon host: `claude`, `codex` and `agy`. A missing CLI shows as not installed.
- Usage cards need the extra account configured as a Paseo provider and logged in.

The screens are available in English, Korean, Japanese, Simplified Chinese, Spanish, French, Portuguese (Brazil), Russian and Arabic, following the app language.

## Data access and limits

Atrium Toolbox runs on the daemon host with your user's permissions. It sends nothing to its author and collects no telemetry. Account emails appear on usage cards and in the toolbox. MCP environment values and headers are not sent to the app, and the toolbox masks tokens and other secrets it finds in command output.

**Network requests the plugin makes**

- Each additional Claude account's OAuth token goes to `https://api.anthropic.com/api/oauth/usage` to read its limits, at most once a minute per account. Redirects are refused, and the token is not logged, stored or returned to the app.
- For a Claude-hosted connector, the daemon passes the Claude authorization link to the Paseo client. The client opens it on `claude.ai` only when you select the browser sign-in action.

**Commands it runs on the daemon host** (separate processes, no shell, each name, source and option value passed as its own argument)

- Each profile's own CLI with that profile's environment: `claude` (`auth status`, `mcp`, `plugin`, `plugin marketplace`), `codex` (`login status`, `mcp`, `plugin`, `plugin marketplace`) and `agy` (`--version`, `plugin`). Listing runs when a screen opens; changes run only after you confirm. These CLIs may contact their own services, for example to check MCP servers or download plugins.
- For a Claude-hosted connector, `claude mcp login --no-browser -- <name>` requests an authorization link using the selected profile after you confirm.
- Plugin changes: `claude plugin install`, `uninstall`, `enable`, `disable` and `update` (with `-s` for the scope, and `--marketplace` when the marketplace is not added yet) and `claude plugin marketplace add`, `remove` and `update`; `codex plugin add` and `remove` and `codex plugin marketplace add`, `remove` and `upgrade`; `agy plugin install`, `uninstall`, `enable` and `disable`.
- On macOS, `/usr/bin/security find-generic-password` to read an additional Claude account's login from the Keychain.

**Files it reads**

- `~/.paseo/config.json` (or `$PASEO_HOME/config.json`) to find the configured providers.
- Claude account state comes from `.claude.json` in the config directory, with `~/.claude.json` as a fallback when no config directory is set. Atrium Toolbox reads `oauthAccount` for email, organization and plan metadata and hashes `accountUuid` with `organizationUuid` to identify duplicate accounts. For additional accounts it reads token counts from session logs under `projects/` and, outside macOS, the OAuth login from `.credentials.json` in the credential directory.
- Codex account state comes from `auth.json` in each config directory. Atrium Toolbox decodes local token claims for email and plan. For duplicate detection it hashes `tokens.account_id` (or `chatgpt_account_id` from the ID token) together with the ID token’s `chatgpt_user_id` (or `sub`). The two `chatgpt_*` fields come from the ID token’s `https://api.openai.com/auth` claim. For additional accounts it reads token counts and limit snapshots from logs under `sessions/`.
- MCP and plugins, Claude Code: `.claude.json` in the profile's config directory (or `~/.claude.json`) and the chat folder's `.mcp.json` (MCP names only); `plugins/known_marketplaces.json` in the config directory and each added marketplace's `.claude-plugin/marketplace.json` (plugin names, versions, authors, homepages, categories, licenses).
- MCP and plugins, Codex: the chat folder's `.codex/config.toml` (names only).
- MCP and plugins, Antigravity: `~/.gemini/antigravity-cli/settings.json` and the two `mcp_config.json` files listed below.

**Files it writes**

- Antigravity's `~/.gemini/config/mcp_config.json` or `<project>/.agents/mcp_config.json`, only when you add or remove an Antigravity MCP server.

**Files the CLIs write when you confirm a plugin change** (Atrium Toolbox does not edit them)

- Claude Code: user scope changes `settings.json` in the profile's config directory, project scope the chat folder's `.claude/settings.json`, local scope its `.claude/settings.local.json`. Installing from a marketplace not added yet also adds it to the profile's user settings. Plugin files go to `plugins` in the profile's config directory.
- Codex and Antigravity store plugins in their own locations.

**Safeguards and limits**

- The Toolbox validates sources for the provider that accepts them. It checks source formats such as marketplace names, GitHub URLs and existing local directories, and masks credentials in displayed URLs and command output.
- Usage discovery compares extra profiles with the default and daemon-configured Claude and Codex homes. It groups matching homes and matching hashed account identities. If the identity fields are missing, the config directory is the fallback. The raw account IDs and Codex tokens stay on the daemon host.
- Claude limits come from Anthropic's usage endpoint; accounts that use an API key, a custom base URL, Bedrock, Vertex or Foundry show no limits, and an expired login shows Paseo's re-login prompt.
- Codex limits come from the newest snapshot in local session logs, shown with the time it was recorded; they can be out of date, and a window past its reset time shows 0%.
- Codex MCP servers are user scope only. The toolbox shows sign-in steps for MCP servers that require authentication in the CLI. Antigravity plugins are browsed in Antigravity itself.

Atrium (`mr-doosun/atrium`) is the companion plugin with an agent tree sidebar that shows Claude Code and Codex subagents under their parent, and split-view Panes for many agent chats side by side.
