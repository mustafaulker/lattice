# Installing Lattice

Requires VS Code 1.96 or newer, or a compatible editor. Lattice Git also needs `git` on the `PATH`.

Search for **Lattice Git** or **Lattice Database** in the Extensions view. Updates are automatic.

## Install from a file

Download the VSIX files from [GitHub Releases](https://github.com/mustafaulker/lattice/releases/latest), then choose **... → Install from VSIX...** in the Extensions view or run:

```bash
code --install-extension lattice-git-0.22.2.vsix
code --install-extension lattice-db-0.22.2.vsix
```

Turn on **Auto Update** on the extension's page to receive updates.

## Import connections

Run **Lattice Database: Import Connections from Another Client**. Existing profiles are skipped and the other client's files are not changed.

- **pgAdmin 4:** `pgadmin4.db` or an exported `servers.json`; passwords from `~/.pgpass`.
- **JetBrains IDEs:** `.idea/dataSources.xml`; passwords from `~/.pgpass` if the data source uses it.
- **Another Redis Desktop Manager:** its LevelDB store, including passwords.
- **RESP.app / Redis Desktop Manager:** `~/.rdm/connections.json` or its LevelDB store.
- **RedisInsight:** its app data.
- **URLs:** `redis://` and `rediss://`.
- **JSON:** an array of `{ kind, name, host, port, database, user, ssl, redisDatabase, password }`.
