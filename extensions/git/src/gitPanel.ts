import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type {
  GitActionResult,
  GitAutoFetchConfig,
  GitAutoFetchMode,
  GitAutoFetchStatus,
  GitAutoFetchTags,
  GitCommitDraft,
  GitCommitParams,
  GitConfig,
  GitDiscardParams,
  GitDropParams,
  GitFileDiffParams,
  GitFixupParams,
  GitHostingConfig,
  GitHostingParams,
  GitHostingProject,
  GitHostingResult,
  GitHunkSelection,
  GitInitPayload,
  GitInteractiveRebaseParams,
  GitLineSelection,
  GitLogParams,
  GitMergeParams,
  GitOpenFileParams,
  GitOpenViewPayload,
  GitPatchParams,
  GitPathParam,
  GitPullParams,
  GitPushParams,
  GitRebasePlanParams,
  GitRebaseParams,
  GitRepoState,
  GitResetParams,
  GitReviewFetchResult,
  GitReviewParams,
  GitSaveDraftParams,
  GitSaveFileParams,
  GitSquashParams,
  GitStashParams,
  GitTagParams,
  ToHost,
  ToWebview,
  UiConfig,
} from '@lattice/protocol';
import {
  AUTO_FETCH_MAX_INTERVAL,
  AUTO_FETCH_MIN_INTERVAL,
  DEFAULT_AUTO_FETCH_CONFIG,
  GIT_METHODS,
  normalizeAutoFetchConfig,
  normalizeHostingConfig,
  normalizeUiConfig,
  PANEL_VISIBLE_EVENT,
} from '@lattice/protocol';
import { assertSha, GitError, GitService } from './gitService';
import { Hosting, hostingProjects } from './hosting';
import { UndoLog } from './undo';
import { readEditorTheme } from './theme';
import { getWebviewHtml } from './webviewAssets';

type ViewPayload = GitOpenViewPayload | undefined;

export interface GitPanelHooks {
  autoFetchStatus?: () => GitAutoFetchStatus;
  onRemoteActivity?: () => void;
}

export class GitPanel {
  static readonly viewType = 'lattice.git';
  static current: GitPanel | undefined;

  private readonly revisionProvider: vscode.Disposable;
  private disposed = false;
  private pending = 0;
  private readonly undo = new UndoLog((reason) => this.confirmLoss(reason));
  private lastPatch: { text: string; bytes: Buffer } | undefined;
  private readonly hosting: Hosting;
  /** The state last sent to the window; the hosting lists read their remotes from it. */
  private known: GitRepoState | undefined;

  static show(
    context: vscode.ExtensionContext,
    service: GitService,
    onRefresh: (state?: GitRepoState) => void,
    initialView?: ViewPayload,
    hooks: GitPanelHooks = {},
  ): GitPanel {
    if (GitPanel.current) {
      GitPanel.current.panel.reveal(vscode.ViewColumn.Active);
      if (initialView) GitPanel.current.postEvent('git/openView', initialView);
      GitPanel.current.panel.webview.postMessage({
        kind: 'event',
        event: 'git/focus',
      } satisfies ToWebview);
      return GitPanel.current;
    }
    const panel = vscode.window.createWebviewPanel(
      GitPanel.viewType,
      'Lattice Git',
      vscode.ViewColumn.Active,
      { retainContextWhenHidden: true, enableFindWidget: false },
    );
    return GitPanel.attach(panel, context, service, onRefresh, initialView, hooks);
  }

  /** Takes over a panel, either a new one or one the editor brought back after a restart. */
  static attach(
    panel: vscode.WebviewPanel,
    context: vscode.ExtensionContext,
    service: GitService,
    onRefresh: (state?: GitRepoState) => void,
    initialView?: ViewPayload,
    hooks: GitPanelHooks = {},
  ): GitPanel {
    GitPanel.current = new GitPanel(panel, context, service, onRefresh, initialView, hooks);
    return GitPanel.current;
  }

