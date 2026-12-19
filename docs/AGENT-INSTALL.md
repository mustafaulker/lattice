# Installing Lattice with an AI agent

1. Find the editor CLI. If there are several, ask which editor to use.

   ```bash
   command -v code cursor codium windsurf
   ```

2. Unpack `lattice-<version>.zip` from [GitHub Releases](https://github.com/mustafaulker/lattice/releases/latest) and install both files. Rerunning is safe.

   ```bash
   unzip -q -o lattice-<version>.zip -d /tmp/lattice-install
   "$CLI" --install-extension /tmp/lattice-install/lattice-<version>/lattice-git-<version>.vsix --force
   "$CLI" --install-extension /tmp/lattice-install/lattice-<version>/lattice-db-<version>.vsix --force
   ```

3. Check that `lattice.lattice-git` and `lattice.lattice-db` are listed with that version.

   ```bash
   "$CLI" --list-extensions --show-versions | grep -i lattice
   ```

4. Ask the human to run **Developer: Reload Window**, then **Lattice Git: Open Git Tool Window** or **Lattice Database: Open Database Tool Window**.

## Rules

- Change settings or uninstall extensions only on request.
- Never copy, print or upload files that hold passwords, such as `pgadmin4.db`, `dataSources.xml` or `~/.rdm`.
- Never run the CLI with `sudo`.

## Troubleshooting

- **Not compatible:** the editor is older than 1.96; update it.
- **Installed but not listed:** the CLI belongs to another editor or a remote or WSL host.
- **Commands missing:** reload the window.
