# Lattice

[![Release](https://github.com/mustafaulker/lattice/actions/workflows/release.yml/badge.svg)](https://github.com/mustafaulker/lattice/actions/workflows/release.yml)

Git and database tool windows for VS Code.

- **[Lattice Git](extensions/git/README.md):** commit graph, staging, diffs, branches, blame and history.
- **[Lattice Database](extensions/db/README.md):** PostgreSQL and Redis browsing, consoles and editing.

## Install

Search for **Lattice Git** or **Lattice Database** in the Extensions view. To install from a file, see [docs/INSTALL.md](docs/INSTALL.md).

## Development

```bash
npm ci
npm run verify   # typecheck, lint and unit tests
npm run package  # build both VSIX files into dist/
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

[MIT](LICENSE)
