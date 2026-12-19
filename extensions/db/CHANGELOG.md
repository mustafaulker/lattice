# Changelog

Notable changes to Lattice Database, following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- SQLite databases.
- A review of row changes with old and new values before they are saved.
- Charts for query results, column summaries and figures for server activity.
- One import window for all clients, files, addresses and pasted text.
- Open tabs, queries and unsaved row changes return after a restart.

### Changed

- New connection form that accepts a pasted address.
- Faster schema diagram and Redis key browser that show relations and folders.
- New icon and clearer colors in light and high contrast themes.

### Fixed

- Rows and Redis values that changed in the meantime are no longer overwritten.
- Each console has its own connection, so settings, temporary tables and transactions stay inside it.
- Line breaks, large numbers and binary values keep their exact value.
- Scripts with triggers, routines or quoted text are no longer split in the wrong place.
- Sorting, filtering or closing a table asks before unsaved changes are dropped.

## [0.22.3] - 2026-12-19

### Changed

- No user-facing changes.

## [0.22.2] - 2026-12-19

### Fixed

- Show keyboard shortcuts for the current platform.

## [0.22.1] - 2026-12-19

### Added

- Publish the extension on the VS Code Marketplace.

### Changed

- Shorten the setting descriptions.

## [0.22.0] - 2026-12-19

### Changed

- Update the bundled libraries.

## [0.21.1] - 2026-12-19

### Added

- Publish the extension on Open VSX.
- Include the licenses of bundled libraries in `THIRD_PARTY_NOTICES.txt`.

## [0.21.0] - 2026-12-19

No user-facing changes.

## [0.20.1] - 2026-12-19

No user-facing changes.

## [0.20.0] - 2026-12-19

### Added

- Import connections from pgAdmin 4, JetBrains IDEs, Another Redis Desktop Manager, RESP.app, RedisInsight, `redis://` URLs and JSON.
- Organize connections in nested groups with icons and colours.
- Save connections per project or for all projects, and filter them by type.

### Fixed

- Fix Run at Cursor leaving the statement selected.
- Close open connections when all saved connections are removed.
- Stop caching failed table reads.
