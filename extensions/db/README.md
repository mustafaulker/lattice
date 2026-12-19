# Lattice Database

PostgreSQL and Redis in one tool window.

## Features

- **PostgreSQL:** catalog browser, SQL console with completion, inline table editing, ER diagram, value search and server activity.
- **Redis:** key browser with filters, type-aware editing, TTLs, search across databases and a command console.
- **Connections:** groups, per-project profiles, SSL and read-only mode. Passwords stay in the system keychain.
- **Import:** pgAdmin 4, JetBrains IDEs, Another Redis Desktop Manager, RESP.app, RedisInsight, `redis://` URLs and [JSON](https://github.com/mustafaulker/lattice/blob/main/docs/INSTALL.md#import-connections).
- **Queries:** history, saved queries, CSV and JSON export.

## Usage

Run **Lattice Database: Open Database Tool Window** (`Ctrl+Alt+D`, `⌘⌥D` on macOS).

- Tables without a primary key are read-only.
- Saving a Redis value replaces the key.
- SSH tunnels are not supported.

[Changelog](https://github.com/mustafaulker/lattice/blob/main/extensions/db/CHANGELOG.md)
