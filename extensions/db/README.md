# Lattice Database

A focused database tool window for VS Code and Cursor for PostgreSQL and Redis: browse catalogs, run SQL, edit rows in place, inspect keys and manage TTLs, using the editor's own theme and fonts.

## Features

- **Connection management** — profiles kept per project or across all projects, passwords in the system keychain through VS Code SecretStorage (Keychain on macOS, Credential Manager on Windows, libsecret on Linux), SSL and read-only options, nested coloured groups with custom icons, kind filter, search and collapsible sidebar.
- **Connection import** — pgAdmin 4, JetBrains IDEs, Another Redis Desktop Manager, RESP.app / Redis Desktop Manager, RedisInsight, `redis://` strings and JSON profiles, with a pick list and duplicate skipping before anything is saved.
- **PostgreSQL** — catalog explorer (schemas, tables, views, functions and PK/FK metadata), ER diagram, SQL consoles with completion, formatting, explain, cancel, multiple result sets, server-side cursor paging, manual transactions and a split Run button; result grid with NULL distinction, CSV/JSON export and query history; table editor with inline edits, inserts, deletes, generated DML preview, submit/revert and DDL; cross-table value search and server activity with cancel and terminate.
- **Redis** — SCAN-based key browser with a prefix tree, MATCH pattern, type and expiry filters and "keys containing" filter; type-aware value viewer and editing, TTL management, rename/delete, a key opened in a second tab, **All DBs** search across logical databases and a command console.
- **Saved queries** — named statements per machine with SQL preview, connection and timestamp.

## Install

In Cursor, open the Extensions view, search for **Lattice Database** and choose **Install**. Then run **Lattice Database: Open Database Tool Window** (`⌘⌥D` on macOS, `Ctrl+Alt+D` elsewhere).

In VS Code, download `lattice-db-0.21.0.vsix` from [GitHub Releases](https://github.com/mustafaulker/lattice/releases/latest) and choose **... → Install from VSIX...** in the Extensions view. The same file works in Cursor.

## Import

**Lattice Database: Import Connections from Another Client** reads:

- **pgAdmin 4** — `~/.pgadmin/pgadmin4.db` or an exported `servers.json`, with passwords from `~/.pgpass`.
- **JetBrains IDEs** — each project's `.idea/dataSources.xml`, with the login name from `dataSources.local.xml` and passwords from `~/.pgpass` when the data source uses `auth-provider=pgpass`; otherwise imported profiles ask for a password on first connect.
- **Another Redis Desktop Manager** — its localStorage LevelDB store (stores passwords in clear text).
- **RESP.app / Redis Desktop Manager** — `~/.rdm/connections.json` or its LevelDB store.
- **RedisInsight** — its app-data store, scanned for host/port records.
- **`redis://` / `rediss://` strings** — pasted or read from a file, with TLS, user, password and database parsed.
- **JSON profiles** — an array of `{ kind, name, host, port, database, user, ssl, redisDatabase, password }` entries.

Nothing is written to the other clients' files. Profiles that already exist (same kind, host, port, database and user) are skipped, and the pick list lets you leave connections out. **Lattice Database: Remove All Saved Connections** clears every profile after one confirmation.

## Notes

- Queries and connections run locally inside the editor's extension host; no external service is involved.
- Row edits require a primary key. Tables without one open read-only.
- Redis value writes replace the key (DEL + write) and ask for confirmation.
- SSH tunnels are not supported.

## Update

Installed from the Extensions view, the extension updates automatically. Installing a VSIX turns that off: install each new VSIX over the existing version, or in Cursor turn on **Auto Update** on the extension's page. Profiles and settings are preserved.

## Settings

Settings live under **Lattice Database**. Appearance uses `lattice.db.ui.density`, `typeScale`, `radius`, `motion`, `fontFamily`, `accent`, `zebra` and `monoValues`. Database settings are `lattice.db.maxRows` (default 500, 10–10000), `lattice.db.confirmWrites` (default `true`), `lattice.db.connectTimeoutMs` (default 10000) and `lattice.db.historyLimit` (default 200, minimum 20). Defaults follow the editor theme and fonts.

Release notes live in [CHANGELOG.md](https://github.com/mustafaulker/lattice/blob/main/extensions/db/CHANGELOG.md). Licenses of the bundled libraries ship with the extension in `THIRD_PARTY_NOTICES.txt`.
