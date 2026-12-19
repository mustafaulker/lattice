# Changelog

Notable changes to Lattice Git, following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Undo for discards, resets, history edits, dropped stashes and deleted branches.
- Insights: commits per day and week, people and the files that change most.
- The window, unfinished commit messages and a planned rebase return after a restart.
- Lists, branches, history and diffs work with the keyboard.
- The `git.path` setting is used.

### Changed

- Large diffs, long histories and idle repositories need far less work.
- New icon and clearer colors in light and high contrast themes.

### Fixed

- Discarding or staging a file never touches nested repositories, ignored files or files with similar names.
- Hunks of an outdated diff are refused, and files that are not UTF-8 keep their bytes.
- Force push is refused when the remote has commits you have not seen.
- Reworded messages stay with their commits during a rebase.
- Slow pushes and hooks no longer end with a false error, and failed commands are reported.

## [0.22.3] - 2026-12-19

### Fixed

- Stop watching the repository after shutdown.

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

- Fetch in the background while the window is focused and idle, with settings for mode, interval, tags and pruning.

### Fixed

- Fix the commit log failing when its branch filter points to a deleted, renamed or pruned branch.
- Copy the selected text instead of a commit hash when text is selected.
