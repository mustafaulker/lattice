# Contributing to Lattice

## Setup

Requires Node.js 22.15 or newer.

```bash
npm ci                    # also enables the commit hook
npm run verify            # typecheck, lint and unit tests
npm run format            # format files
npm run package           # build both VSIX files into dist/
npm run smoke:host        # load the bundled extensions
npm run install:local     # build and install into VS Code
npm run test:integration  # needs Docker
```

To try a branch without installing it, open it in a separate window where it replaces the installed extension:

```bash
npm run build && code --extensionDevelopmentPath="$PWD/extensions/db"  # or extensions/git
```

In Cursor, use `cursor` instead of `code`, and `npm run install:local -- cursor`.

## Pull requests

1. Branch from `main`, for example `feat/git-commit-search`.
2. Add tests where a bug could lose data, hit the wrong target or break a release.
3. Run `npm run format:check` and `npm run verify`. For hosts, webviews or build tooling, also run `npm run package` and `npm run smoke:host`.
4. Open a pull request. `pr-title`, `verify` (Linux), `windows` and `macos` must pass on an up-to-date branch. Only squash merge is enabled.

The title becomes the commit on `main`, decides the release and, for `feat`, `fix`, `perf` and `revert`, appears in the changelog. Use those types only for changes users notice, and write the title for them. Entries under `## [Unreleased]` replace it. It follows [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/): `type(scope): imperative summary`, at most 100 characters, no trailing period.

| Type                                                        | Release | Changelog |
| ----------------------------------------------------------- | ------- | --------- |
| `feat`                                                      | minor   | Added     |
| `fix`                                                       | patch   | Fixed     |
| `perf`, `revert`                                            | patch   | Changed   |
| `refactor`, `docs`, `test`, `style`, `build`, `ci`, `chore` | none    | none      |
| any type with `!`                                           | major   | Changed   |

Scopes: `git`, `db`, `protocol`, `ui`, `repo`, `release`, `deps`, `docs`. `git` and `db` update only their own changelog. Check a title with `npm run check:commit -- "<title>"`.

## Releases

Merging to `main` runs [`release.yml`](.github/workflows/release.yml), which bumps the version, updates the changelogs, tags and publishes the GitHub release. Never do these by hand; releases and tags are immutable.

[`publish.yml`](.github/workflows/publish.yml) then waits for approval, because users receive the update automatically. Test the release's VSIX files, then approve Open VSX and the VS Code Marketplace under **Actions → Publish extensions → Review deployments**.

```bash
npm run release:prepare -- --dry-run               # preview the next release
gh workflow run release.yml -f bump=major          # release a breaking change
gh workflow run publish.yml -f version=<version>   # retry publishing
```

Breaking changes are never released automatically. To release a Dependabot security fix, retitle its PR to `fix(deps): ...`.
