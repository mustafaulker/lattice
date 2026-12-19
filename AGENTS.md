# AGENTS.md

Guidance for coding agents and maintainers working in Lattice.

## Project overview

Lattice is an npm workspace with two VS Code and Cursor extensions:

- `extensions/git` — Lattice Git: commit graph, staging, diffs, branches, history rewriting, blame, worktrees and background auto fetch.
- `extensions/db` — Lattice Database: PostgreSQL and Redis clients with connection import, SQL consoles, table editing, catalog and ER views.
- `packages/protocol` — shared RPC contracts, diff and patch builders, SQL helpers, graph layout and webview messaging.
- `packages/ui` — shared React components, CodeMirror editor wrapper and appearance system.
- `tools` — build, packaging, host smoke test and release automation.
- `docs` — installation guide and agent install runbook.

Both extensions are self-contained bundles (no runtime Node.js or `node_modules`) and share one version. Root `package.json` is the source of truth for build and release commands.

## Setup and checks

Use Node.js 22.12+ (`.nvmrc`) and npm.

```bash
npm ci                        # install workspace dependencies and enable the commit hook
npm run verify                # typecheck and unit tests
npm run format:check          # Prettier check
npm run format                # format files
npm run package               # build and package both VSIX files
npm run smoke:host            # smoke-test the bundled extension hosts
npm run test:integration      # PostgreSQL/Redis integration tests (auto-skipped without services)
npm run release:prepare -- --dry-run  # preview the next automated release
npm run release:notes -- <version>    # preview generated release notes
npm run check:commit -- "<message>"   # validate a commit or PR title
```

Run `npm run format:check` and `npm run verify` before opening a pull request. Run `npm run package` and `npm run smoke:host` when changing host bundles, webviews or build tooling.

## Git and pull request rules

- Never push directly to `main`. Work on a topic branch (`feat/...`, `fix/...`, `docs/...`, `chore/...`) and open a pull request against `main`.
- `main` is protected by two GitHub rulesets: one requires pull requests (squash merge only) and the up-to-date checks `pr-title`, `verify` and `integration`; the other blocks force pushes, deletion and non-linear history for every actor.
- Pull request titles MUST follow [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/): `type(scope)!: imperative summary`.
  - Keep the header at 100 characters or fewer, lowercase type and scope, no trailing period.
  - The repository uses squash merges with the pull request title as the commit subject and a blank body. Edit the PR title before merging to change the release impact.
  - Mark a breaking change with `!` before the colon (for example `feat(db)!: drop legacy import`). A `BREAKING CHANGE:` footer also works for direct commits via the local hook, but does not survive the blank squash body.
- Allowed types and release impact:

| Type                                                        | Release impact | Changelog section |
| ----------------------------------------------------------- | -------------- | ----------------- |
| `feat`                                                      | minor          | Added             |
| `fix`                                                       | patch          | Fixed             |
| `perf`, `revert`                                            | patch          | Changed           |
| `refactor`, `docs`, `test`, `style`, `build`, `ci`, `chore` | no release     | none              |

- Breaking changes are never released automatically. The release workflow fails with instructions when it finds `!` or a `BREAKING CHANGE:` footer in auto mode; a maintainer runs the manual major release workflow described below.
- Use scopes that match the change: `git`, `db`, `protocol`, `ui`, `repo`, `release`, `deps`, `docs`. Scope `git` updates only the Lattice Git changelog; `db` only Lattice Database; any other or missing scope updates both changelogs.
- Commits inside a pull request should also follow Conventional Commits because the local `commit-msg` hook validates them (`npm ci` sets `core.hooksPath` to `.githooks`). CI validates the PR title, which becomes the released commit.
- Do not manually bump versions, edit released changelog sections, create release tags or publish GitHub releases. The release workflow owns manifests, changelogs, tags and releases.
- Do not rewrite shared history or force-push. Reference existing patterns and tests before adding new ones; comments, docs, commits and PRs stay in English.

## Release automation

Every push to `main` (normally a merged PR) runs `.github/workflows/release.yml`:

1. Reads the latest reachable `v*` tag and conventional commits since that tag.
2. Computes the bump: `feat` → minor; `fix`, `perf`, `revert` → patch; non-release types skip the release. Breaking changes require a manual major release.
3. Runs `tools/prepare-release.mjs`, which bumps every manifest and documentation version, updates both extension changelogs in Keep a Changelog format and updates `package-lock.json`.
4. Runs formatting, typecheck, unit and integration tests, packages the VSIX archive, verifies the manifests and generates `SHA256SUMS` and release notes from the changelogs.
5. Commits `chore(release): <version>` with the `github-actions[bot]` identity, creates the annotated `v<version>` tag, pushes both through the `lattice-release` deploy key stored in the `RELEASE_DEPLOY_KEY` secret, then creates a draft GitHub release, uploads the assets and publishes it as an immutable latest release.
6. The deploy key is the only bypass actor for the pull-request and status-check ruleset; the ref-protection ruleset (deletion, force pushes, linear history) has no bypass, so the tag ruleset still prevents moving or deleting `v*` tags. A deploy key push triggers a follow-up CI run and a no-op Release run that skips because no commits remain since the new tag.
7. Starts `.github/workflows/publish-open-vsx.yml`, which waits for a maintainer to approve the `open-vsx` environment. Once approved, it downloads the published VSIX files, verifies them against `SHA256SUMS` and publishes them to [Open VSX](https://open-vsx.org) with the `OVSX_PAT` environment secret. Users who installed from the registry then receive the update automatically. Agents never approve this step. Rejecting it or a failure leaves the GitHub release intact; start it again with `gh workflow run publish-open-vsx.yml -f version=<version>`.

Manual major release (maintainers only):

```bash
gh workflow run release.yml -f bump=major
```

or **Actions → Release → Run workflow → bump: major**. The workflow includes every commit since the last release, records breaking entries under `Changed` with a `**Breaking:**` prefix, bumps the major version and publishes the release through the same verified path. It refuses to run when there are no commits since the last tag.

Extension release notes are generated from `extensions/git/CHANGELOG.md` and `extensions/db/CHANGELOG.md`; keep those files in Keep a Changelog structure with `## [Unreleased]` at the top and never edit a version section after it is released. Published GitHub releases and their tags are immutable.

## Configuration, data and security

- Do not commit secrets or real connection credentials. Database passwords are stored in the editor's SecretStorage (`context.secrets`), not in settings or repository files.
- Local PostgreSQL and Redis containers are safe to use for integration tests. Never point tests, migrations or scripts at a production or shared database; check the target host first.
- Report vulnerabilities privately through GitHub Security Advisories as described in [SECURITY.md](SECURITY.md), not in public issues.
- Keep user-facing extension behavior compatible with VS Code and Cursor 1.96 or newer; both extensions must package and pass the host smoke test.
