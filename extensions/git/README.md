# Lattice Git

A focused Git tool window for VS Code and Cursor: commit graph, staging, diffs, branches, blame and history in one place, using the editor's own theme and fonts.

## Features

- **Commit graph and history** — lanes, refs, search (plain or regex, match case), author/date/path filters, go-to-commit, parent/child navigation, signature badges, merge-parent selection, containing branches, multi-selection with hash copy, and batch cherry-pick, revert, squash, drop and fixup.
- **Local history editing** — reword, fixup, squash, drop, interactive rebase, reset (soft/mixed/keep/hard) and undo last commit.
- **Working tree and diffs** — staged and unstaged files, multi-select batch actions, directory grouping, hunk and line staging or discarding, Accept Ours/Theirs for conflicts, unified and side-by-side diffs with word-level highlighting, per-hunk checkboxes, Wrap, pinned gutters and active editor theme token colours.
- **Commits and remotes** — commit, amend, sign-off, author override, run-hooks toggle, commit templates, recent messages, selected-file commits, commit & push, fetch, pull (merge/rebase/ff-only), push options (follow tags, all tags, remote, force-with-lease), branches, tags, stash, patch files, cherry-pick, revert, compare, remotes and worktrees.
- **Background auto fetch** — fetches while the window is focused and idle; the Fetch menu and settings control mode, interval, tags and pruning; manual fetches reset the interval, and failures back off without error notifications.
- **Recovery and diagnostics** — continue/skip/abort for merge, rebase, cherry-pick and revert; blame, file history, reflog recovery and a Git console with command history.
- **Open file** — every diff and blame header opens the file in an editor tab through the editor's own command; commits open the file as it was in that commit when it is no longer in the working tree.
- Credentials stay in Git's own configuration and credential helpers.

## Install

In Cursor, open the Extensions view, search for **Lattice Git** and choose **Install**. Then run **Lattice Git: Open Git Tool Window** from the Command Palette (`⌘⌥G` on macOS, `Ctrl+Alt+G` elsewhere).

In VS Code, download `lattice-git-0.21.0.vsix` from [GitHub Releases](https://github.com/mustafaulker/lattice/releases/latest) and choose **... → Install from VSIX...** in the Extensions view. The same file works in Cursor.

## Notes

- The window runs the repository's own `git` binary, so hooks, credential helpers and SSH agent configuration behave as they do in the terminal.
- Merge conflict resolution uses the editor for line-level edits. Open conflicted files from the Changes banner, or right-click one to accept the current or incoming version and stage the result.
- Destructive actions show a confirmation with the command that will run.

## Update

Installed from the Extensions view, the extension updates automatically. Installing a VSIX turns that off: install each new VSIX over the existing version, or in Cursor turn on **Auto Update** on the extension's page. Settings are preserved.

## Settings

Settings live under **Lattice Git**. Appearance uses `lattice.git.ui.density`, `typeScale`, `radius`, `motion`, `fontFamily`, `accent`, `zebra`, `monoValues` and `relativeDates`. Git adds `statusBar`, `pullMode`, `runHooks`, `confirmDestructive`, `logLimit`, `autoRefresh` and the background auto fetch settings:

- `lattice.git.autoFetch` — `off`, `default` or `all`
- `lattice.git.autoFetchInterval` — seconds, 15–86400 (default 180)
- `lattice.git.autoFetchTags` — `auto`, `all` or `none`
- `lattice.git.autoFetchPrune` — default `true`

The Fetch menu updates the auto fetch settings directly, writing to the scope that already overrides them or to user settings. Defaults follow the editor theme and fonts.

Release notes live in [CHANGELOG.md](https://github.com/mustafaulker/lattice/blob/main/extensions/git/CHANGELOG.md). Licenses of the bundled libraries ship with the extension in `THIRD_PARTY_NOTICES.txt`.
