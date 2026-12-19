# Contributing to Lattice

Thanks for helping improve Lattice. This guide covers the development flow, commit rules and release process that CI and branch protection enforce.

## Development setup

Requirements: Node.js 22.12 or newer (see `.nvmrc`) and npm. Integration tests start ephemeral PostgreSQL and Redis containers and are skipped automatically when those services are unavailable.

```bash
npm ci
npm run verify         # typecheck and unit tests
npm run format:check   # Prettier check
npm run package        # build both VSIX packages
npm run smoke:host     # verify the bundled hosts load
```

`npm ci` also points `core.hooksPath` at `.githooks`, so local commits are checked with `node tools/check-commit.mjs` before Git records them.

## Pull requests

1. Branch from `main` using a descriptive name such as `feat/git-commit-search`, `fix/db-null-cells` or `docs/install-guide`.
2. Keep changes focused. Add or extend tests where the change affects shared logic; do not weaken existing checks.
3. Format and verify locally: `npm run format && npm run format:check && npm run verify`. Run `npm run package && npm run smoke:host` when touching host bundles, webviews or build tooling.
4. Open a pull request against `main` and fill in the template. Use `gh pr create` or the GitHub UI.
5. Wait for the required checks (`pr-title`, `verify`, `integration`) to pass and resolve review threads. Merge with **Squash and merge**; other merge methods are disabled.

Do not edit released changelog sections, bump versions, create tags or publish releases in a pull request. The release workflow does that on merge.

## Commit and pull request titles

PR titles must follow [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/):

```text
type(scope)!: imperative summary
```

- `type` is lowercase and one of `feat`, `fix`, `perf`, `refactor`, `docs`, `test`, `style`, `build`, `ci`, `chore`, `revert`.
- `scope` is optional lowercase kebab-case; recommended scopes are `git`, `db`, `protocol`, `ui`, `repo`, `release`, `deps`, `docs`.
- `!` marks a breaking change. It is required in the PR title because squash merge uses the PR title as the commit subject and drops the body.
- Keep the header at 100 characters or fewer and omit the trailing period.

The merged PR title is the commit on `main` that release automation reads:

| PR title type                                               | Version bump      | Extension changelog          |
| ----------------------------------------------------------- | ----------------- | ---------------------------- |
| `feat`                                                      | minor             | Added                        |
| `fix`                                                       | patch             | Fixed                        |
| `perf`, `revert`                                            | patch             | Changed                      |
| `refactor`, `docs`, `test`, `style`, `build`, `ci`, `chore` | no release        | none                         |
| any type with `!`                                           | manual major only | Changed with `**Breaking:**` |

Example titles: `feat(git): add background auto fetch`, `fix(db): escape quotes in table editor`, `feat(protocol)!: drop legacy rpc message`.

Validate a title before opening a PR:

```bash
npm run check:commit -- "feat(git): add background auto fetch"
```

## Branch protection

`main` is protected by a GitHub ruleset. It requires:

- a pull request merged with squash merge;
- the required checks `pr-title`, `verify` and `integration` on an up-to-date branch;
- no direct pushes. The release workflow's `lattice-release` deploy key (stored in the `RELEASE_DEPLOY_KEY` Actions secret) is the only bypass actor for this rule.

A second ruleset blocks force pushes, branch deletion and non-linear history for everyone, including the deploy key. A tag ruleset prevents updating or deleting `v*` release tags. Published releases are immutable and cannot be retagged; never move or reuse a release tag.

## Release process

No manual bump or tag is needed for normal releases. When a PR is merged into `main`, [`.github/workflows/release.yml`](.github/workflows/release.yml) reads commits since the last `v*` tag, computes the minor or patch bump, updates the shared manifests, `package-lock.json` and both extension changelogs, runs formatting, tests, packaging and smoke checks, commits `chore(release): <version>`, tags `v<version>` through the deploy key, and publishes an immutable GitHub release with assets (`lattice-<version>.zip`, both VSIX files and `SHA256SUMS`) and changelog-based notes. The deploy key push starts a fresh CI run on the release commit and a second Release run that skips because the new tag already covers every commit.

Preview what the next merge would release:

```bash
npm run release:prepare -- --dry-run
npm run release:notes -- <version>   # after a release section exists in both changelogs
```

### Manual major releases

Breaking changes are gated. If a merged PR title contains `!` (or a commit carries a `BREAKING CHANGE:` footer), the automated release fails with instructions instead of releasing a major version. A maintainer starts the major release explicitly:

```bash
gh workflow run release.yml -f bump=major
```

The same flow runs on `main`, includes all commits since the last release (breaking entries marked `**Breaking:**` in `Changed`), bumps `major.0.0` and publishes the release. It requires at least one commit since the last tag.

### Open VSX

[Open VSX](https://open-vsx.org) is the registry Cursor installs extensions from, and users who installed from it receive new versions automatically. Publishing there therefore needs a maintainer's approval:

1. After the GitHub release is published, the release workflow starts [`.github/workflows/publish-open-vsx.yml`](.github/workflows/publish-open-vsx.yml), which waits on the `open-vsx` environment.
2. Install the VSIX files from the GitHub release and check them in the editor.
3. Open the waiting run under **Actions → Publish to Open VSX** and choose **Review deployments → Approve and deploy**, or reject it to keep the version off the registry.

The workflow uploads the same VSIX files as the GitHub release. It reads `OVSX_PAT`, an Open VSX access token that can publish to the `lattice` namespace, from the environment's secrets; only runs on `main` can use that environment. If it fails, fix the cause and start it again for that version; versions already published are skipped:

```bash
gh workflow run publish-open-vsx.yml -f version=<version>
```

### Release rules

- Never create release tags or GitHub releases manually, and never edit a released changelog section or tag.
- Dependency PRs from Dependabot use `build(deps): ...` titles and do not trigger releases. A maintainer may retitle a security fix to `fix(deps): ...` before merging if a patch release is needed.
- Keep changelogs in [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/) format with `## [Unreleased]` at the top; the release script inserts the new dated section for you.

## Reporting security issues

Do not open a public issue for vulnerabilities. Follow [SECURITY.md](SECURITY.md) to report them privately.
