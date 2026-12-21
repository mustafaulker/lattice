# Lattice Database

Browse, query and edit your databases without leaving the editor. Works with PostgreSQL, SQLite and Redis.

![Table editor](https://raw.githubusercontent.com/mustafaulker/lattice/main/docs/images/db-table.png)

## Features

- **Tables:** browse, filter and edit rows, with a review before saving.
- **Queries:** completion, transactions, plans, history, charts, and CSV, JSON and SQL export.
- **PostgreSQL:** schema diagram, value search and server activity.
- **Redis:** key browser, editing by type, search across databases and a console.
- **Connections:** groups, project profiles, encryption and read-only mode. Passwords stay in the system keychain.
- **Import:** pgAdmin 4, JetBrains IDEs, Redis clients, files and addresses such as `postgres://user@host/database`.

## Usage

Run **Lattice Database: Open Database Tool Window** (`Ctrl+Alt+D`, `⌘⌥D` on macOS).

- Tables without a primary key are read-only.
- SQLite needs VS Code 1.101 or newer.
- SSH tunnels are not supported.
- On Linux, saved passwords need a keyring such as GNOME Keyring or KWallet.

[Changelog](https://github.com/mustafaulker/lattice/blob/main/extensions/db/CHANGELOG.md)
