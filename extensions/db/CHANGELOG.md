# Changelog

Notable changes to Lattice Database, following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.1] - 2026-12-24

### Fixed

- A failed connection says what is wrong: no saved password, an unknown host, a closed port or a server that does not answer.
- Redis reports why it could not connect, and at once, instead of “Redis connection failed” after several tries.
- A long list of Redis databases scrolls instead of pushing the connections out of sight.

## [1.2.0] - 2026-12-21

### Changed

- Server activity stops refreshing while the window is hidden, and foreign key suggestions and the review's SQL are not read again each time.
- Paging, sorting and filtering a table reuse its columns until you reload it, and a key type filter applies at once.

### Fixed

- Notifications no longer cover the status line; long errors scroll and can be copied.
- The rows below no longer show through a cell editor taller than its row.
- Long names in the explorer no longer push their icon out of line.

## [1.1.0] - 2026-12-21

### Added

- Cancel connecting, search the import list and mark saved connections.

## [1.0.0] - 2026-12-20

### Added

- SQLite support.
- Review of row changes before saving.
- Charts and column summaries.
- Import from files, addresses and pasted text.

### Changed

- New icon, better support for light, high contrast and Cursor themes.
- Simpler connection form and import.
- Faster diagram and Redis key browser.
- Restore tabs, queries and unsaved changes after a restart.

### Fixed

- Prevent data loss when editing rows and Redis values.
- Keep settings and transactions inside their console.
- Split SQL scripts correctly.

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