  /** True while a webview request is being handled, so auto fetch can wait. */
  get busy(): boolean {
    return this.pending > 0;
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly context: vscode.ExtensionContext,
    private service: GitService,
    private readonly onRefresh: (state?: GitRepoState) => void,
    private initialView?: ViewPayload,
    private readonly hooks: GitPanelHooks = {},
  ) {
    this.hosting = new Hosting(context.secrets);
    this.panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview')],
    };
    this.panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'icon.png');
    this.panel.webview.html = getWebviewHtml(this.panel.webview, context.extensionUri, 'Lattice Git');
    // A commit's file opens as a read-only document, so the editor can colour
    // and search it; the scheme carries the revision and the path.
    this.revisionProvider = vscode.workspace.registerTextDocumentContentProvider(REVISION_SCHEME, {
      provideTextDocumentContent: async (uri) => {
        const params = new URLSearchParams(uri.query);
        const sha = params.get('sha') ?? '';
        const path = params.get('path') ?? '';
        return (await this.service.fileAtRevision(sha, path)) ?? '';
      },
    });
    this.panel.onDidDispose(() => {
      this.disposed = true;
      this.revisionProvider.dispose();
      if (GitPanel.current === this) GitPanel.current = undefined;
    });
    this.panel.onDidChangeViewState(({ webviewPanel }) =>
      this.postEvent(PANEL_VISIBLE_EVENT, webviewPanel.visible),
    );
    this.panel.webview.onDidReceiveMessage((message: ToHost) => void this.onMessage(message));
  }

  reveal(): void {
    this.panel.reveal(vscode.ViewColumn.Active);
  }

  /** Point the open tool window at the repository that is now in the workspace. */
  setService(service: GitService): void {
    if (this.service.root === service.root) return;
    this.service = service;
    this.known = undefined;
    void this.sendInit();
  }

  dispose(): void {
    this.panel.dispose();
  }

  /** Re-send the theme after the user picks another one. */
  async refreshTheme(): Promise<void> {
    const theme = await readEditorTheme();
    if (theme) this.postEvent('git/theme', theme);
  }

  postEvent(event: string, payload?: unknown): void {
    if (this.disposed) return;
    void this.panel.webview.postMessage({ kind: 'event', event, payload } satisfies ToWebview);
  }

  async sendState(state?: GitRepoState): Promise<GitRepoState | undefined> {
    if (this.disposed) return undefined;
    try {
      const value = state ?? (await this.service.getState());
      this.known = value;
      this.postEvent('git/state', value);
      return value;
    } catch (error) {
      this.postError(error);
      return undefined;
    }
  }

  postConfig(): void {
    this.postEvent('git/config', readConfig(this.scope()));
  }

  /** Settings are read and written for the repository root, so workspace-folder values apply. */
  private scope(): vscode.Uri {
    return vscode.Uri.file(this.service.root);
  }

  private async onMessage(message: ToHost): Promise<void> {
    if (message.kind === 'ready') {
      await this.sendInit();
      return;
    }
    if (message.kind !== 'request') return;
    this.pending += 1;
    try {
      const result = await this.dispatch(message.method, message.params);
      if (isRemoteSync(message.method) && isOkResult(result)) {
        this.hooks.onRemoteActivity?.();
      }
      this.post({ kind: 'response', id: message.id, result });
      if (isMutation(message.method, message.params)) {
        // The status bar takes the same state instead of reading it again.
        this.onRefresh(await this.sendState());
      }
    } catch (error) {
      this.post({
        kind: 'response',
        id: message.id,
        error: {
          message: error instanceof Error ? error.message : String(error),
          detail: error instanceof GitError ? error.stderr : undefined,
        },
      });
    } finally {
      this.pending = Math.max(0, this.pending - 1);
    }
  }

  private async initPayload(): Promise<GitInitPayload> {
    const { root } = this.service;
    const state = await safe(() => this.service.getState());
    this.known = state ?? undefined;
    return {
      state,
      draft: this.context.workspaceState.get<GitCommitDraft>(draftKey(root)),
      config: readConfig(this.scope()),
      version: this.context.extension.packageJSON.version,
      theme: await readEditorTheme(),
      autoFetch: this.hooks.autoFetchStatus?.(),
    };
  }

  private async sendInit(): Promise<void> {
    const payload = await this.initPayload();
    this.postEvent('git/init', { ...payload, view: this.initialView } satisfies GitInitPayload);
    this.initialView = undefined;
    // Report why the state is missing instead of only showing an empty window.
    if (!payload.state) await this.sendState();
  }

  /** The window may have closed while the commit ran, so its text must not come back as a draft. */
  private async commit(params: GitCommitParams): Promise<GitActionResult> {
    const key = draftKey(this.service.root);
    const result = await this.service.commit(params);
    const draft = this.context.workspaceState.get<GitCommitDraft>(key);
    if (result.committed && draft?.message.trim() === params.message.trim()) {
      await this.context.workspaceState.update(key, undefined);
    }
    return result;
  }

  private post(message: ToWebview): void {
    if (!this.disposed) void this.panel.webview.postMessage(message);
  }

  private postError(error: unknown): void {
    this.postEvent('git/toast', {
      kind: 'error',
      message: error instanceof Error ? error.message : String(error),
    });
  }

  private async dispatch(method: string, params: unknown): Promise<unknown> {
    const p = (params ?? {}) as Record<string, unknown>;
    switch (method) {
      case GIT_METHODS.init: {
        return this.initPayload();
      }
      case GIT_METHODS.state:
        this.known = await this.service.getState();
        return this.known;
      case GIT_METHODS.log:
        return this.service.getLog(p as unknown as GitLogParams);
      case GIT_METHODS.reflog:
        return this.service.getReflog(Number(p.limit ?? 200));
      case GIT_METHODS.commitFiles:
        return this.service.getCommitFiles(p as unknown as Parameters<GitService['getCommitFiles']>[0]);
      case GIT_METHODS.commitDiff:
        return this.service.getCommitDiff(String(p.sha), p.parent ? String(p.parent) : undefined);
      case GIT_METHODS.fileDiff:
        return this.service.getFileDiff(p as unknown as GitFileDiffParams);
      case GIT_METHODS.stage:
        return this.service.stage((p.paths ?? []) as GitPathParam[]);
      case GIT_METHODS.unstage:
        return this.service.unstage((p.paths ?? []) as GitPathParam[]);
      case GIT_METHODS.discard: {
        const target = p as unknown as GitDiscardParams;
        return this.undo.files(this.service, pathsOf([target]), () => this.service.discard(target));
      }
      case GIT_METHODS.stageHunks:
        return this.service.stageHunks(p as unknown as GitHunkSelection);
      case GIT_METHODS.unstageHunks:
        return this.service.unstageHunks(p as unknown as GitHunkSelection);
      case GIT_METHODS.stageLines:
        return this.service.stageLines(p as unknown as GitLineSelection);
      case GIT_METHODS.unstageLines:
        return this.service.unstageLines(p as unknown as GitLineSelection);
      case GIT_METHODS.discardHunks: {
        const target = p as unknown as GitHunkSelection;
        return this.undo.files(this.service, pathsOf([target]), () => this.service.discardHunks(target));
      }
      case GIT_METHODS.commit:
        return this.commit(p as unknown as GitCommitParams);
      case GIT_METHODS.saveDraft: {
        const { root, draft } = p as unknown as GitSaveDraftParams;
        await this.context.workspaceState.update(draftKey(root), draft ?? undefined);
        return { ok: true };
      }
      case GIT_METHODS.fetch:
        return this.service.fetch(p.remote ? { remote: String(p.remote) } : {});
      case GIT_METHODS.pull:
        return this.service.pull(p as unknown as GitPullParams);
      case GIT_METHODS.push: {
        const push = p as unknown as GitPushParams;
        if (push.forceWithLease) {
          const confirmed = await this.confirm(
            'Force push this branch?',
            'This rewrites the remote branch and can discard other people commits.',
            'git push --force-with-lease',
            'Force Push',
          );
          if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
        }
        return this.service.push(push);
      }
      case GIT_METHODS.checkout:
        return this.service.checkout(p as unknown as { ref: string; newBranch?: string });
      case GIT_METHODS.createBranch:
        return this.service.createBranch(
          p as unknown as { name: string; startPoint?: string; checkout?: boolean },
        );
      case GIT_METHODS.deleteBranch: {
        const target = p as unknown as {
          name: string;
          force?: boolean;
          remote?: string;
          remoteBranch?: string;
        };
        const confirmed = await this.confirm(
          `Delete branch “${target.name}”?`,
          target.remote ? 'The remote branch will be deleted.' : 'The local branch will be deleted.',
          target.remote
            ? `git push ${target.remote} --delete ${target.remoteBranch ?? target.name}`
            : `git branch ${target.force ? '-D' : '-d'} ${target.name}`,
          'Delete',
        );
        if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
        // A branch on a remote is out of reach for an undo.
        if (target.remote) return this.service.deleteBranch(target);
        return this.undo.refs(this.service, [`refs/heads/${target.name}`], () =>
          this.service.deleteBranch(target),
        );
      }
      case GIT_METHODS.renameBranch:
        return this.service.renameBranch(p as unknown as { from: string; to: string });
      case GIT_METHODS.merge:
        return this.service.merge(p as unknown as GitMergeParams);
      case GIT_METHODS.rebase:
        return this.service.rebase(p as unknown as GitRebaseParams);
      case GIT_METHODS.abortOperation: {
        const { operation } = await this.service.getState();
        const confirmed = await this.confirm(
          `Abort the ${operation ?? 'operation'}?`,
          operation === 'merge'
            ? 'You can undo this right afterwards.'
            : 'Conflicts you have resolved are lost.',
          undefined,
          'Abort',
        );
        if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
        const action = () => this.service.abortOperation();
        return operation === 'merge' ? this.undo.hard(this.service, 'HEAD', action) : action();
      }
      case GIT_METHODS.cherryPick:
        return this.service.cherryPick(String(p.sha));
      case GIT_METHODS.cherryPickMany:
        return this.service.cherryPickMany((p.shas ?? []) as string[]);
      case GIT_METHODS.revertCommit:
        return this.service.revertCommit(String(p.sha));
      case GIT_METHODS.revertMany:
        return this.service.revertMany((p.shas ?? []) as string[]);
      case GIT_METHODS.cherryPickFile:
        return this.service.cherryPickFile(p as unknown as Parameters<GitService['cherryPickFile']>[0]);
      case GIT_METHODS.revertFile: {
        const target = p as unknown as Parameters<GitService['revertFile']>[0];
        const confirmed = await this.confirm(
          `Revert changes to ${target.path}?`,
          'The changes made by this commit will be reversed in the working tree.',
          `git apply --reverse (${target.path})`,
          'Revert',
        );
        if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
        return this.service.revertFile(target);
      }
      case GIT_METHODS.rewordCommit: {
        const sha = String(p.sha);
        // The last commit gets its message without a rebase.
        const head = (await this.service.run(['rev-parse', 'HEAD'])).stdout.trim();
        return this.undo.history(this.service, sha === head ? {} : rewritten(sha), () =>
          this.service.rewordCommit(sha, String(p.message)),
        );
      }
      case GIT_METHODS.fixupCommit: {
        const fixup = p as unknown as GitFixupParams;
        const confirmed = await this.confirm(
          `Fixup ${short(fixup.sha)} into ${short(fixup.target)}?`,
          'The selected commit is squashed into the target commit; newer local commits are replayed.',
          `git rebase -i ${fixup.target}^`,
          'Fixup',
        );
        if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
        return this.undo.history(this.service, rewritten(fixup.target), () =>
          this.service.fixupCommit(fixup),
        );
      }
      case GIT_METHODS.squashCommits: {
        const squash = p as unknown as GitSquashParams;
        const confirmed = await this.confirm(
          `Squash ${squash.shas.length} commits?`,
          'The selected commits are combined into one local commit.',
          'git rebase -i (squash)',
          'Squash',
        );
        if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
        return this.undo.history(this.service, rewritten(...squash.shas), () =>
          this.service.squashCommits(squash),
        );
      }
      case GIT_METHODS.dropCommits: {
        const drop = p as unknown as GitDropParams;
        const confirmed = await this.confirm(
          `Drop ${drop.shas.length} ${drop.shas.length === 1 ? 'commit' : 'commits'}?`,
          'The selected commits are removed from the local branch. Saved changes in them are lost.',
          'git rebase -i (drop)',
          'Drop',
        );
        if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
        return this.undo.history(this.service, rewritten(...drop.shas), () => this.service.dropCommits(drop));
      }
      case GIT_METHODS.rebasePlan:
        return this.service.rebasePlan(p as unknown as GitRebasePlanParams);
      case GIT_METHODS.interactiveRebase: {
        const rebase = p as unknown as GitInteractiveRebaseParams;
        const confirmed = await this.confirm(
          'Rewrite local history?',
          'The selected commits are replayed with your chosen actions.',
          'git rebase -i',
          'Start Rebase',
        );
        if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
        return this.undo.history(
          this.service,
          { ranges: [rebase.root ? ['HEAD'] : [`${assertSha(String(rebase.base))}..HEAD`]] },
          () => this.service.interactiveRebase(rebase),
        );
      }
      case GIT_METHODS.continueOperation:
        return this.service.continueOperation();
      case GIT_METHODS.skipOperation:
        return this.service.skipOperation();
      case GIT_METHODS.reset: {
        const reset = p as unknown as GitResetParams;
        const confirmed = await this.confirm(
          `Reset ${reset.mode} to ${short(reset.sha)}?`,
          reset.mode === 'hard'
            ? 'Staged and unstaged changes are discarded too. You can undo this right afterwards.'
            : 'The current branch will be moved to the selected commit.',
          `git reset --${reset.mode} ${reset.sha}`,
          'Reset',
        );
        if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
        const action = () => this.service.reset(reset);
        if (reset.mode === 'hard') return this.undo.hard(this.service, assertSha(reset.sha), action);
        if (reset.mode === 'keep')
          return this.undo.history(this.service, { target: assertSha(reset.sha) }, action);
        return this.undo.index(this.service, assertSha(reset.sha), reset.mode, action);
      }
      case GIT_METHODS.createTag:
        return this.service.createTag(p as unknown as GitTagParams);
      case GIT_METHODS.deleteTag: {
        const confirmed = await this.confirm(
          `Delete tag “${String(p.name)}”?`,
          'The tag will be removed from this repository.',
          `git tag -d ${String(p.name)}`,
          'Delete',
        );
        if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
        return this.undo.refs(this.service, [`refs/tags/${String(p.name)}`], () =>
          this.service.deleteTag(String(p.name)),
        );
      }
      case GIT_METHODS.stash: {
        const stash = p as unknown as GitStashParams;
        if (stash.action === 'drop') {
          const confirmed = await this.confirm(
            'Drop this stash?',
            'You can undo this right afterwards.',
            undefined,
            'Drop',
          );
          if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
          return this.undo.stashDrop(
            this.service,
            String(stash.sha),
            async () => (await this.service.stash(stash)) as GitActionResult,
          );
        }
        return this.service.stash(stash);
      }
      case GIT_METHODS.blame:
        return this.service.blame(String(p.path));
      case GIT_METHODS.fileHistory:
        return this.service.fileHistory(String(p.path), Number(p.limit ?? 100));
      case GIT_METHODS.remotes:
        return (await this.service.getState()).remotes;
      case GIT_METHODS.copy:
        await vscode.env.clipboard.writeText(String(p.text ?? ''));
        return { ok: true };
      case GIT_METHODS.branchesContaining:
        return this.service.branchesContaining(String(p.sha));
      case GIT_METHODS.commitSignature:
        return this.service.commitSignature(String(p.sha));
      case GIT_METHODS.resolveRevision:
        return this.service.resolveRevision(String(p.ref ?? ''));
      case GIT_METHODS.openFile: {
        const params = p as unknown as GitOpenFileParams;
        const root = path.resolve(this.service.root);
        const resolved = path.resolve(root, params.path);
        if (resolved !== root && !resolved.startsWith(root + path.sep)) {
          return { ok: false, message: 'Invalid file path.' };
        }
        if (params.revision && params.sha) {
          await openRevision(params.sha, params.path);
          return { ok: true };
        }
        const target = vscode.Uri.file(resolved);
        if (fs.existsSync(target.fsPath)) {
          // Go through the editor's own open command so the file opens exactly as
          // it does from the Explorer or Quick Open: editor associations, binary
          // viewers, breadcrumbs and a regular (non-preview) tab included.
          await vscode.commands.executeCommand('vscode.open', target, { preview: false });
          return { ok: true };
        }
        if (params.sha) {
          void vscode.window.showInformationMessage(
            `Lattice Git: ${params.path} is not in the working tree; opened the version at ${short(params.sha)}.`,
          );
          await openRevision(params.sha, params.path);
          return { ok: true };
        }
        void vscode.window.showWarningMessage(`Lattice Git: ${params.path} is not in the working tree.`);
        return { ok: true };
      }
      case GIT_METHODS.createPatch: {
        const bytes = await this.service.createPatchData(p as unknown as GitPatchParams);
        this.lastPatch = { text: bytes.toString('utf8'), bytes };
        return this.lastPatch.text;
      }
      case GIT_METHODS.applyPatch: {
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: false,
          openLabel: 'Apply Patch',
          filters: { Patch: ['patch', 'diff'] },
        });
        if (!picked || !picked[0]) return { ok: false, cancelled: true, message: 'Cancelled.' };
        try {
          const content = await fs.promises.readFile(picked[0].fsPath);
          return await this.service.applyPatch(content);
        } catch (error) {
          return {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
          } satisfies GitActionResult;
        }
      }
      case GIT_METHODS.saveFile: {
        const params = p as unknown as GitSaveFileParams;
        const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
        const defaultUri = folder ? vscode.Uri.joinPath(folder, params.suggestedName) : undefined;
        const target = await vscode.window.showSaveDialog({ defaultUri, saveLabel: 'Save' });
        if (!target) return { ok: false, cancelled: true };
        // The webview only holds text; write the original bytes of the patch it shows.
        const patch = this.lastPatch?.text === params.content ? this.lastPatch.bytes : undefined;
        await fs.promises.writeFile(target.fsPath, patch ?? params.content);
        return { ok: true, path: target.fsPath };
      }
      case GIT_METHODS.pickFolder: {
        const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
        const picked = await vscode.window.showOpenDialog({
          canSelectFiles: false,
          canSelectFolders: true,
          canSelectMany: false,
          defaultUri: folder,
          openLabel: String(p.title ?? 'Select Folder'),
        });
        return picked?.[0]?.fsPath ?? null;
      }
      case GIT_METHODS.compare:
        return this.service.compare(p as unknown as Parameters<GitService['compare']>[0]);
      case GIT_METHODS.worktreeList:
        return this.service.worktrees();
      case GIT_METHODS.worktreeAdd:
        return this.service.addWorktree(p as unknown as Parameters<GitService['addWorktree']>[0]);
      case GIT_METHODS.worktreeRemove: {
        const target = p as unknown as Parameters<GitService['removeWorktree']>[0];
        const confirmed = await this.confirm(
          'Remove this worktree?',
          target.path,
          `git worktree remove ${target.path}`,
          'Remove',
        );
        if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
        return this.service.removeWorktree(target);
      }
      case GIT_METHODS.consoleLog:
        return this.service.getConsoleLog();
      case GIT_METHODS.consoleRun:
        return this.service.runConsole(String(p.command ?? ''));
      case GIT_METHODS.consoleClear:
        await this.service.clearConsole();
        return { ok: true };
      case GIT_METHODS.resolveConflict:
        return this.undo.files(this.service, [String(p.path)], () =>
          this.service.resolveConflict(p as unknown as Parameters<GitService['resolveConflict']>[0]),
        );
      case GIT_METHODS.undo:
        return this.undo.run(String(p.token));
      case GIT_METHODS.insights:
        return this.service.insights();
      case GIT_METHODS.discardMany: {
        const target = p as unknown as Parameters<GitService['discardMany']>[0];
        const confirmed = await this.confirm(
          `Discard changes in ${target.entries.length} ${target.entries.length === 1 ? 'file' : 'files'}?`,
          'You can undo this right afterwards.',
          'git restore (selected files)',
          'Discard',
        );
        if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
        return this.undo.files(this.service, pathsOf(target.entries), () => this.service.discardMany(target));
      }
      case GIT_METHODS.discardLines: {
        const confirmed = await this.confirm(
          'Discard the selected lines?',
          'You can undo this right afterwards.',
          'git apply --reverse (selected lines)',
          'Discard',
        );
        if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
        const lines = p as unknown as GitLineSelection;
        return this.undo.files(this.service, pathsOf([lines]), () => this.service.discardLines(lines));
      }
      case GIT_METHODS.deleteBranches: {
        const target = p as unknown as Parameters<GitService['deleteBranches']>[0];
        const confirmed = await this.confirm(
          `Delete ${target.names.length} ${target.names.length === 1 ? 'branch' : 'branches'}?`,
          target.names.join(', '),
          `git branch ${target.force ? '-D' : '-d'} ${target.names.join(' ')}`,
          'Delete',
        );
        if (!confirmed) return { ok: false, message: 'Cancelled.' } satisfies GitActionResult;
        const refs = target.names.map((name) => `refs/heads/${name}`);
        return this.undo.refs(this.service, refs, () => this.service.deleteBranches(target));
      }
      case GIT_METHODS.addRemote:
        return this.service.addRemote(p as unknown as Parameters<GitService['addRemote']>[0]);
      case GIT_METHODS.input:
        return (
          (await vscode.window.showInputBox({
            prompt: String(p.prompt ?? ''),
            value: p.value === undefined ? undefined : String(p.value),
            placeHolder: p.placeHolder === undefined ? undefined : String(p.placeHolder),
            ignoreFocusOut: true,
          })) ?? null
        );
      case GIT_METHODS.confirm:
        return this.confirm(
          String(p.title ?? 'Confirm'),
          p.detail ? String(p.detail) : undefined,
          p.command ? String(p.command) : undefined,
          String(p.confirmLabel ?? 'Confirm'),
        );
      case GIT_METHODS.resolveTheme:
        return readEditorTheme(p.background === undefined ? undefined : String(p.background));
      case GIT_METHODS.updateConfig:
        await updateSetting(String(p.key ?? ''), p.value, this.scope());
        this.postConfig();
        return { ok: true };
      case GIT_METHODS.openUrl: {
        const url = String(p.url ?? '');
        if (!/^https?:\/\//i.test(url)) throw new Error('Only web links can be opened.');
        return vscode.env.openExternal(vscode.Uri.parse(url, true));
      }
      case GIT_METHODS.hosting:
        return this.hostingList(p as unknown as GitHostingParams);
      case GIT_METHODS.hostingProject:
        return (await this.hostingTarget()).project;
      case GIT_METHODS.hostingSignIn: {
        const project = await this.hostingProject(String(p.remote ?? ''));
        return project ? this.hosting.signIn(project) : false;
      }
      case GIT_METHODS.hostingSignOut: {
        const project = await this.hostingProject(String(p.remote ?? ''));
        if (project) await this.hosting.signOut(project);
        return { ok: true };
      }
      case GIT_METHODS.reviewCheckout:
        return this.reviewCheckout(p as unknown as GitReviewParams);
      case GIT_METHODS.reviewFetch:
        return this.reviewFetch(p as unknown as GitReviewParams);
      case GIT_METHODS.pipelineJobs: {
        const project = await this.hostingProject(String(p.remote ?? ''));
        if (!project) throw new Error(`${String(p.remote)} is not a GitHub or GitLab remote.`);
        return this.hosting.jobs(project, Number(p.id));
      }
      case GIT_METHODS.openSettings:
        await vscode.commands.executeCommand(
          'workbench.action.openSettings',
          String(p.query ?? 'lattice.git'),
        );
        return { ok: true };
      default:
        throw new Error(`Unknown method: ${method}`);
    }
  }

  /**
   * The remotes on GitHub or GitLab, and the one to read: the asked one, else the current
   * branch's, `origin` or the first. Reads no server, so the toolbar can ask on every change.
   */
  private async hostingTarget(
    remote?: string,
  ): Promise<{ projects: GitHostingProject[]; project: GitHostingProject | null }> {
    const state = await this.knownState();
    const projects = await hostingProjects(state.remotes, readHostingServers(this.scope()));
    const project =
      projects.find((item) => item.remote === remote) ??
      projects.find((item) => state.upstream?.startsWith(`${item.remote}/`)) ??
      projects.find((item) => item.remote === 'origin') ??
      projects[0] ??
      null;
    return { projects, project };
  }

  /** Merge requests or pipelines of one remote. */
  private async hostingList(params: GitHostingParams): Promise<GitHostingResult> {
    const { projects, project } = await this.hostingTarget(params.remote);
    const { limit } = readConfig(this.scope()).hosting;
    const result = await this.hosting.list(projects, project, params.list, {
      limit,
      state: params.state,
      branch: params.branch ? assertBranch(params.branch) : undefined,
    });
    // GitLab names few pipelines; the commit's subject says what each one built.
    const untitled = result.pipelines?.filter((pipeline) => !pipeline.title) ?? [];
    if (untitled.length > 0) {
      const subjects = await this.service.subjects(untitled.map((pipeline) => pipeline.sha));
      for (const pipeline of untitled) pipeline.title = subjects.get(pipeline.sha) ?? '';
    }
    return result;
  }

  /** The window's state when it has one: remotes and upstream move with a state event. */
  private async knownState(): Promise<GitRepoState> {
    return this.known ?? (await this.service.getState());
  }

  private async hostingProject(remote: string): Promise<GitHostingProject | undefined> {
    const state = await this.knownState();
    const projects = await hostingProjects(state.remotes, readHostingServers(this.scope()));
    return projects.find((project) => project.remote === remote);
  }

  /**
   * A merge request from the same repository checks out its branch, tracking the remote one.
   * One from a fork has no such branch, so its head goes to a new `mr-<n>` or `pr-<n>` branch.
   */
  private async reviewCheckout(params: GitReviewParams): Promise<GitActionResult> {
    const project = await this.hostingProject(params.remote);
    if (!project) return { ok: false, message: `${params.remote} is not a GitHub or GitLab remote.` };
    if (!params.fork) {
      const source = assertBranch(params.sourceBranch);
      const fetched = await this.service.fetchRefs(params.remote, [trackingRefspec(params.remote, source)]);
      if (!fetched.ok) return fetched;
      return this.service.checkout({ ref: `${params.remote}/${source}` });
    }
    const fetched = await this.service.fetchRefs(params.remote, [reviewRef(project, params.number)]);
    if (!fetched.ok) return fetched;
    const prefix = project.kind === 'github' ? 'pr' : 'mr';
    return this.service.checkout({ ref: 'FETCH_HEAD', newBranch: `${prefix}-${Math.trunc(params.number)}` });
  }

  /**
   * Brings both sides of a merge request here, to compare them. An open one from this
   * repository follows its branches as they move; any other is compared by the commits the
   * server recorded for it, because a fork's branch is not here and a merged one is often gone.
   */
  private async reviewFetch(params: GitReviewParams): Promise<GitReviewFetchResult> {
    const project = await this.hostingProject(params.remote);
    if (!project) return { ok: false, message: `${params.remote} is not a GitHub or GitLab remote.` };
    const target = assertBranch(params.targetBranch);
    if (params.state === 'open' && !params.fork) {
      const source = assertBranch(params.sourceBranch);
      const fetched = await this.service.fetchRefs(params.remote, [
        trackingRefspec(params.remote, target),
        trackingRefspec(params.remote, source),
      ]);
      if (!fetched.ok) return fetched;
      return { ok: true, base: `${params.remote}/${target}`, head: `${params.remote}/${source}` };
    }
    const commits = await this.hosting.reviewCommits(project, params.number);
    const base = assertSha(commits.base);
    const head = assertSha(commits.head);
    const targetFetched = await this.service.fetchRefs(params.remote, [
      trackingRefspec(params.remote, target),
    ]);
    if (!targetFetched.ok) return targetFetched;
    // The server keeps a merge request's head under its own ref; the commit by name is the fallback.
    let fetched = await this.service.fetchRefs(params.remote, [reviewRef(project, params.number)]);
    if (!fetched.ok) fetched = await this.service.fetchRefs(params.remote, [head]);
    if (!fetched.ok) return fetched;
    for (const sha of [base, head]) {
      if (!(await this.service.resolveRevision(sha))) {
        return {
          ok: false,
          message: `Commit ${sha.slice(0, 7)} of the merge request is not on ${params.remote}.`,
        };
      }
    }
    return { ok: true, base, head };
  }

  private async confirmLoss(reason: string): Promise<boolean> {
    const choice = await vscode.window.showWarningMessage(
      'This cannot be undone. Continue?',
      { modal: true, detail: reason },
      'Continue',
    );
    return choice === 'Continue';
  }

  private async confirm(
    title: string,
    detail: string | undefined,
    command: string | undefined,
    confirmLabel: string,
  ): Promise<boolean> {
    if (!readConfig(this.scope()).confirmDestructive) return true;
    const text = command ? `${detail ? `${detail}\n\n` : ''}${command}` : detail;
    const choice = await vscode.window.showWarningMessage(title, { modal: true, detail: text }, confirmLabel);
    return choice === confirmLabel;
  }
}

