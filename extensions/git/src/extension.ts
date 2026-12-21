import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { formatAutoFetchInterval, type GitOpenViewPayload, type GitRepoState } from '@lattice/protocol';
import { AutoFetcher } from './autoFetch';
import { GitPanel, readAutoFetchConfig, type GitPanelHooks } from './gitPanel';
import { GitService, setGitPath } from './gitService';

class GitExtension {
  private service: GitService | null = null;
  private readonly statusBar: vscode.StatusBarItem;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly autoFetch: AutoFetcher;
  private debounce: ReturnType<typeof setTimeout> | undefined;
  /** Working tree files changed since the last refresh, and whether .git itself changed. */
  private changedPaths = new Set<string>();
  private gitChanged = false;
  private watchingRoot: string | null = null;
  private lastState: GitRepoState | null = null;
  private autoFetchRoot: string | null | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 89);
    this.statusBar.command = 'lattice.git.open';
    context.subscriptions.push(this.statusBar);
    this.autoFetch = new AutoFetcher({
      service: () => this.service,
      config: () => readAutoFetchConfig(this.configScope()),
      isIdle: () => !GitPanel.current?.busy,
      onFinished: ({ ok }) => {
        if (ok) void this.refresh();
      },
      onStatus: (status) => {
        GitPanel.current?.postEvent('git/autoFetch', status);
        if (this.lastState) this.renderStatus(this.lastState);
      },
    });
  }

  private startTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  /** Settings belong to the repository root, so per-folder overrides apply in multi-root workspaces. */
  private configScope(): vscode.Uri | undefined {
    return this.service ? vscode.Uri.file(this.service.root) : undefined;
  }

  /** The editor's own setting for a Git that is not on the PATH. A workspace cannot set it. */
  private readGitPath(): void {
    const value = vscode.workspace.getConfiguration('git').inspect<string | string[]>('path')?.globalValue;
    setGitPath(typeof value === 'string' ? [value] : (value ?? []));
  }

  private config(): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration('lattice.git', this.configScope());
  }

  private statusBarMode(): 'launcher' | 'branch' | 'off' {
    return this.config().get<'launcher' | 'branch' | 'off'>('statusBar', 'launcher');
  }

  async start(): Promise<void> {
    this.readGitPath();
    // Paint the launcher immediately and discover the repository after the
    // window has settled, so opening the editor never waits on git.
    this.statusBar.text = '$(git-branch) Lattice Git';
    this.statusBar.tooltip = 'Open the Lattice Git tool window';
    if (this.statusBarMode() !== 'off') {
      this.statusBar.show();
    }
    this.startTimer = setTimeout(() => void this.reset(), 1200);
    this.autoFetch.start();
    this.context.subscriptions.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => void this.reset()),
      vscode.window.onDidChangeActiveColorTheme(() => void GitPanel.current?.refreshTheme()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('git.path')) this.readGitPath();
        if (event.affectsConfiguration('lattice.git')) {
          void this.refresh();
          GitPanel.current?.postConfig();
          this.autoFetch.refresh();
        }
      }),
    );
  }

  private async reset(): Promise<void> {
    const service = await findService();
    // The window may have closed while the repository was being looked up.
    if (this.disposed) return;
    this.service = service;
    this.setupWatchers();
    if (GitPanel.current) {
      if (this.service) GitPanel.current.setService(this.service);
      else GitPanel.current.dispose();
    }
    const root = this.service?.root ?? null;
    if (this.autoFetchRoot !== root) {
      this.autoFetchRoot = root;
      this.autoFetch.repositoryChanged();
    }
    await this.refreshStatus();
  }

  private async ensureService(): Promise<GitService | null> {
    if (!this.service) this.service = await findService();
    return this.service;
  }

  async openPanel(view?: GitOpenViewPayload): Promise<void> {
    const service = await this.ensureService();
    if (!service) {
      void vscode.window.showErrorMessage(
        'Lattice Git: no Git repository was found in the current workspace. Open a folder that contains a .git directory.',
      );
      return;
    }
    GitPanel.show(
      this.context,
      service,
      (state) => void this.refreshStatus(state),
      view,
      this.panelHooks,
    ).reveal();
  }

  private readonly panelHooks: GitPanelHooks = {
    autoFetchStatus: () => this.autoFetch.status(),
    onRemoteActivity: () => this.autoFetch.noteFetch(),
  };

  /** The editor brings the window back after a restart. */
  async restorePanel(panel: vscode.WebviewPanel): Promise<void> {
    const service = await this.ensureService();
    if (!service || GitPanel.current) {
      panel.dispose();
      return;
    }
    GitPanel.attach(
      panel,
      this.context,
      service,
      () => void this.refreshStatus(),
      undefined,
      this.panelHooks,
    );
  }

  async blameActiveFile(): Promise<void> {
    const target = await this.activeFileUnderRepo();
    if (!target) return;
    await this.openPanel({ kind: 'blame', path: target.path });
  }

  async historyActiveFile(): Promise<void> {
    const target = await this.activeFileUnderRepo();
    if (!target) return;
    await this.openPanel({ kind: 'history', path: target.path });
  }

  private async activeFileUnderRepo(): Promise<{ service: GitService; path: string } | null> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.scheme !== 'file') {
      void vscode.window.showErrorMessage('Lattice Git: open a file first.');
      return null;
    }
    const service = await this.ensureService();
    if (!service) {
      void vscode.window.showErrorMessage(
        'Lattice Git: no Git repository was found in the current workspace.',
      );
      return null;
    }
    const relative = path.relative(service.root, editor.document.uri.fsPath);
    if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      void vscode.window.showErrorMessage('Lattice Git: this file is outside the Git repository.');
      return null;
    }
    return { service, path: relative.split(path.sep).join('/') };
  }

  async refresh(): Promise<void> {
    const state = await this.refreshStatus();
    if (GitPanel.current) await GitPanel.current.sendState(state);
  }

  private async refreshStatus(known?: GitRepoState): Promise<GitRepoState | undefined> {
    try {
      const service = await this.ensureService();
      if (!service) {
        this.statusBar.hide();
        return undefined;
      }
      const repo = known ?? (await service.getState());
      this.lastState = repo;
      this.renderStatus(repo);
      return repo;
    } catch {
      // A locked index or a transient git failure must not blink the item off;
      // keep the last rendered status until a refresh succeeds.
      if (!this.watchingRoot) this.statusBar.hide();
      return undefined;
    }
  }

  private renderStatus(state: GitRepoState): void {
    const mode = this.statusBarMode();
    if (mode === 'off') {
      this.statusBar.hide();
      return;
    }
    const head = state.detached ? `HEAD ${state.head?.slice(0, 7) ?? ''}` : (state.branch ?? 'no branch');
    // The editor already shows the branch; by default this item is a compact
    // launcher so the status bar does not carry the same information twice.
    let text = mode === 'branch' ? `$(git-branch) ${head}` : '$(git-branch) Lattice Git';
    if (mode === 'branch') {
      if (state.ahead > 0) text += ` $(arrow-up)${state.ahead}`;
      if (state.behind > 0) text += ` $(arrow-down)${state.behind}`;
    }
    if (state.conflicted) text += ' $(warning)';
    else if (state.entries.length > 0) text += ' $(circle-filled)';
    this.statusBar.text = text;

    const tooltip = new vscode.MarkdownString();
    tooltip.appendMarkdown(`**${state.name}**  \n`);
    tooltip.appendMarkdown(`${state.root}\n\n`);
    tooltip.appendMarkdown(`Branch: \`${state.branch ?? 'detached'}\`  \n`);
    if (state.upstream) tooltip.appendMarkdown(`Upstream: \`${state.upstream}\`  \n`);
    tooltip.appendMarkdown(`Changes: ${state.entries.length}  \n`);
    if (state.stashCount > 0) tooltip.appendMarkdown(`Stashes: ${state.stashCount}  \n`);
    const auto = readAutoFetchConfig(this.configScope());
    if (auto.mode === 'off') {
      tooltip.appendMarkdown('Auto fetch: off  \n');
    } else {
      const status = this.autoFetch.status();
      const scope = auto.mode === 'all' ? 'all remotes' : 'default remote';
      const stateText = status.running
        ? 'fetching…'
        : status.lastError
          ? 'last attempt failed'
          : status.lastSuccessAt
            ? 'up to date'
            : 'waiting';
      tooltip.appendMarkdown(
        `Auto fetch: ${scope} every ${formatAutoFetchInterval(auto.interval)} (${stateText})  \n`,
      );
      if (!status.running && status.lastError) {
        tooltip.appendText(status.lastError);
        tooltip.appendMarkdown('  \n');
      }
    }
    if (state.operation) tooltip.appendMarkdown(`\n$(warning) ${state.operation} in progress\n`);
    tooltip.appendMarkdown('\nClick to open the Lattice Git tool window.');
    this.statusBar.tooltip = tooltip;
    this.statusBar.backgroundColor = state.conflicted
      ? new vscode.ThemeColor('statusBarItem.warningBackground')
      : undefined;
    this.statusBar.show();
  }

  private setupWatchers(): void {
    for (const disposable of this.disposables.splice(0)) disposable.dispose();
    const root = this.service?.root ?? null;
    this.watchingRoot = root;
    if (!root) return;

    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.file(root), '**/*'),
    );
    watcher.onDidChange(this.onFileChange, null, this.disposables);
    watcher.onDidCreate(this.onFileChange, null, this.disposables);
    watcher.onDidDelete(this.onFileChange, null, this.disposables);
    this.disposables.push(watcher);

    // HEAD, the index and packed refs sit directly in .git; loose refs are below refs. Watching
    // all of .git would open a watcher per object on Linux, where recursion is emulated.
    this.watchGit(path.join(root, '.git'), false);
    this.watchGit(path.join(root, '.git', 'refs'), true);
  }

  private watchGit(target: string, recursive: boolean): void {
    try {
      const watcher = fs.watch(target, { recursive }, this.onGitChange);
      // Deleting the repository raises an error that would otherwise be uncaught.
      watcher.on('error', () => watcher.close());
      this.disposables.push({ dispose: () => watcher.close() });
    } catch {
      // .git can be a file (worktrees/submodules); the workspace watcher still catches refs there.
    }
  }

  private onFileChange = (uri: vscode.Uri): void => {
    this.changedPaths.add(uri.fsPath);
    this.schedule();
  };

  private onGitChange = (): void => {
    this.gitChanged = true;
    this.schedule();
  };

  private schedule(): void {
    if (!this.config().get<boolean>('autoRefresh', true)) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      const paths = [...this.changedPaths];
      const gitChanged = this.gitChanged;
      this.changedPaths.clear();
      this.gitChanged = false;
      const service = this.service;
      if (this.watchingRoot !== service?.root) return;
      // Build output and other ignored files change neither the status nor a diff.
      void (async () => {
        if (!gitChanged && paths.length > 0 && (await service.allIgnored(paths))) return;
        await this.refresh();
      })();
    }, 450);
  }

  dispose(): void {
    this.disposed = true;
    if (this.startTimer) clearTimeout(this.startTimer);
    if (this.debounce) clearTimeout(this.debounce);
    this.autoFetch.dispose();
    for (const disposable of this.disposables.splice(0)) disposable.dispose();
    this.statusBar.dispose();
  }
}

async function findService(): Promise<GitService | null> {
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    const service = await GitService.discover(folder.uri.fsPath);
    if (service) return service;
  }
  return null;
}

export function activate(context: vscode.ExtensionContext): void {
  const git = new GitExtension(context);
  context.subscriptions.push(
    vscode.window.registerWebviewPanelSerializer(GitPanel.viewType, {
      deserializeWebviewPanel: (panel) => git.restorePanel(panel),
    }),
    vscode.commands.registerCommand('lattice.git.open', () => git.openPanel()),
    vscode.commands.registerCommand('lattice.git.refresh', () => git.refresh()),
    vscode.commands.registerCommand('lattice.git.blameFile', () => git.blameActiveFile()),
    vscode.commands.registerCommand('lattice.git.fileHistory', () => git.historyActiveFile()),
    { dispose: () => git.dispose() },
  );
  void git.start();
}

export function deactivate(): void {
  GitPanel.current?.dispose();
}
