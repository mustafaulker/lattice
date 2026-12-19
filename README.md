# Lattice

[![CI](https://github.com/mustafaulker/lattice/actions/workflows/ci.yml/badge.svg)](https://github.com/mustafaulker/lattice/actions/workflows/ci.yml)

Two focused tool windows for VS Code and Cursor that follow the editor's theme, fonts and density:

- **Lattice Git** — commit graph, staging and line-level diffs, branches, history rewriting, blame, worktrees and background auto fetch.
- **Lattice Database** — PostgreSQL and Redis clients with connection import, SQL consoles, table editing, catalog and ER views, and key inspection.

Both extensions are self-contained bundles: no runtime Node.js or `node_modules` is required.

## Install

**Cursor:** open the Extensions view, search for **Lattice Git** or **Lattice Database** and choose **Install**. Cursor gets extensions from [Open VSX](https://open-vsx.org/namespace/lattice) and keeps them up to date.

**VS Code, or a manual install:** download the latest release from [GitHub Releases](https://github.com/mustafaulker/lattice/releases/latest). Each release attaches the archive `lattice-<version>.zip` (both VSIX files, `INSTALL.md` and `AGENT-INSTALL.md`), the individual VSIX files and `SHA256SUMS`.

```bash
cursor --install-extension lattice-git-0.21.0.vsix
cursor --install-extension lattice-db-0.21.0.vsix
```

Verify downloads with `sha256sum -c SHA256SUMS` (`shasum -a 256 -c SHA256SUMS` on macOS). Use `code --install-extension` for VS Code, or open the Extensions view and choose **... → Install from VSIX...**. Reload the window after installing. Requirements, updates and troubleshooting are covered in [docs/INSTALL.md](docs/INSTALL.md).

For agent-assisted installation, point the agent at [docs/AGENT-INSTALL.md](docs/AGENT-INSTALL.md); the runbook is also included in the release archive.

## Repository layout

```text
extensions/git      Lattice Git extension (host service, panel, webview)
extensions/db       Lattice Database extension (PostgreSQL and Redis services, panels, webviews)
packages/protocol   Shared RPC protocol, diff parser and patch builders, SQL splitter, graph layout
packages/ui         Shared React components, CodeMirror editor, theme tokens and appearance config
tools               Build, packaging, smoke-test and release scripts
docs                Installation guide and agent install runbook
types               Ambient TypeScript declarations for stylesheet imports
```

## Development

```bash
npm install            # Node.js 22.12+ (see .nvmrc)
npm run verify         # typecheck and unit tests
npm run build          # host bundles and webview builds
npm run package        # build and package both VSIX files into dist/
npm run install:cursor # package and install both extensions into Cursor
npm run format         # format files with Prettier
npm run format:check   # verify formatting
npm run release:zip    # build, package and create dist/lattice-<version>.zip
npm run release:prepare -- --dry-run # preview the next automated release
```

All workspace manifests and both extensions share one version, so VSIX and archive names follow automatically. Do not bump versions or edit changelogs in pull requests; the release workflow updates them on merge.

## Releasing

Merging a pull request into `main` runs [`.github/workflows/release.yml`](.github/workflows/release.yml). The workflow reads Conventional Commits since the last `v*` tag, computes the bump, updates the manifests, `package-lock.json` and both extension changelogs, runs formatting, tests, packaging and the host smoke test, commits `chore(release): <version>`, pushes the annotated tag and publishes an immutable GitHub release with `SHA256SUMS` and changelog-based notes.

| Merged PR title                                                                                | Version bump      |
| ---------------------------------------------------------------------------------------------- | ----------------- |
| `feat(...)`                                                                                    | minor             |
| `fix(...)`, `perf(...)`, `revert(...)`                                                         | patch             |
| `refactor(...)`, `docs(...)`, `test(...)`, `style(...)`, `build(...)`, `ci(...)`, `chore(...)` | no release        |
| any type with `!`                                                                              | manual major only |

Breaking changes are never released automatically: the workflow stops with instructions when it finds `!` or a `BREAKING CHANGE:` footer, and a maintainer cuts the major release explicitly with `gh workflow run release.yml -f bump=major` or **Actions → Release → Run workflow**. Never create release tags or GitHub releases manually; published releases and tags are immutable.

Preview the next release and generated notes locally:

```bash
npm run release:prepare -- --dry-run
npm run release:notes -- <version>
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for branch protection, commit rules and the full contribution flow, and [AGENTS.md](AGENTS.md) for coding-agent guidance.

## Testing

`npm run verify` runs typecheck and unit tests. Integration tests start ephemeral PostgreSQL and Redis containers and are skipped unless enabled:

```bash
npm run test:integration
```

`npm run smoke:host` loads the bundled extensions with a minimal `vscode` API.

## Settings

Both windows share appearance settings under `lattice.<extension>.ui.*`: `density`, `typeScale`, `radius`, `motion`, `fontFamily`, `accent`, `zebra` and `monoValues`; Git adds `ui.relativeDates`.

- **Git:** `lattice.git.statusBar`, `pullMode`, `runHooks`, `confirmDestructive`, `logLimit`, `autoRefresh`, and the background fetch settings `autoFetch`, `autoFetchInterval`, `autoFetchTags` and `autoFetchPrune` (also available from the Fetch menu).
- **Database:** `lattice.db.maxRows`, `confirmWrites`, `connectTimeoutMs` and `historyLimit`.

## Security

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

MIT — see [LICENSE](LICENSE).