const REVISION_SCHEME = 'lattice-git';

/** Read-only document for one file as it looked at a commit. */
export function revisionUri(sha: string, path: string): vscode.Uri {
  return vscode.Uri.from({
    scheme: REVISION_SCHEME,
    path: `/${path}`,
    query: new URLSearchParams({ sha, path }).toString(),
  });
}

/** Workspace storage key of a repository's unfinished commit. */
function draftKey(root: string): string {
  return `lattice.git.draft:${root}`;
}

const NON_MUTATION_METHODS = new Set<string>([
  GIT_METHODS.saveDraft,
  GIT_METHODS.init,
  GIT_METHODS.state,
  GIT_METHODS.log,
  GIT_METHODS.reflog,
  GIT_METHODS.commitFiles,
  GIT_METHODS.commitDiff,
  GIT_METHODS.fileDiff,
  GIT_METHODS.blame,
  GIT_METHODS.fileHistory,
  GIT_METHODS.remotes,
  GIT_METHODS.openFile,
  GIT_METHODS.branchesContaining,
  GIT_METHODS.commitSignature,
  GIT_METHODS.resolveRevision,
  GIT_METHODS.rebasePlan,
  GIT_METHODS.createPatch,
  GIT_METHODS.saveFile,
  GIT_METHODS.pickFolder,
  GIT_METHODS.compare,
  GIT_METHODS.worktreeList,
  GIT_METHODS.consoleLog,
  GIT_METHODS.consoleClear,
  GIT_METHODS.resolveTheme,
  GIT_METHODS.insights,
  GIT_METHODS.copy,
  GIT_METHODS.input,
  GIT_METHODS.confirm,
  GIT_METHODS.updateConfig,
  GIT_METHODS.openSettings,
  GIT_METHODS.openUrl,
  GIT_METHODS.hosting,
  GIT_METHODS.hostingProject,
  GIT_METHODS.hostingSignIn,
  GIT_METHODS.hostingSignOut,
  GIT_METHODS.pipelineJobs,
]);

