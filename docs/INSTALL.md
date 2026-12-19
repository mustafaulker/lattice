# Installing Lattice

Requires VS Code 1.96 or newer, or a compatible editor. Windows, macOS and Linux are supported, including WSL and remote hosts.

- **Lattice Git** needs Git 2.23 or newer on the `PATH`.
- **Lattice Database** needs VS Code 1.101 or newer for SQLite. It stores passwords in the system keychain. On Linux this needs a keyring such as GNOME Keyring or KWallet.

Search for **Lattice Git** or **Lattice Database** in the Extensions view. Updates are automatic.

## Install from a file

Download the VSIX files from [GitHub Releases](https://github.com/mustafaulker/lattice/releases/latest), then choose **... → Install from VSIX...** in the Extensions view or run:

```bash
code --install-extension lattice-git-0.22.3.vsix
code --install-extension lattice-db-0.22.3.vsix
```

Turn on **Auto Update** on the extension's page to receive updates.

## Import connections

Run **Lattice Database: Import Connections**. Files of other clients are only read.

- **Clients:** pgAdmin 4, JetBrains IDEs, Another Redis Desktop Manager, RESP.app and RedisInsight.
- **Files:** their exports, text files with addresses, and SQLite databases.
- **Pasted text:** addresses such as `postgres://user:password@host:5432/database`, or JSON.

pgAdmin 4 and JetBrains passwords come from `~/.pgpass`.

JSON is an array of `{ kind, name, host, port, database, user, password, ssl, redisDatabase, file, group, readOnly }`.
