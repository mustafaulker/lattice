# Lattice Git

Read and shape your repository without leaving the editor, and take back what plain Git cannot undo.

![Commit graph](https://raw.githubusercontent.com/mustafaulker/lattice/main/docs/images/git-log.png)

## Features

- **History:** commit graph, search, cherry-pick, revert, reword, squash, interactive rebase and reset.
- **Changes:** stage or discard files, hunks and lines, side-by-side diffs, conflict resolution.
- **Undo:** take back discards, resets, history edits, stashes and deleted branches.
- **Remotes:** push, pull, background fetch, branches, tags, patches and worktrees.
- **Reviews:** open merge requests and pipelines from GitHub and GitLab, and any two branches side by side.
- **More:** insights, blame, file history, reflog and a Git console.

## Usage

Run **Lattice Git: Open Git Tool Window** (`Ctrl+Alt+G`, `⌘⌥G` on macOS).

Lattice runs your own `git` (2.23 or newer), so hooks, credentials and SSH work as they do in the terminal.

Merge requests and pipelines use the editor's GitHub sign-in, or a token with the `read_api` scope for GitLab. Self-hosted GitHub servers go in `lattice.git.hosting.servers`.

[Changelog](https://github.com/mustafaulker/lattice/blob/main/extensions/git/CHANGELOG.md)
