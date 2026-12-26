# Changelog

All notable changes to Atrium Toolbox are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/). Before 1.0, bug fixes go in a patch release (0.1.x), and new
features or behavior changes go in a minor release (0.2.0).

## [Unreleased]

### Fixed

- Browsing the Codex plugin store from many folders no longer makes the plugin use more and more memory. It keeps the lists of the last four folders and drops them after five minutes; before, every folder's list stayed until a plugin was installed or removed.
- Opening the Codex store twice at the same moment reads the list once, and a list read while a plugin was being installed no longer comes back afterwards with the old state.
- With the keyboard open, a long field no longer jumps between its end and its first line, or back to its end while you edit the middle. The page scrolls to a field taller than the space left once each time you focus it.

## [0.1.3] - 2026-12-15

### Changed

- Put the MCP, plugins and store screens on the 4px spacing grid (8, 12, 16 and 24 instead of 6, 10, 14 and 20).

## [0.1.2] - 2026-12-14

### Fixed

- In the Paseo iOS and Android apps, keep the field being typed in on the MCP and Plugins screens above the on-screen keyboard.

## [0.1.1] - 2026-12-13

### Changed

- OVERVIEW.md and OVERVIEW.zh-CN.md end the "Moving from Atrium" section with a line that says what Atrium (`mr-doosun/atrium`) is.

## [0.1.0] - 2026-12-07

### Added

- `/mcp`, `/plugins` (and `/plugin`), their Command Center items, MCP and plugin manager screens, and usage limits for extra Claude Code and Codex profiles move here from Atrium.
- Usage source IDs and account keys stay the same, so saved card order, hidden cards and sidebar pins carry over. Update Atrium first, then install Atrium Toolbox: older Atrium versions register the same usage sources and cannot run alongside it.

[Unreleased]: https://github.com/Mr-DooSun/atrium/compare/atrium-toolbox-v0.1.3...HEAD
[0.1.3]: https://github.com/Mr-DooSun/atrium/releases/tag/atrium-toolbox-v0.1.3
[0.1.2]: https://github.com/Mr-DooSun/atrium/releases/tag/atrium-toolbox-v0.1.2
[0.1.1]: https://github.com/Mr-DooSun/atrium/releases/tag/atrium-toolbox-v0.1.1
[0.1.0]: https://github.com/Mr-DooSun/atrium/releases/tag/atrium-toolbox-v0.1.0
