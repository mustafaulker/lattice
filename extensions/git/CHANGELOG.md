# Changelog

Notable changes to Lattice Git, following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.1] - 2026-12-24

### Changed

- No user-facing changes.

## [1.2.0] - 2026-12-21

### Added

- Merge requests and pipelines from GitHub and GitLab: the changes of any merge request, the jobs of a pipeline by stage, and check out.
- Compare any two branches, swap the sides or show only the changes since they split.

### Changed

- Going back to a tab or to a log or merge request filter shows what was read before, and reads it again only when the repository has changed; merge requests and pipelines are read again after a minute.
- An action reads the repository once instead of several times, and polling stops while the window is hidden.
- Changes to ignored files, such as build output, no longer refresh the window.

### Fixed

- Notifications no longer cover the status line; long errors scroll and can be copied.
- A favorite branch's star no longer sits in a frame.

## [1.1.0] - 2026-12-21

### Changed

- No user-facing changes.

## [1.0.0] - 2026-12-20

### Added

- Undo for discards, resets, history edits, stashes and branches.
- Commit insights.
- Keyboard navigation.
- Support for `git.path`.

### Changed

- New icon, calmer diff colors, better support for light, high contrast and Cursor themes.
- Faster diffs and history.
- Restore the window and unfinished commits after a restart.

### Fixed

- Prevent data loss when discarding, staging, rebasing and force pushing.
- Report failed and slow commands correctly.
- Show the changes of conflicted files.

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
