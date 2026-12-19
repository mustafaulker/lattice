# Installing Lattice

Lattice provides two extensions for VS Code and Cursor: **Lattice Git** and **Lattice Database**.

Requirements:

- VS Code or Cursor 1.96 or newer
- `git` on the `PATH` for Lattice Git
- Network access to your databases for Lattice Database

No Node.js runtime is required; both extensions are self-contained bundles.

## Install from the Extensions view (Cursor)

Open the Extensions view, search for **Lattice Git** or **Lattice Database** and choose **Install**. Cursor gets extensions from [Open VSX](https://open-vsx.org/namespace/lattice) and updates them automatically. A new version can take a while to appear there; the VSIX files below are available as soon as a version is released.

## Install from VSIX

Download `lattice-<version>.zip` or the individual VSIX files from [GitHub Releases](https://github.com/mustafaulker/lattice/releases/latest), verify them against `SHA256SUMS`, then install both VSIX files:

```bash
cursor --install-extension lattice-git-0.21.0.vsix
cursor --install-extension lattice-db-0.21.0.vsix
```

Use `code --install-extension` for VS Code, or choose **Install from VSIX...** from the Extensions view. Reload the window with **Developer: Reload Window**.

From a source checkout, `npm run install:cursor` packages and installs both extensions into Cursor in one step.

The Command Palette then offers:

- **Lattice Git: Open Git Tool Window**
- **Lattice Database: Open Database Tool Window**
- **Lattice Database: Import Connections from Another Client**
- **Lattice Database: Remove All Saved Connections**

## Importing connections

The import command copies profiles from another client without modifying that client's files. Choose whether profiles are stored in every window or only in the open folder, then select the profiles to copy (lists longer than 25 start with local hosts selected). Profiles already present are skipped.

- **pgAdmin 4** — `pgadmin4.db` or an exported `servers.json`; reads passwords from `~/.pgpass`.
- **JetBrains IDEs** (PyCharm, DataGrip) — `.idea/dataSources.xml` plus the login name from the sibling `dataSources.local.xml`. Data sources declaring `auth-provider=pgpass` read their password from `~/.pgpass`; otherwise you are asked on first connect.
- **Another Redis Desktop Manager** — its LevelDB store, including passwords.
- **RESP.app / Redis Desktop Manager, RedisInsight, `redis://` strings and JSON files** — supported formats are documented in the extension README.

## Install with an AI agent

[`AGENT-INSTALL.md`](AGENT-INSTALL.md) contains the same procedure for coding agents: it locates the editor CLI, installs both VSIX files, verifies the installed versions and handles common failures. The release archive includes it alongside this guide.

## Update and uninstall

```bash
cursor --install-extension lattice-git-0.21.0.vsix --force
cursor --uninstall-extension lattice.lattice-git
cursor --uninstall-extension lattice.lattice-db
```

Extensions installed from the Extensions view update automatically. Installing a VSIX turns that off: install the new VSIX and reload the window, or in Cursor turn on **Auto Update** on the extension's page.

## Settings

Settings live under `lattice.git.*` and `lattice.db.*`. Appearance options (`ui.density`, `ui.typeScale`, `ui.radius`, `ui.motion`, `ui.fontFamily`, `ui.accent`, `ui.zebra`, `ui.monoValues`) are available on both extensions; Git adds `ui.relativeDates`. Git also has `lattice.git.statusBar` and the auto fetch settings (`autoFetch`, `autoFetchInterval`, `autoFetchTags`, `autoFetchPrune`, also available from the Fetch menu); the database adds `lattice.db.maxRows`, `confirmWrites`, `connectTimeoutMs` and `historyLimit`.

Passwords are stored in the system keychain through VS Code SecretStorage (Keychain on macOS, Credential Manager on Windows, libsecret on Linux). VSIX packages ship without credentials and the extensions send no telemetry.
