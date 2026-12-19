# Installing Lattice with an AI agent

1. Find the editor CLI. If there are several, ask which editor to use.

   ```bash
   command -v code cursor codium windsurf
   ```

2. Install both extensions. Rerunning is safe.

   ```bash
   "$CLI" --install-extension lattice.lattice-git
   "$CLI" --install-extension lattice.lattice-db
   ```

   If the editor cannot find them, download both VSIX files from [GitHub Releases](https://github.com/mustafaulker/lattice/releases/latest), check them with `sha256sum -c --ignore-missing SHA256SUMS`, and pass their paths with `--force`.

3. Check that `lattice.lattice-git` and `lattice.lattice-db` are listed.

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
