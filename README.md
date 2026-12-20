# Lattice

[![Release](https://github.com/mustafaulker/lattice/actions/workflows/release.yml/badge.svg)](https://github.com/mustafaulker/lattice/actions/workflows/release.yml)

Git and database tool windows for VS Code.

| [Lattice Git](extensions/git/README.md)                   | [Lattice Database](extensions/db/README.md)                         |
| --------------------------------------------------------- | ------------------------------------------------------------------- |
| ![Commit graph](docs/images/git-log.png)                  | ![Table editor](docs/images/db-table.png)                           |
| Commit graph, staging, diffs, branches, undo and insights | PostgreSQL, SQLite and Redis browsing, consoles, editing and charts |

## Install

Search for **Lattice Git** or **Lattice Database** in the Extensions view. The VSIX files are on [GitHub Releases](https://github.com/mustafaulker/lattice/releases/latest).

## Development

```bash
npm ci
npm run verify   # typecheck, lint and unit tests
npm run package  # build both VSIX files into dist/
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

[MIT](LICENSE)
