# AGENTS.md

Lattice is an npm workspace with two VS Code extensions. Setup, commands, PR titles and releases are described in [CONTRIBUTING.md](CONTRIBUTING.md).

## Layout

- `extensions/git`: Lattice Git
- `extensions/db`: Lattice Database. Every database implements the interfaces in `src/services.ts`; SQLite runs in child processes
- `packages/protocol`: shared RPC contracts, diff and patch builders, SQL dialects, graph layout
- `packages/ui`: shared React components, charts, editor wrapper and themes
- `tools`: build, packaging, smoke test and release scripts

Both extensions are self-contained bundles without runtime `node_modules` and share one version.

## Rules

- Never push to `main`, force-push or rewrite shared history. Open a pull request from a topic branch.
- Run `npm run format:check` and `npm run verify` before opening a pull request. For hosts, webviews or build tooling, also run `npm run package` and `npm run smoke:host`.
- Never bump versions, edit released changelog sections, create tags or publish releases. The release workflow does.
- Never approve the `open-vsx` or `vs-marketplace` environments. Only a maintainer does.
- Never mark a change as breaking (`!` or `BREAKING CHANGE:`) unless it is; it stops automatic releases.
- Keep `## [Unreleased]` at the top of both changelogs.
- Never commit secrets or real connection details. Passwords belong in SecretStorage.
- Run tests only against local PostgreSQL and Redis containers, never a shared or production database.
- Keep both extensions compatible with VS Code 1.96.
- Never lose user data: edits check the value they replace, unsaved work survives a closed window, and destructive actions ask first or can be undone.
- Write tests for data loss, wrong targets and releases, not for looks or wiring.
- Follow existing patterns. Write code comments, docs, commits and pull requests in English, and keep them short.