/** A branch name from a server, checked before it goes into a refspec. */
function assertBranch(name: string): string {
  if (!name || name.startsWith('-') || /[\s:~^?*[\\\0]|\.\.|@\{|\/\/|^\/|\/$|\.lock$/.test(name)) {
    throw new Error(`"${name}" is not a branch name Lattice can fetch.`);
  }
  return name;
}

function trackingRefspec(remote: string, branch: string): string {
  return `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`;
}

/** The ref under which the server keeps a merge request's head, for forks too. */
function reviewRef(project: GitHostingProject, number: number): string {
  const id = Math.trunc(number);
  return project.kind === 'github' ? `refs/pull/${id}/head` : `refs/merge-requests/${id}/head`;
}

function isMutation(method: string, params: unknown): boolean {
  if (method === GIT_METHODS.stash) return (params as GitStashParams | undefined)?.action !== 'list';
  return !NON_MUTATION_METHODS.has(method);
}

/** The current and the former names of files. */
/** The commits that a change to these ones writes again. */
function rewritten(...shas: string[]): { ranges: string[][] } {
  return { ranges: shas.map((sha) => ['HEAD', '--not', `${assertSha(sha)}^@`]) };
}

function pathsOf(entries: { path: string; origPath?: string }[]): string[] {
  return entries.flatMap(({ path, origPath }) => (origPath ? [path, origPath] : [path]));
}

function isRemoteSync(method: string): boolean {
  return method === GIT_METHODS.fetch || method === GIT_METHODS.pull;
}

function isOkResult(result: unknown): boolean {
  return typeof result === 'object' && result !== null && (result as { ok?: unknown }).ok === true;
}

async function openRevision(sha: string, path: string): Promise<void> {
  const uri = revisionUri(sha, path);
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document, { preview: false });
}

export function readConfig(scope?: vscode.Uri): GitConfig {
  const config = vscode.workspace.getConfiguration('lattice.git', scope);
  return {
    logLimit: config.get<number>('logLimit', 2000),
    pullMode: config.get<'merge' | 'rebase' | 'ff-only'>('pullMode', 'merge'),
    confirmDestructive: config.get<boolean>('confirmDestructive', true),
    runHooks: config.get<boolean>('runHooks', true),
    autoFetch: readAutoFetchConfigFrom(config),
    hosting: normalizeHostingConfig({
      refreshInterval: config.get<number>('hosting.refreshInterval'),
      limit: config.get<number>('hosting.limit'),
      reviewFilter: config.get<GitHostingConfig['reviewFilter']>('hosting.reviewFilter'),
      reviewState: config.get<GitHostingConfig['reviewState']>('hosting.reviewState'),
      pipelineBranch: config.get<GitHostingConfig['pipelineBranch']>('hosting.pipelineBranch'),
    }),
    ui: readUiConfig(config),
  };
}

/** Self-hosted servers and their kind, by host name. */
function readHostingServers(scope?: vscode.Uri): Record<string, unknown> {
  const value = vscode.workspace.getConfiguration('lattice.git', scope).get<unknown>('hosting.servers');
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(Object.entries(value).map(([host, kind]) => [host.toLowerCase(), kind]));
}

export function readAutoFetchConfig(scope?: vscode.Uri): GitAutoFetchConfig {
  return readAutoFetchConfigFrom(vscode.workspace.getConfiguration('lattice.git', scope));
}

function readAutoFetchConfigFrom(config: vscode.WorkspaceConfiguration): GitAutoFetchConfig {
  return normalizeAutoFetchConfig({
    mode: config.get<GitAutoFetchMode>('autoFetch', DEFAULT_AUTO_FETCH_CONFIG.mode),
    interval: config.get<number>('autoFetchInterval', DEFAULT_AUTO_FETCH_CONFIG.interval),
    prune: config.get<boolean>('autoFetchPrune', DEFAULT_AUTO_FETCH_CONFIG.prune),
    tags: config.get<GitAutoFetchTags>('autoFetchTags', DEFAULT_AUTO_FETCH_CONFIG.tags),
  });
}

const EDITABLE_SETTINGS = new Set(['autoFetch', 'autoFetchInterval', 'autoFetchPrune', 'autoFetchTags']);

function normalizeSettingValue(key: string, value: unknown): unknown {
  switch (key) {
    case 'autoFetch':
      if (value === 'off' || value === 'default' || value === 'all') return value;
      break;
    case 'autoFetchInterval': {
      const seconds = Number(value);
      if (Number.isFinite(seconds)) {
        return Math.max(AUTO_FETCH_MIN_INTERVAL, Math.min(AUTO_FETCH_MAX_INTERVAL, Math.round(seconds)));
      }
      break;
    }
    case 'autoFetchPrune':
      if (typeof value === 'boolean') return value;
      break;
    case 'autoFetchTags':
      if (value === 'auto' || value === 'all' || value === 'none') return value;
      break;
  }
  throw new Error(`Invalid value for lattice.git.${key}.`);
}

async function updateSetting(key: string, value: unknown, scope?: vscode.Uri): Promise<void> {
  if (!EDITABLE_SETTINGS.has(key)) throw new Error(`Unknown setting: ${key}`);
  const config = vscode.workspace.getConfiguration('lattice.git', scope);
  const info = config.inspect(key);
  // Write where the setting is already overridden, so the new value takes effect;
  // otherwise keep it with the user's global settings.
  const target =
    info?.workspaceFolderValue !== undefined
      ? vscode.ConfigurationTarget.WorkspaceFolder
      : info?.workspaceValue !== undefined
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global;
  await config.update(key, normalizeSettingValue(key, value), target);
}

function readUiConfig(config: vscode.WorkspaceConfiguration): UiConfig {
  return normalizeUiConfig({
    density: config.get<UiConfig['density']>('ui.density', 'comfortable'),
    typeScale: config.get<number>('ui.typeScale', 1),
    radius: config.get<number>('ui.radius', 6),
    motion: config.get<boolean>('ui.motion', true),
    zebra: config.get<boolean>('ui.zebra', false),
    monoValues: config.get<boolean>('ui.monoValues', true),
    relativeDates: config.get<boolean>('ui.relativeDates', true),
    fontFamily: config.get<string>('ui.fontFamily', ''),
    accent: config.get<string>('ui.accent', ''),
  });
}

function short(sha: string): string {
  return sha.slice(0, 7);
}

async function safe<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}
