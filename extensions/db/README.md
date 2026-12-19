# Lattice Database

PostgreSQL, SQLite and Redis in one tool window.

![Editing a table](https://raw.githubusercontent.com/mustafaulker/lattice/main/docs/images/db-table.png)

## Features

- **Tables:** browse, filter and edit rows. Old and new values are shown before anything is saved, and a row that changed in the meantime is never overwritten.
- **Queries:** consoles with completion, transactions, query plans, history, saved queries, charts, and CSV, JSON and SQL export.
- **PostgreSQL:** schema diagram, search in all tables, and live server activity.
- **SQLite:** open a database file; nothing to install.
- **Redis:** key browser, editing by type, search across databases and a command console.
- **Connections:** groups, project profiles, encryption and read-only mode. Passwords stay in the system keychain.
- **Import:** pgAdmin 4, JetBrains IDEs, Another Redis Desktop Manager, RESP.app, RedisInsight, files and [addresses](https://github.com/mustafaulker/lattice/blob/main/docs/INSTALL.md#import-connections).

![Chart of a query result](https://raw.githubusercontent.com/mustafaulker/lattice/main/docs/images/db-chart.png)

## Usage

Run **Lattice Database: Open Database Tool Window** (`Ctrl+Alt+D`, `⌘⌥D` on macOS).

- Tables without a primary key are read-only.
- SQLite needs VS Code 1.101 or newer.
- SSH tunnels are not supported.

[Changelog](https://github.com/mustafaulker/lattice/blob/main/extensions/db/CHANGELOG.md)
