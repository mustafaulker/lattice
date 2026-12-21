import { create } from 'zustand';
import type {
  FileDiff,
  GitActionResult,
  GitApplyPatchResult,
  GitAutoFetchStatus,
  GitBlameResult,
  GitCommit,
  GitCommitFile,
  GitConsoleEntry,
  GitContainingBranch,
  GitConfig,
  GitFileHistoryEntry,
  GitHostingProject,
  GitInitPayload,
  GitInteractiveRebaseParams,
  GitLogResult,
  GitOpenViewPayload,
  GitPatchParams,
  GitRebasePlan,
  GitRebasePlanParams,
  GitReflogEntry,
  GitInsights,
  GitRepoState,
  GitSaveFileResult,
  GitStashEntry,
  GitStatusEntry,
  GitWorktree,
} from '@lattice/protocol';
import {
  GIT_METHODS,
  normalizeAutoFetchConfig,
  normalizeHostingConfig,
  normalizeUiConfig,
} from '@lattice/protocol';
import { bridge, errorDetail, type ToastItem } from '@lattice/ui/core';
import { carrySelection, sameDiff } from './diffSelection';
import { remainingMessage, restoreDraft, typedMessage } from './draft';
import { configureDates, fileName, hostingNouns, shortSha } from './format';
import { historySignature, repoSignature } from './stateSignature';

export type GitTab =
  | { id: 'log'; kind: 'log'; title: string; closable: false }
  | { id: 'changes'; kind: 'changes'; title: string; closable: false }
  | {
      id: string;
      kind: 'diff';
      title: string;
      closable: true;
      path: string;
      origPath?: string;
      scope: 'worktree' | 'staged' | 'commit' | 'compare';
      sha?: string;
      parent?: string;
      base?: string;
      head?: string;
      workingTree?: boolean;
    }
  | { id: string; kind: 'blame'; title: string; closable: true; path: string }
  | { id: string; kind: 'history'; title: string; closable: true; path: string }
  | { id: 'reflog'; kind: 'reflog'; title: string; closable: true }
  | { id: 'insights'; kind: 'insights'; title: string; closable: true }
  | ({ id: string; kind: 'compare'; title: string; closable: true } & CompareParams)
  | { id: 'console'; kind: 'console'; title: string; closable: true }
  | { id: 'reviews'; kind: 'reviews'; title: string; closable: true }
  | { id: 'pipelines'; kind: 'pipelines'; title: string; closable: true };

/** What a comparison shows; the left side is `base` unless `reverse` puts the working tree there. */
export interface CompareParams {
  base: string;
  head?: string;
  workingTree?: boolean;
  reverse?: boolean;
  mergeBase?: boolean;
  /** The merge request whose changes these are, shown above them. */
  review?: CompareReview;
}

export interface CompareReview {
  /** `!12` on GitLab, `#12` on GitHub. */
  label: string;
  title: string;
  url: string;
  state: 'open' | 'merged' | 'closed';
  draft: boolean;
  author: string;
  sourceBranch: string;
  targetBranch: string;
}

export interface ChangesSelection {
  entry: GitStatusEntry;
  scope: 'worktree' | 'staged';
}

export interface GitLogFilter {
  all: boolean;
  branch: string | null;
  unpushed: boolean;
  author: string;
  since: string;
  until: string;
  path: string;
  firstParent: boolean;
  noMerges: boolean;
  sort: 'topo' | 'date';
}

/** Filter bar fields; they apply together, not while typing. */
export type GitFilterDraft = Omit<GitLogFilter, 'all' | 'branch' | 'unpushed'>;

interface GitUiState {
  initialized: boolean;
  repo: GitRepoState | null;
  /** Counts state events, for views that follow the working tree. */
  revision: number;
  config: GitConfig;
  autoFetchStatus: GitAutoFetchStatus;
  version: string;
  log: GitCommit[];
  logLoading: boolean;
  hasMore: boolean;
  logLimit: number;
  logFilter: GitLogFilter;
  /** Filter bar input that is not applied yet. */
  filterDraft: GitFilterDraft | null;
  /** Text boxes that keep their content while another tab is open. */
  logSearch: string;
  refSearch: string;
  consoleInput: string;
  selectedSha: string | null;
  selectedParent: string | null;
  commitFiles: GitCommitFile[];
  /** Branches containing the selected commit, keyed by sha. */
  containing: Record<string, GitContainingBranch[]>;
  /** Signature letter of commits that were selected, keyed by sha. */
  signatures: Record<string, string>;
  preview: { path: string; origPath?: string; sha: string; parent?: string } | null;
  previewDiff: FileDiff | null;
  previewLoading: boolean;
  previewError: string | null;
  commitFilesLoading: boolean;
  tabs: GitTab[];
  activeTab: string;
  diff: FileDiff | null;
  diffLoading: boolean;
  diffError: string | null;
  selectedHunks: string[];
  changesSelection: ChangesSelection | null;
  changesDiff: FileDiff | null;
  changesLoading: boolean;
  changesSelectedHunks: string[];
  blame: GitBlameResult | null;
  blameLoading: boolean;
  history: GitFileHistoryEntry[] | null;
  historyLoading: boolean;
  reflog: GitReflogEntry[] | null;
  reflogLoading: boolean;
  insights: GitInsights | null;
  insightsLoading: boolean;
  /** Commits of the open rebase dialog. */
  rebasePlan: GitRebasePlan | null;
  stashEntries: GitStashEntry[];
  worktrees: GitWorktree[];
  consoleEntries: GitConsoleEntry[];
  consoleLoading: boolean;
  busy: string | null;
  message: string;
  amend: boolean;
  signoff: boolean;
  author: string;
  runHooks: boolean;
  toasts: ToastItem[];

  init(payload: GitInitPayload): void;
  applyConfig(config: GitConfig): void;
  applyAutoFetchStatus(status: GitAutoFetchStatus): void;
  updateConfig(key: string, value: unknown): Promise<void>;
  openSettings(query: string): Promise<void>;
  applyState(state: GitRepoState): void;
  loadLog(patch?: Partial<GitLogFilter>): Promise<void>;
  loadMore(): Promise<void>;
  setFilterDraft(draft: GitFilterDraft): void;
  setText(field: 'logSearch' | 'refSearch' | 'consoleInput', value: string): void;
  /** `delay` waits before loading the details, so holding an arrow key loads only the last commit. */
  selectCommit(sha: string, parent?: string, delay?: number): Promise<void>;
  clearCommit(): void;
  loadContaining(sha: string): Promise<void>;
  loadSignature(sha: string): Promise<void>;
  previewCommitFile(params: { path: string; origPath?: string; sha: string; parent?: string }): Promise<void>;
  closePreview(): void;
  openDiffTab(params: {
    path: string;
    origPath?: string;
    scope: 'worktree' | 'staged' | 'commit' | 'compare';
    sha?: string;
    parent?: string;
    base?: string;
    head?: string;
    workingTree?: boolean;
  }): Promise<void>;
  activateTab(id: string): void;
  closeTab(id: string): void;
  openBlame(path: string): Promise<void>;
  openHistory(path: string): Promise<void>;
  openReflog(): Promise<void>;
  loadReflog(): Promise<void>;
  openInsights(): void;
  loadInsights(): Promise<void>;
  /** Shows the commits of one person in the log. */
  showAuthor(email: string): Promise<void>;
  openCompare(params: CompareParams): void;
  /** Shows other sides in the open comparison, keeping its place in the tab strip. */
  updateCompare(id: string, params: CompareParams): void;
  /** The GitHub or GitLab remote that the toolbar offers merge requests and pipelines of. */
  hostingProject: GitHostingProject | null;
  loadHostingProject(): Promise<void>;
  /** Merge requests or pipelines of the repository's GitHub or GitLab remote. */
  openHosting(list: 'reviews' | 'pipelines'): void;
  setTabTitle(id: string, title: string): void;
  openConsole(): Promise<void>;
  loadConsole(): Promise<void>;
  runConsole(command: string): Promise<void>;
  clearConsole(): Promise<void>;
  reflogCheckout(entry: GitReflogEntry): Promise<void>;
  loadStash(): Promise<void>;
  loadWorktrees(): Promise<void>;
  selectChangesFile(selection: ChangesSelection): Promise<void>;
  clearChangesSelection(): void;
  /** Reads the repository again; `force` also reads the history and stash when nothing moved. */
  refreshAll(force?: boolean): Promise<void>;
  handleOpenView(view: GitOpenViewPayload): Promise<void>;
  goToRevision(input: string): Promise<void>;
  setMessage(message: string): void;
  /** Puts an earlier message in the box; the typed one can be brought back. */
  replaceMessage(message: string): void;
  setAmend(value: boolean): void;
  setSignoff(value: boolean): void;
  setAuthor(value: string): void;
  setRunHooks(value: boolean): void;
  toast(kind: ToastItem['kind'], message: string, detail?: string, action?: ToastItem['action']): void;
  dismissToast(id: string): void;
  setBusy(value: string | null): void;
  setHunks(ids: string[]): void;
  setChangesHunks(ids: string[]): void;
  lineSelection: Record<string, number[]>;
  toggleLine: (hunkId: string, index: number) => void;
  clearLines: () => void;
  applyLines: (mode: 'stage' | 'unstage', selection: 'changes' | 'tab') => Promise<void>;
  discardLines: () => Promise<void>;

  runAction(method: string, params: unknown, success?: string): Promise<GitActionResult>;
  stage(entry: GitStatusEntry): Promise<void>;
  unstage(entry: GitStatusEntry): Promise<void>;
  stageEntries(entries: GitStatusEntry[]): Promise<void>;
  unstageEntries(entries: GitStatusEntry[]): Promise<void>;
  discard(entry: GitStatusEntry, scope?: 'all' | 'worktree'): Promise<void>;
  discardEntries(items: Array<{ entry: GitStatusEntry; scope: 'worktree' | 'staged' }>): Promise<void>;
  resolveConflict(path: string, side: 'ours' | 'theirs'): Promise<void>;
  applyHunks(mode: 'stage' | 'unstage' | 'discard', selection: 'changes' | 'tab'): Promise<void>;
  commit(push?: boolean): Promise<void>;
  commitSelected(entries: GitStatusEntry[]): Promise<void>;
  checkout(ref: string): Promise<void>;
  checkoutRebase(ref: string): Promise<void>;
  createBranch(startPoint?: string): Promise<void>;
  deleteBranch(
    name: string,
    remote?: { remote: string; remoteBranch: string },
    force?: boolean,
  ): Promise<void>;
  deleteBranches(names: string[], force?: boolean): Promise<void>;
  renameBranch(from: string): Promise<void>;
  merge(ref: string): Promise<void>;
  rebase(ref: string): Promise<void>;
  checkoutRevision(sha: string): Promise<void>;
  cherryPick(sha: string): Promise<void>;
  cherryPickMany(shas: string[]): Promise<void>;
  cherryPickFile(sha: string, path: string, origPath?: string): Promise<void>;
  revertCommit(sha: string): Promise<void>;
  revertMany(shas: string[]): Promise<void>;
  revertFile(sha: string, path: string, origPath?: string): Promise<void>;
  rewordCommit(sha: string, currentMessage: string, body?: string): Promise<void>;
  fixupCommit(sha: string, target: string): Promise<void>;
  squashCommits(shas: string[], suggestedMessage: string): Promise<void>;
  dropCommits(shas: string[]): Promise<void>;
  openRebase(params: GitRebasePlanParams): Promise<void>;
  closeRebase(): void;
  interactiveRebase(params: GitInteractiveRebaseParams): Promise<void>;
  continueOperation(): Promise<void>;
  skipOperation(): Promise<void>;
  reset(sha: string, mode: 'soft' | 'mixed' | 'hard' | 'keep'): Promise<void>;
  createTag(sha?: string): Promise<void>;
  deleteTag(name: string): Promise<void>;
  stashPush(includeUntracked?: boolean): Promise<void>;
  stashAction(action: 'pop' | 'apply' | 'drop', entry: GitStashEntry | undefined): Promise<void>;
  addWorktree(branchName?: string): Promise<void>;
  removeWorktree(path: string): Promise<void>;
  createPatch(params: Pick<GitPatchParams, 'scope' | 'sha' | 'paths'>, mode: 'copy' | 'save'): Promise<void>;
  applyPatch(): Promise<void>;
  addRemote(): Promise<void>;
  openInEditor(path: string, sha?: string, revision?: boolean): Promise<void>;
  copy(text: string, message?: string): Promise<void>;
  input(prompt: string, value?: string): Promise<string | null>;
}

/**
 * The window opens on the active branch and only its unpushed commits;
 * scrolling back through the branch history is one click away.
 */
const UNPUSHED_FILTER: GitLogFilter = {
  all: false,
  branch: null,
  unpushed: true,
  author: '',
  since: '',
  until: '',
  path: '',
  firstParent: false,
  noMerges: false,
  sort: 'topo',
};

const LOG_PAGE = 300;

/** Monotonic request ids so a slow response never overwrites a newer one. */
let logRequestSeq = 0;
let commitRequestSeq = 0;
let changesRequestSeq = 0;
let diffRequestSeq = 0;
let consoleRequestSeq = 0;
let historyGeneration = 0;

/**
 * What each single-slot view (blame, file history, diff, the Changes diff,
 * insights, reflog) last read, and the generation it was read at. Showing it
 * again with nothing changed since sends no request; when something may have
 * changed it reloads behind what is on screen.
 */
const slotReads = new Map<string, { key: string; generation: number }>();

/**
 * Logs read for recent filters; switching back to one with the history unchanged
 * shows it without running git log again.
 */
const logReads = new Map<string, { generation: number; result: GitLogResult }>();
const LOG_READS = 8;

function samePreview(
  a: { path: string; origPath?: string; sha: string; parent?: string } | null,
  b: { path: string; origPath?: string; sha: string; parent?: string },
): boolean {
  return a?.path === b.path && a.origPath === b.origPath && a.sha === b.sha && a.parent === b.parent;
}

function slotRead(slot: string, key: string, generation: number): 'fresh' | 'stale' | 'other' {
  const read = slotReads.get(slot);
  if (read?.key !== key) return 'other';
  return read.generation === generation ? 'fresh' : 'stale';
}

/** Oldest cards drop off once the stack is this long. */
const MAX_TOASTS = 4;

const EMPTY_AUTO_FETCH_STATUS: GitAutoFetchStatus = {
  running: false,
  lastAttemptAt: null,
  lastSuccessAt: null,
  lastError: null,
  nextRunAt: null,
};

function normalizeConfig(input: Partial<GitConfig> | undefined): GitConfig {
  return {
    logLimit: input?.logLimit ?? 2000,
    pullMode: input?.pullMode ?? 'merge',
    confirmDestructive: input?.confirmDestructive ?? true,
    runHooks: input?.runHooks ?? true,
    autoFetch: normalizeAutoFetchConfig(input?.autoFetch),
    hosting: normalizeHostingConfig(input?.hosting),
    ui: normalizeUiConfig(input?.ui),
  };
}

/** Everything that belongs to one repository, as it is when that repository opens. */
const REPO_DEFAULTS = {
  log: [],
  logLoading: false,
  hasMore: false,
  logFilter: UNPUSHED_FILTER,
  filterDraft: null,
  logSearch: '',
  refSearch: '',
  consoleInput: '',
  selectedSha: null,
  selectedParent: null,
  commitFiles: [],
  containing: {},
  signatures: {},
  commitFilesLoading: false,
  preview: null,
  previewDiff: null,
  previewLoading: false,
  previewError: null,
  tabs: [
    { id: 'log', kind: 'log', title: 'Commits', closable: false },
    { id: 'changes', kind: 'changes', title: 'Changes', closable: false },
  ],
  activeTab: 'log',
  diff: null,
  diffLoading: false,
  diffError: null,
  selectedHunks: [],
  changesSelection: null,
  changesDiff: null,
  changesLoading: false,
  changesSelectedHunks: [],
  lineSelection: {},
  blame: null,
  blameLoading: false,
  history: null,
  historyLoading: false,
  reflog: null,
  reflogLoading: false,
  insights: null,
  insightsLoading: false,
  rebasePlan: null,
  stashEntries: [],
  worktrees: [],
  consoleEntries: [],
  consoleLoading: false,
  message: '',
  amend: false,
  author: '',
} satisfies Partial<GitUiState>;

export const useGit = create<GitUiState>((set, get) => ({
  ...REPO_DEFAULTS,
  initialized: false,
  repo: null,
  revision: 0,
  config: normalizeConfig(undefined),
  autoFetchStatus: EMPTY_AUTO_FETCH_STATUS,
  version: '',
  logLimit: 2000,
  busy: null,
  signoff: false,
  runHooks: true,
  toasts: [],

  init(payload) {
    const config = normalizeConfig(payload.config);
    const { initialized, repo } = get();
    const opened = !initialized || repo?.root !== payload.state?.root;
    if (opened) {
      historyGeneration += 1;
      slotReads.clear();
      logReads.clear();
      unusedAnswers.clear();
    }
    set({
      ...(opened ? { ...REPO_DEFAULTS, ...restoreDraft(payload.state, payload.draft) } : {}),
      initialized: true,
      repo: payload.state,
      config,
      version: payload.version ?? '',
      logLimit: Math.min(config.logLimit, LOG_PAGE),
      runHooks: config.runHooks,
      autoFetchStatus: payload.autoFetch ?? EMPTY_AUTO_FETCH_STATUS,
    });
    configureDates(config.ui.relativeDates);
    if (payload.state) {
      void get().loadHostingProject();
      if (payload.state.hasCommits) void get().loadLog();
      void get().loadStash();
      void get().loadWorktrees();
    }
    if (payload.view) void get().handleOpenView(payload.view);
  },

  applyConfig(input) {
    const config = normalizeConfig(input);
    const current = get();
    set({
      config,
      // Keep whatever the user scrolled to; a settings change must not reset paging.
      logLimit: Math.min(current.logLimit, Math.max(1, config.logLimit)),
      // The per-session "Run hooks" checkbox wins unless the setting itself changed.
      ...(current.config.runHooks !== config.runHooks ? { runHooks: config.runHooks } : {}),
    });
    configureDates(config.ui.relativeDates);
  },

  applyAutoFetchStatus(status) {
    set({ autoFetchStatus: status });
  },

  async updateConfig(key, value) {
    try {
      await bridge.request(GIT_METHODS.updateConfig, { key, value });
    } catch (error) {
      get().toast('error', 'Could not update the setting.', errorDetail(error));
    }
  },

  async openSettings(query) {
    try {
      await bridge.request(GIT_METHODS.openSettings, { query });
    } catch (error) {
      get().toast('error', 'Could not open Settings.', errorDetail(error));
    }
  },

  applyState(state) {
    const current = get().repo;
    set({ revision: get().revision + 1 });
    followOpenDiff(get, set);
    if (!current || remotesOf(current) !== remotesOf(state)) void get().loadHostingProject();
    if (current && repoSignature(current) === repoSignature(state)) return;
    const historyChanged = !current || historySignature(current) !== historySignature(state);
    if (historyChanged) historyGeneration += 1;
    set({ repo: state, ...(historyChanged ? { containing: {} } : {}) });
    if (state.hasCommits && historyChanged) void get().loadLog();
    const selectedSha = get().selectedSha;
    if (historyChanged && selectedSha) void get().loadContaining(selectedSha);
    if (!current || current.stashCount !== state.stashCount) void get().loadStash();
    void get().loadWorktrees();
  },

  async loadLog(patch) {
    const merged = { ...get().logFilter, ...patch };
    if (patch?.all === true) merged.unpushed = false;
    if (patch?.unpushed === true) merged.all = false;
    let filter = resolveLogFilter(merged, get().repo);
    const requestId = ++logRequestSeq;
    // A new filter replaces what the filter bar shows.
    set({
      logFilter: filter,
      logLoading: true,
      ...(patch?.author === undefined ? {} : { filterDraft: null }),
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const params = {
          limit: get().logLimit,
          all: filter.all,
          unpushed: filter.unpushed,
          branch: filter.branch ?? undefined,
          path: filter.path.trim() || undefined,
          author: filter.author.trim() || undefined,
          since: filter.since.trim() || undefined,
          until: filter.until.trim() || undefined,
          firstParent: filter.firstParent || undefined,
          noMerges: filter.noMerges || undefined,
          sort: filter.sort,
        };
        const key = JSON.stringify(params);
        const generation = historyGeneration;
        const cached = logReads.get(key);
        const result =
          cached?.generation === generation
            ? cached.result
            : await bridge.request<GitLogResult>(GIT_METHODS.log, params);
        if (requestId !== logRequestSeq) return;
        logReads.delete(key);
        logReads.set(key, { generation, result });
        if (logReads.size > LOG_READS) logReads.delete(logReads.keys().next().value!);
        const maxLimit = Math.max(1, get().config.logLimit);
        set({
          log: result.commits,
          hasMore: result.hasMore && get().logLimit < maxLimit,
          logLoading: false,
        });
        const selected = get().selectedSha;
        if (selected && result.commits.some((commit) => commit.sha === selected)) {
          // Keep the open commit details and preview untouched on a refresh.
        } else if (selected) {
          set({
            selectedSha: null,
            selectedParent: null,
            commitFiles: [],
            preview: null,
            previewDiff: null,
            previewError: null,
          });
        } else if (result.commits.length > 0) {
          // Show the newest commit's details instead of an empty pane on first load.
          void get().selectCommit(result.commits[0]!.sha);
        }
        return;
      } catch (error) {
        if (requestId !== logRequestSeq) return;
        // The branch can disappear between a state refresh and this request
        // (delete, rename or a pruned remote branch). Drop the stale filter and
        // load the current branch instead of surfacing a raw git error.
        if (attempt === 0 && filter.branch && isMissingRevisionError(error)) {
          filter = { ...filter, branch: fallbackBranch(get().repo, filter.branch) };
          set({ logFilter: filter });
          continue;
        }
        set({ logLoading: false });
        get().toast('error', 'Could not load the Git log.', errorDetail(error));
        return;
      }
    }
  },

  setFilterDraft(draft) {
    set({ filterDraft: draft });
  },

  setText(field, value) {
    set({ [field]: value });
  },

  async loadMore() {
    // One page at a time keeps the first paint quick on long histories.
    const nextLimit = Math.min(get().logLimit + LOG_PAGE, Math.max(1, get().config.logLimit), 20_000);
    if (nextLimit <= get().logLimit) return;
    set({ logLimit: nextLimit });
    await get().loadLog();
  },

  async selectCommit(sha, parent, delay = 0) {
    const parentKey = parent ?? null;
    const key = `${sha}:${parentKey ?? ''}`;
    // A commit's files never change: picking it again only closes the file preview.
    const { selectedSha, selectedParent } = get();
    if (selectedSha === sha && selectedParent === parentKey && slotRead('commit', key, 0) === 'fresh') {
      set({ preview: null, previewDiff: null, previewError: null });
      return;
    }
    slotReads.delete('commit');
    const requestId = ++commitRequestSeq;
    const isCurrent = () => requestId === commitRequestSeq && get().selectedSha === sha;
    set({
      selectedSha: sha,
      selectedParent: parentKey,
      commitFiles: [],
      commitFilesLoading: true,
      preview: null,
      previewDiff: null,
      previewError: null,
    });
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (!isCurrent()) return;
    }
    void get().loadContaining(sha);
    void get().loadSignature(sha);
    try {
      const files = await bridge.request<GitCommitFile[]>(GIT_METHODS.commitFiles, {
        sha,
        parent: parent ?? undefined,
      });
      if (!isCurrent()) return;
      set({ commitFiles: files, commitFilesLoading: false });
      slotReads.set('commit', { key, generation: 0 });
    } catch (error) {
      if (!isCurrent()) return;
      set({ commitFilesLoading: false });
      get().toast('error', 'Could not load commit files.', errorDetail(error));
    }
  },

  clearCommit() {
    set({
      selectedSha: null,
      selectedParent: null,
      commitFiles: [],
      preview: null,
      previewDiff: null,
      previewError: null,
    });
  },

  async previewCommitFile(params) {
    const { preview, previewDiff, previewLoading } = get();
    // The same file of the same commit is already on screen.
    if (preview && previewDiff && !previewLoading && samePreview(preview, params)) return;
    set({
      preview: params,
      previewDiff: null,
      previewLoading: true,
      previewError: null,
    });
    const isCurrent = () => samePreview(get().preview, params);
    try {
      const diff = await bridge.request<FileDiff | null>(GIT_METHODS.fileDiff, {
        path: params.path,
        origPath: params.origPath,
        scope: 'commit',
        sha: params.sha,
        parent: params.parent,
      });
      if (!isCurrent()) return;
      set({ previewDiff: diff, previewLoading: false });
    } catch (error) {
      if (!isCurrent()) return;
      set({ previewLoading: false, previewError: errorDetail(error) });
    }
  },

  closePreview() {
    set({ preview: null, previewDiff: null, previewError: null });
  },

  async loadContaining(sha) {
    if (get().containing[sha]) return;
    const generation = historyGeneration;
    try {
      const branches = await bridge.request<GitContainingBranch[]>(GIT_METHODS.branchesContaining, { sha });
      if (generation !== historyGeneration) return;
      set((state) => ({ containing: { ...state.containing, [sha]: branches } }));
    } catch {
      // Leave it uncached so selecting the commit again retries.
    }
  },
  async loadSignature(sha) {
    if (get().signatures[sha]) return;
    try {
      const signature = await bridge.request<string>(GIT_METHODS.commitSignature, { sha });
      set((state) => ({ signatures: { ...state.signatures, [sha]: signature } }));
    } catch {
      // Leave it uncached so selecting the commit again retries.
    }
  },
  async openDiffTab(params) {
    const id = `diff:${params.scope}:${params.sha ?? ''}:${params.parent ?? ''}:${params.base ?? ''}:${params.workingTree ? 'WT' : (params.head ?? '')}:${params.path}`;
    ensureTab(set, get, {
      id,
      kind: 'diff',
      title: `${fileName(params.path)} · diff`,
      closable: true,
      path: params.path,
      origPath: params.origPath,
      scope: params.scope,
      sha: params.sha,
      parent: params.parent,
      base: params.base,
      head: params.head,
      workingTree: params.workingTree,
    });
    await loadDiffForTab(get, set, id);
  },

  activateTab(id) {
    focusTab(get, set, id);
  },

  closeTab(id) {
    const { tabs, activeTab } = get();
    const tab = tabs.find((item) => item.id === id);
    if (!tab?.closable) return;
    const index = tabs.findIndex((item) => item.id === id);
    const next = tabs.filter((item) => item.id !== id);
    if (activeTab !== id) {
      set({ tabs: next });
      return;
    }
    const nextActive = (next[Math.max(0, index - 1)] ?? next[0])?.id ?? 'log';
    set({ tabs: next, activeTab: nextActive });
    loadTabData(get, set, nextActive);
  },

  openInsights() {
    const tab = { id: 'insights', kind: 'insights', title: 'Insights', closable: true } as const;
    set((state) => ({
      activeTab: tab.id,
      tabs: state.tabs.some((item) => item.id === tab.id) ? state.tabs : [...state.tabs, tab],
    }));
    if (slotRead('insights', 'insights', historyGeneration) !== 'fresh') void get().loadInsights();
  },

  async loadInsights() {
    if (get().insightsLoading) return;
    const generation = historyGeneration;
    set({ insightsLoading: true });
    try {
      set({ insights: await bridge.request<GitInsights>(GIT_METHODS.insights) });
      slotReads.set('insights', { key: 'insights', generation });
    } catch (error) {
      get().toast('error', 'Could not read the history.', errorDetail(error));
    } finally {
      set({ insightsLoading: false });
    }
  },

  async showAuthor(email) {
    set({ activeTab: 'log' });
    await get().loadLog({ author: email, unpushed: false });
  },

  async openReflog() {
    ensureTab(set, get, { id: 'reflog', kind: 'reflog', title: 'Reflog', closable: true });
    if (slotRead('reflog', 'reflog', historyGeneration) !== 'fresh') await get().loadReflog();
  },

  async loadReflog() {
    const generation = historyGeneration;
    set({ reflogLoading: true });
    try {
      const entries = await bridge.request<GitReflogEntry[]>(GIT_METHODS.reflog, { limit: 200 });
      set({ reflog: entries, reflogLoading: false });
      slotReads.set('reflog', { key: 'reflog', generation });
    } catch (error) {
      set({ reflogLoading: false });
      get().toast('error', 'Could not read the reflog.', errorDetail(error));
    }
  },

  openCompare(params) {
    ensureTab(set, get, compareTab(params));
  },

  updateCompare(id, params) {
    // Other sides are no longer the merge request's changes.
    const next = compareTab({ ...params, review: undefined });
    const { tabs, activeTab } = get();
    if (next.id === id) return;
    // The same comparison is already open: go there instead of showing it twice.
    if (tabs.some((tab) => tab.id === next.id)) {
      set({ tabs: tabs.filter((tab) => tab.id !== id), activeTab: next.id });
      return;
    }
    set({
      tabs: tabs.map((tab) => (tab.id === id ? next : tab)),
      activeTab: activeTab === id ? next.id : activeTab,
    });
  },

  hostingProject: null,

  async loadHostingProject() {
    const project = await bridge
      .request<GitHostingProject | null>(GIT_METHODS.hostingProject)
      .catch(() => null);
    set({ hostingProject: project });
  },

  openHosting(list) {
    const nouns = hostingNouns(get().hostingProject?.kind);
    const title = list === 'reviews' ? nouns.reviews : nouns.pipelines;
    ensureTab(
      set,
      get,
      list === 'reviews'
        ? { id: 'reviews', kind: 'reviews', title, closable: true }
        : { id: 'pipelines', kind: 'pipelines', title, closable: true },
    );
  },

  setTabTitle(id, title) {
    if (get().tabs.some((tab) => tab.id === id && tab.title !== title)) {
      set((state) => ({ tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, title } : tab)) }));
    }
  },

  async openConsole() {
    ensureTab(set, get, { id: 'console', kind: 'console', title: 'Git Console', closable: true });
    await get().loadConsole();
  },

  async loadConsole() {
    const requestId = ++consoleRequestSeq;
    set({ consoleLoading: true });
    try {
      const entries = await bridge.request<GitConsoleEntry[]>(GIT_METHODS.consoleLog);
      if (requestId !== consoleRequestSeq) return;
      set({ consoleEntries: entries, consoleLoading: false });
    } catch {
      if (requestId === consoleRequestSeq) set({ consoleLoading: false });
    }
  },

  async runConsole(command) {
    if (!command.trim()) return;
    set({ consoleLoading: true, consoleInput: '' });
    try {
      await bridge.request<GitConsoleEntry>(GIT_METHODS.consoleRun, { command });
      await get().loadConsole();
      // The command may have changed anything, so read everything again.
      await get().refreshAll(true);
    } catch (error) {
      set({ consoleLoading: false, consoleInput: get().consoleInput || command });
      get().toast('error', 'Could not run the git command.', errorDetail(error));
    }
  },

  async clearConsole() {
    await bridge.request(GIT_METHODS.consoleClear);
    set({ consoleEntries: [] });
  },

  async reflogCheckout(entry) {
    const suggestion = `restore/${entry.sha.slice(0, 7)}`;
    await askAndRun(get, 'Create a branch at this reflog entry', suggestion, async (name) => {
      if (!name) return undefined;
      const result = await get().runAction(GIT_METHODS.createBranch, {
        name,
        startPoint: entry.sha,
        checkout: true,
      });
      if (result.ok) {
        set({ activeTab: 'log' });
        void get().loadLog({ all: true });
      }
      return result;
    });
  },

  async openBlame(path) {
    const id = `blame:${path}`;
    const tab: Extract<GitTab, { kind: 'blame' }> = {
      id,
      kind: 'blame',
      title: `${fileName(path)} · blame`,
      closable: true,
      path,
    };
    ensureTab(set, get, tab);
    await loadBlameForTab(get, set, tab);
  },

  async openHistory(path) {
    const id = `history:${path}`;
    const tab: Extract<GitTab, { kind: 'history' }> = {
      id,
      kind: 'history',
      title: `${fileName(path)} · history`,
      closable: true,
      path,
    };
    ensureTab(set, get, tab);
    await loadHistoryForTab(get, set, tab);
  },

  async loadStash() {
    try {
      const entries = await bridge.request<GitStashEntry[]>(GIT_METHODS.stash, { action: 'list' });
      set({ stashEntries: Array.isArray(entries) ? entries : [] });
    } catch {
      set({ stashEntries: [] });
    }
  },

  async loadWorktrees() {
    try {
      const entries = await bridge.request<GitWorktree[]>(GIT_METHODS.worktreeList);
      set({ worktrees: Array.isArray(entries) ? entries : [] });
    } catch {
      set({ worktrees: [] });
    }
  },

  async selectChangesFile(selection) {
    set({
      changesSelection: selection,
      changesLoading: true,
      changesDiff: null,
      changesSelectedHunks: [],
      lineSelection: {},
    });
    await loadChangesDiff(get, set);
  },

  clearChangesSelection() {
    changesRequestSeq += 1;
    set({
      changesSelection: null,
      changesDiff: null,
      changesLoading: false,
      changesSelectedHunks: [],
      lineSelection: {},
    });
  },

  async refreshAll(force = false) {
    try {
      const state = await bridge.request<GitRepoState>(GIT_METHODS.state);
      const selection = get().changesSelection;
      if (selection) {
        const updated = state.entries.find(
          (entry) => entry.path === selection.entry.path && entryInScope(entry, selection.scope),
        );
        if (updated) set({ changesSelection: { entry: updated, scope: selection.scope } });
        else get().clearChangesSelection();
      }
      // After an action only what moved is read again, as for a state event.
      if (!force) {
        get().applyState(state);
        return;
      }
      // Branches and HEAD move under the cache, so start a refresh from scratch.
      historyGeneration += 1;
      set({ repo: state, revision: get().revision + 1, containing: {} });
      void get().loadWorktrees();
      await Promise.all([loadChangesDiff(get, set), get().loadLog(), get().loadStash()]);
    } catch (error) {
      get().toast('error', 'Could not refresh the repository.', errorDetail(error));
    }
  },

  async handleOpenView(view) {
    if (view.kind === 'blame') await get().openBlame(view.path);
    else if (view.kind === 'history') await get().openHistory(view.path);
    else if (view.kind === 'commit') {
      // Show every commit: a search or filter could hide the requested one.
      set({ activeTab: 'log', logSearch: '' });
      await get().loadLog({
        all: true,
        branch: null,
        unpushed: false,
        author: '',
        since: '',
        until: '',
        path: '',
        firstParent: false,
        noMerges: false,
        sort: 'topo',
      });
      await get().selectCommit(view.sha);
    }
  },

  async goToRevision(input) {
    const value = input.trim();
    if (!value) return;
    try {
      const sha = await bridge.request<string | null>(GIT_METHODS.resolveRevision, { ref: value });
      if (!sha) {
        get().toast('warning', `No commit matches “${value}”.`);
        return;
      }
      await get().handleOpenView({ kind: 'commit', sha });
    } catch (error) {
      get().toast('error', 'Could not resolve the revision.', errorDetail(error));
    }
  },

  setMessage(message) {
    set({ message });
  },
  replaceMessage(message) {
    const typed = typedMessage(get());
    set({ message });
    if (!typed.trim() || typed === message) return;
    get().toast('info', 'Commit message replaced.', undefined, {
      label: 'Undo',
      run: () => set({ message: typed }),
    });
  },
  setAmend(value) {
    set({ amend: value });
  },
  setSignoff(value) {
    set({ signoff: value });
  },
  setAuthor(value) {
    set({ author: value });
  },
  setRunHooks(value) {
    set({ runHooks: value });
  },
  toast(kind, message, detail, action) {
    set((state) => {
      // A retrying operation must not bury the view under identical cards.
      if (
        !action &&
        state.toasts.some(
          (toast) => toast.kind === kind && toast.message === message && toast.detail === detail,
        )
      ) {
        return {};
      }
      const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      // Long enough to notice that something is missing.
      const timeout = action && kind !== 'error' ? 30_000 : undefined;
      return {
        toasts: [...state.toasts, { id, kind, message, detail, action, timeout }].slice(-MAX_TOASTS),
      };
    });
  },
  dismissToast(id) {
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) }));
  },
  setBusy(value) {
    set({ busy: value });
  },
  setHunks(ids) {
    set({ selectedHunks: ids });
  },
  setChangesHunks(ids) {
    set({ changesSelectedHunks: ids });
  },

  async runAction(method, params, success) {
    set({ busy: method });
    try {
      const result = await bridge.request<GitActionResult>(method, params);
      const { undo: token } = result;
      const undo = token
        ? {
            label: 'Undo',
            run: () => void get().runAction(GIT_METHODS.undo, { token }, 'Undone.'),
          }
        : undefined;
      if (!result.ok) {
        if (result.message !== 'Cancelled.') {
          get().toast('error', result.message ?? 'Git command failed.', result.stderr, undo);
        }
      } else if (success || undo) {
        get().toast('success', success ?? 'Done.', result.message || undefined, undo);
      }
      await get().refreshAll();
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const detail = errorDetail(error);
      get().toast('error', message, detail);
      return { ok: false, message };
    } finally {
      set({ busy: null });
    }
  },

  async stage(entry) {
    await get().runAction(GIT_METHODS.stage, { paths: [{ path: entry.path, origPath: entry.origPath }] });
  },
  async unstage(entry) {
    await get().runAction(GIT_METHODS.unstage, { paths: [{ path: entry.path, origPath: entry.origPath }] });
  },
  async stageEntries(entries) {
    if (entries.length === 0) return;
    await get().runAction(GIT_METHODS.stage, {
      paths: entries.map((entry) => ({ path: entry.path, origPath: entry.origPath })),
    });
  },
  async unstageEntries(entries) {
    if (entries.length === 0) return;
    await get().runAction(GIT_METHODS.unstage, {
      paths: entries.map((entry) => ({ path: entry.path, origPath: entry.origPath })),
    });
  },
  async discard(entry, scope = 'all') {
    const confirmed = await bridge.request<boolean>(GIT_METHODS.confirm, {
      title: `Discard changes in “${fileName(entry.path)}”?`,
      detail:
        entry.status === 'untracked'
          ? 'The new file is deleted from disk. You can undo this right afterwards.'
          : scope === 'worktree'
            ? 'Its unstaged changes are discarded. You can undo this right afterwards.'
            : 'Its staged and unstaged changes are discarded. You can undo this right afterwards.',
      confirmLabel: 'Discard',
    });
    if (!confirmed) return;
    await get().runAction(
      GIT_METHODS.discard,
      { path: entry.path, origPath: entry.origPath, scope },
      `Discarded “${fileName(entry.path)}”.`,
    );
  },
  async discardEntries(items) {
    if (items.length === 0) return;
    await get().runAction(
      GIT_METHODS.discardMany,
      {
        entries: items.map(({ entry, scope }) => ({
          path: entry.path,
          origPath: entry.origPath,
          // A row from the Changes group only discards unstaged work; a staged row discards both.
          scope: scope === 'staged' ? 'all' : 'worktree',
        })),
      },
      `Discarded ${items.length} ${items.length === 1 ? 'file' : 'files'}.`,
    );
  },
  async resolveConflict(path, side) {
    await get().runAction(
      GIT_METHODS.resolveConflict,
      { path, side },
      side === 'ours' ? 'Kept the current changes.' : 'Accepted the incoming changes.',
    );
  },

  toggleLine(hunkId, index) {
    const current = get().lineSelection;
    const lines = current[hunkId] ?? [];
    const next = lines.includes(index) ? lines.filter((value) => value !== index) : [...lines, index];
    const selection = { ...current };
    if (next.length === 0) delete selection[hunkId];
    else selection[hunkId] = next;
    set({ lineSelection: selection });
  },

  clearLines() {
    set({ lineSelection: {} });
  },

  async applyLines(mode, selectionKind) {
    const selection = selectedFile(get(), selectionKind);
    const hunks = lineHunkSelections(get().lineSelection);
    if (!selection || hunks.length === 0) {
      get().toast('warning', 'Select at least one line.');
      return;
    }
    const result = await get().runAction(
      mode === 'stage' ? GIT_METHODS.stageLines : GIT_METHODS.unstageLines,
      { ...selection, hunks },
    );
    if (result.ok) set({ lineSelection: {} });
  },

  async discardLines() {
    const selection = selectedFile(get(), 'changes');
    const hunks = lineHunkSelections(get().lineSelection);
    if (!selection || hunks.length === 0) {
      get().toast('warning', 'Select at least one line.');
      return;
    }
    const result = await get().runAction(
      GIT_METHODS.discardLines,
      { ...selection, hunks },
      'Discarded the selected lines.',
    );
    if (result.ok) set({ lineSelection: {} });
  },

  async applyHunks(mode, selectionKind) {
    const selection = selectedFile(get(), selectionKind);
    const diff = selectionKind === 'changes' ? get().changesDiff : get().diff;
    const hunkIds = selectionKind === 'changes' ? get().changesSelectedHunks : get().selectedHunks;
    if (!selection || !diff || hunkIds.length === 0) {
      get().toast('warning', 'Select at least one hunk.');
      return;
    }
    const method =
      mode === 'stage'
        ? GIT_METHODS.stageHunks
        : mode === 'unstage'
          ? GIT_METHODS.unstageHunks
          : GIT_METHODS.discardHunks;
    if (mode === 'discard') {
      const confirmed = await bridge.request<boolean>(GIT_METHODS.confirm, {
        title: 'Discard the selected hunks?',
        detail: 'You can undo this right afterwards.',
        command: 'git apply --reverse (selected hunks)',
        confirmLabel: 'Discard',
      });
      if (!confirmed) return;
    }
    const result = await get().runAction(
      method,
      { path: selection.path, origPath: selection.origPath, hunkIds },
      mode === 'discard' ? 'Discarded the selected hunks.' : undefined,
    );
    // The picked hunks are gone; start over with the rest selected.
    if (result.ok) set({ changesSelectedHunks: get().changesDiff?.hunks.map((hunk) => hunk.id) ?? [] });
  },

  async commit(push) {
    const { amend, signoff, author, runHooks, busy } = get();
    if (busy) return;
    const message = typedMessage(get());
    if (!message.trim() && !amend) {
      get().toast('warning', 'Enter a commit message.');
      return;
    }
    const result = await get().runAction(
      GIT_METHODS.commit,
      {
        message,
        amend,
        signoff,
        push,
        ...(author.trim() ? { author: author.trim() } : {}),
        ...(!runHooks ? { noVerify: true } : {}),
      },
      push ? 'Committed and pushed.' : 'Committed.',
    );
    if (result.committed) {
      const template = get().repo?.commitTemplate ?? '';
      set({
        message: remainingMessage(get().message, message, template),
        ...(amend ? { amend: false } : {}),
      });
    }
  },

  async commitSelected(entries) {
    if (entries.length === 0) return;
    const partly = entries.filter(
      ({ index, worktree, status }) => index !== '.' && worktree !== '.' && status !== 'untracked',
    );
    if (partly.length > 0) {
      const confirmed = await bridge.request<boolean>(GIT_METHODS.confirm, {
        title: 'Commit unstaged changes too?',
        detail: `Only partly staged: ${partly.map(({ path }) => fileName(path)).join(', ')}`,
        confirmLabel: 'Commit',
      });
      if (!confirmed) return;
    }
    let message = typedMessage(get());
    if (!message.trim()) {
      const input = await get().input('Commit message', '');
      if (!input || !input.trim()) return;
      message = input;
      // A failing hook must not cost the text.
      set({ message });
    }
    const { signoff, author, runHooks } = get();
    const result = await get().runAction(
      GIT_METHODS.commit,
      {
        message,
        signoff,
        paths: entries.map((entry) => ({ path: entry.path, origPath: entry.origPath })),
        ...(author.trim() ? { author: author.trim() } : {}),
        ...(!runHooks ? { noVerify: true } : {}),
      },
      `Committed ${entries.length} ${entries.length === 1 ? 'file' : 'files'}.`,
    );
    if (result.committed) {
      const template = get().repo?.commitTemplate ?? '';
      set({ message: remainingMessage(get().message, message, template) });
    }
  },

  async checkout(ref) {
    await get().runAction(GIT_METHODS.checkout, { ref }, `Checked out ${ref}.`);
  },
  async checkoutRebase(ref) {
    const previous = get().repo?.branch;
    if (!previous) {
      get().toast('warning', 'Check out a branch first.');
      return;
    }
    const checkedOut = await get().runAction(GIT_METHODS.checkout, { ref }, `Checked out ${ref}.`);
    if (!checkedOut.ok) return;
    await get().runAction(GIT_METHODS.rebase, { ref: previous }, `Rebased ${ref} onto ${previous}.`);
  },
  async createBranch(startPoint) {
    await askAndRun(get, 'New branch name', '', async (name) =>
      name
        ? get().runAction(
            GIT_METHODS.createBranch,
            { name, startPoint, checkout: true },
            `Created branch ${name}.`,
          )
        : undefined,
    );
  },
  async deleteBranch(name, remote, force) {
    await get().runAction(
      GIT_METHODS.deleteBranch,
      remote
        ? { name, remote: remote.remote, remoteBranch: remote.remoteBranch }
        : { name, ...(force ? { force: true } : {}) },
      `Deleted ${remote ? 'remote ' : ''}branch ${name}.`,
    );
  },
  async deleteBranches(names, force) {
    if (names.length === 0) return;
    await get().runAction(
      GIT_METHODS.deleteBranches,
      { names, ...(force ? { force: true } : {}) },
      `Deleted ${names.length} ${names.length === 1 ? 'branch' : 'branches'}.`,
    );
  },
  async renameBranch(from) {
    await askAndRun(
      get,
      'Rename branch',
      from,
      async (to) =>
        to && to !== from
          ? get().runAction(GIT_METHODS.renameBranch, { from, to }, `Renamed branch to ${to}.`)
          : undefined,
      from,
    );
  },
  async merge(ref) {
    await get().runAction(GIT_METHODS.merge, { ref }, `Merged ${ref}.`);
  },
  async rebase(ref) {
    await get().runAction(GIT_METHODS.rebase, { ref }, `Rebased onto ${ref}.`);
  },
  async checkoutRevision(sha) {
    await get().runAction(GIT_METHODS.checkout, { ref: sha }, `Checked out ${shortSha(sha)} (detached).`);
  },
  async cherryPick(sha) {
    await get().runAction(GIT_METHODS.cherryPick, { sha }, `Cherry-picked ${shortSha(sha)}.`);
  },
  async cherryPickMany(shas) {
    if (shas.length === 0) return;
    await get().runAction(
      GIT_METHODS.cherryPickMany,
      { shas },
      `Cherry-picked ${shas.length} ${shas.length === 1 ? 'commit' : 'commits'}.`,
    );
  },
  async cherryPickFile(sha, path, origPath) {
    await get().runAction(
      GIT_METHODS.cherryPickFile,
      { sha, path, origPath },
      `Applied changes to ${fileName(path)} from ${shortSha(sha)}.`,
    );
  },
  async revertCommit(sha) {
    await get().runAction(GIT_METHODS.revertCommit, { sha }, `Reverted ${shortSha(sha)}.`);
  },
  async revertMany(shas) {
    if (shas.length === 0) return;
    await get().runAction(
      GIT_METHODS.revertMany,
      { shas },
      `Reverted ${shas.length} ${shas.length === 1 ? 'commit' : 'commits'}.`,
    );
  },
  async revertFile(sha, path, origPath) {
    await get().runAction(
      GIT_METHODS.revertFile,
      { sha, path, origPath },
      `Reverted changes to ${fileName(path)}.`,
    );
  },
  async rewordCommit(sha, currentMessage, body) {
    await askAndRun(
      get,
      'Commit message',
      currentMessage,
      async (subject) => {
        if (!subject || subject === currentMessage) return undefined;
        // The dialog edits the subject line; a commit body stays untouched.
        const message = body?.trim() ? `${subject}\n\n${body}` : subject;
        return get().runAction(GIT_METHODS.rewordCommit, { sha, message }, 'Commit message updated.');
      },
      sha,
    );
  },
  async fixupCommit(sha, target) {
    await get().runAction(
      GIT_METHODS.fixupCommit,
      { sha, target },
      `Fixed up ${shortSha(sha)} into ${shortSha(target)}.`,
    );
  },
  async squashCommits(shas, suggestedMessage) {
    if (shas.length < 2) {
      get().toast('warning', 'Select at least two commits to squash.');
      return;
    }
    await askAndRun(
      get,
      'Squash commit message',
      suggestedMessage,
      async (message) =>
        message.trim()
          ? get().runAction(GIT_METHODS.squashCommits, { shas, message }, 'Commits squashed.')
          : undefined,
      shas.join(),
    );
  },
  async dropCommits(shas) {
    if (shas.length === 0) return;
    await get().runAction(
      GIT_METHODS.dropCommits,
      { shas },
      `Dropped ${shas.length} ${shas.length === 1 ? 'commit' : 'commits'}.`,
    );
  },
  async openRebase(params) {
    try {
      const plan = await bridge.request<GitRebasePlan>(GIT_METHODS.rebasePlan, params);
      if (plan.commits.length > 0) set({ rebasePlan: plan });
      else get().toast('warning', 'There are no local commits to rebase from here.');
    } catch (error) {
      get().toast('error', 'Could not load the rebase plan.', errorDetail(error));
    }
  },
  closeRebase() {
    set({ rebasePlan: null });
  },
  async interactiveRebase(params) {
    const result = await get().runAction(GIT_METHODS.interactiveRebase, params, 'Rebase finished.');
    // Keep the edited plan unless it ran; one that stopped on a conflict has started.
    if (result.ok || get().repo?.operation === 'rebase') get().closeRebase();
  },
  async continueOperation() {
    const operation = get().repo?.operation ?? 'operation';
    await get().runAction(GIT_METHODS.continueOperation, {}, `${operation} continued.`);
  },
  async skipOperation() {
    await get().runAction(GIT_METHODS.skipOperation, {}, 'Commit skipped.');
  },
  async reset(sha, mode) {
    await get().runAction(GIT_METHODS.reset, { sha, mode }, `Reset (${mode}) to ${shortSha(sha)}.`);
  },
  async createTag(sha) {
    await askAndRun(get, 'New tag name', '', async (name) =>
      name
        ? askAndRun(get, 'Tag message (leave empty for a lightweight tag)', '', (message) =>
            get().runAction(
              GIT_METHODS.createTag,
              { name, sha, ...(message.trim() ? { message: message.trim() } : {}) },
              `Created tag ${name}.`,
            ),
          )
        : undefined,
    );
  },
  async deleteTag(name) {
    await get().runAction(GIT_METHODS.deleteTag, { name }, `Deleted tag ${name}.`);
  },
  async stashPush(includeUntracked) {
    await askAndRun(get, 'Stash message', '', (message) =>
      get().runAction(
        GIT_METHODS.stash,
        { action: 'push', message: message || undefined, includeUntracked: includeUntracked || undefined },
        'Changes stashed.',
      ),
    );
  },
  async stashAction(action, entry) {
    if (!entry) return;
    const label =
      action === 'pop'
        ? 'Applied and dropped stash.'
        : action === 'apply'
          ? 'Applied stash.'
          : 'Dropped stash.';
    await get().runAction(GIT_METHODS.stash, { action, sha: entry.sha }, label);
  },
  async addWorktree(branchName) {
    const add = async (branch: string): Promise<GitActionResult> => {
      const exists = get().repo?.refs.some((ref) => ref.kind === 'local' && ref.name === branch);
      const folder = await bridge.request<string | null>(GIT_METHODS.pickFolder, {
        title: 'Choose a folder for the worktree',
      });
      if (!folder) return { ok: false, message: 'Cancelled.' };
      return get().runAction(
        GIT_METHODS.worktreeAdd,
        { path: folder, branch, create: !exists },
        `Worktree ready at ${folder}.`,
      );
    };
    if (branchName) await add(branchName);
    else {
      await askAndRun(get, 'Branch name for the new worktree', '', async (name) =>
        name.trim() ? add(name.trim()) : undefined,
      );
    }
  },
  async removeWorktree(path) {
    await get().runAction(GIT_METHODS.worktreeRemove, { path }, 'Worktree removed.');
  },
  async createPatch(params, mode) {
    try {
      const patch = await bridge.request<string>(GIT_METHODS.createPatch, params);
      if (!patch.trim()) {
        get().toast('warning', 'There are no changes to include in the patch.');
        return;
      }
      if (mode === 'copy') {
        await get().copy(patch, 'Patch copied to clipboard.');
        return;
      }
      const name =
        params.scope === 'commit'
          ? `${shortSha(params.sha ?? 'commit')}.patch`
          : params.scope === 'staged'
            ? 'staged-changes.patch'
            : 'local-changes.patch';
      const saved = await bridge.request<GitSaveFileResult>(GIT_METHODS.saveFile, {
        suggestedName: name,
        content: patch,
      });
      if (saved.ok && saved.path) get().toast('success', `Saved patch to ${saved.path}.`);
    } catch (error) {
      get().toast('error', 'Could not create the patch.', errorDetail(error));
    }
  },
  async applyPatch() {
    set({ busy: GIT_METHODS.applyPatch });
    try {
      const result = await bridge.request<GitApplyPatchResult>(GIT_METHODS.applyPatch);
      if (result.cancelled) return;
      if (!result.ok) {
        if (result.message !== 'Cancelled.') {
          get().toast('error', result.message ?? 'Could not apply the patch.', result.stderr);
        }
        return;
      }
      get().toast('success', 'Patch applied.');
      await get().refreshAll();
    } catch (error) {
      get().toast('error', 'Could not apply the patch.', errorDetail(error));
    } finally {
      set({ busy: null });
    }
  },
  async addRemote() {
    await askAndRun(get, 'Remote name', 'origin', async (input) => {
      const name = input.trim();
      if (!name) return undefined;
      return askAndRun(get, `URL for remote “${name}”`, '', async (url) =>
        url.trim()
          ? get().runAction(GIT_METHODS.addRemote, { name, url: url.trim() }, `Added remote ${name}.`)
          : undefined,
      );
    });
  },
  async openInEditor(path, sha, revision) {
    await bridge.request(GIT_METHODS.openFile, {
      path,
      ...(sha ? { sha } : {}),
      ...(revision ? { revision: true } : {}),
    });
  },
  async copy(text, message) {
    await bridge.request(GIT_METHODS.copy, { text });
    get().toast('success', message ?? 'Copied to clipboard.');
  },
  async input(prompt, value) {
    return bridge.request<string | null>(GIT_METHODS.input, { prompt, value });
  },
}));

/**
 * A branch filter can outlive its branch (deleted, renamed or pruned): fall back
 * to the current branch, or HEAD, instead of asking git for a dead ref.
 */
function resolveLogFilter(filter: GitLogFilter, repo: GitRepoState | null): GitLogFilter {
  // "Unpushed" and "All branches" are mutually exclusive modes.
  const normalized = filter.all && filter.unpushed ? { ...filter, unpushed: false } : filter;
  if (!normalized.branch || !repo) return normalized;
  if (normalized.branch === repo.branch) return normalized;
  if (repo.refs.some((ref) => ref.name === normalized.branch)) return normalized;
  return { ...normalized, branch: fallbackBranch(repo, normalized.branch) };
}

function fallbackBranch(repo: GitRepoState | null, stale: string): string | null {
  const branch = repo?.branch ?? null;
  if (!branch || branch === stale) return null;
  if (!repo?.refs.some((ref) => ref.name === branch)) return null;
  return branch;
}

function isMissingRevisionError(error: unknown): boolean {
  const text = `${error instanceof Error ? error.message : String(error)}\n${errorDetail(error) ?? ''}`;
  return /unknown revision or path not in the working tree|ambiguous argument|bad revision|unknown revision/i.test(
    text,
  );
}

function tabDiffSelection(state: GitUiState): { path: string; origPath?: string } | null {
  const tab = state.tabs.find((item) => item.id === state.activeTab);
  if (!tab || tab.kind !== 'diff') return null;
  return { path: tab.path, origPath: tab.origPath };
}

function selectedFile(
  state: GitUiState,
  kind: 'changes' | 'tab',
): { path: string; origPath?: string } | null {
  if (kind === 'changes') {
    const changes = state.changesSelection;
    return changes ? { path: changes.entry.path, origPath: changes.entry.origPath } : null;
  }
  return tabDiffSelection(state);
}

function lineHunkSelections(lines: Record<string, number[]>): Array<{ hunkId: string; lines: number[] }> {
  return Object.entries(lines)
    .filter(([, indexes]) => indexes.length > 0)
    .map(([hunkId, indexes]) => ({ hunkId, lines: indexes }));
}

/** Answers to prompts whose action did not finish, by prompt and target. */
const unusedAnswers = new Map<string, string>();

/** Asks for text and runs an action with it. If the action fails, the next prompt starts with that text. */
async function askAndRun(
  get: () => GitUiState,
  prompt: string,
  value: string,
  run: (text: string) => Promise<GitActionResult | undefined>,
  target = '',
): Promise<GitActionResult> {
  const key = `${prompt}\n${target}`;
  const text = await get().input(prompt, unusedAnswers.get(key) ?? value);
  if (text === null) return { ok: false, message: 'Cancelled.' };
  const result = await run(text);
  if (result && !result.ok) unusedAnswers.set(key, text);
  else unusedAnswers.delete(key);
  return result ?? { ok: true };
}

/** A file is in the staged group when its index moved, in the worktree group otherwise. */
export function entryInScope(entry: GitStatusEntry, scope: 'worktree' | 'staged'): boolean {
  // A conflict has entries in the index, but nothing of it is staged.
  if (entry.conflicted) return scope === 'worktree';
  return scope === 'staged' ? entry.index !== '.' : entry.worktree !== '.' || entry.status === 'untracked';
}

/** The tab of a comparison; its id follows what it shows, so opening it twice finds the first. */
function compareTab(params: CompareParams): GitTab {
  const workingTree = Boolean(params.workingTree);
  const reverse = workingTree && Boolean(params.reverse);
  const mergeBase = !workingTree && Boolean(params.mergeBase);
  const right = workingTree ? 'working tree' : (params.head ?? 'HEAD');
  const [left, shown] = reverse ? [right, params.base] : [params.base, right];
  if (params.review) {
    return {
      id: `compare:review:${params.review.url}`,
      kind: 'compare',
      title: `${params.review.label} Changes`,
      closable: true,
      base: params.base,
      head: params.head ?? 'HEAD',
      mergeBase: true,
      review: params.review,
    };
  }
  return {
    id: `compare:${left}:${shown}${mergeBase ? ':since' : ''}`,
    kind: 'compare',
    title: `Compare ${short(left)} ${mergeBase ? '…' : '↔'} ${short(shown)}`,
    closable: true,
    base: params.base,
    ...(workingTree ? { workingTree, ...(reverse ? { reverse } : {}) } : { head: params.head ?? 'HEAD' }),
    ...(mergeBase ? { mergeBase } : {}),
  };
}

/** A commit hash shortened as everywhere else; names stay whole. */
function short(revision: string): string {
  return /^[0-9a-f]{40}$/i.test(revision) ? shortSha(revision) : revision;
}

function remotesOf(state: GitRepoState): string {
  return state.remotes.map((remote) => `${remote.name} ${remote.url}`).join('\n');
}

/**
 * Activates `tab`, adding it to the strip first when the window does not carry
 * it yet. Tab ids are derived from what the tab shows, so a repeat finds it.
 */
function ensureTab(
  set: (partial: Partial<GitUiState> | ((state: GitUiState) => Partial<GitUiState>)) => void,
  get: () => GitUiState,
  tab: GitTab,
): void {
  if (!get().tabs.some((item) => item.id === tab.id)) {
    set((state) => ({ tabs: [...state.tabs, tab] }));
  }
  set({ activeTab: tab.id });
}

/** Loads the selected file's diff. A reload keeps the diff on screen and what was picked in it. */
async function loadChangesDiff(
  get: () => GitUiState,
  set: (partial: Partial<GitUiState>) => void,
  onlyIfChanged = false,
): Promise<void> {
  const selection = get().changesSelection;
  if (!selection) return;
  const key = `${selection.scope}:${selection.entry.path}`;
  const generation = get().revision;
  if (onlyIfChanged && slotRead('changes', key, generation) === 'fresh') return;
  const requestId = ++changesRequestSeq;
  try {
    const diff = await bridge.request<FileDiff | null>(GIT_METHODS.fileDiff, {
      path: selection.entry.path,
      origPath: selection.entry.origPath,
      scope: selection.scope,
    });
    if (requestId !== changesRequestSeq) return;
    slotReads.set('changes', { key, generation });
    const { changesDiff, changesLoading, changesSelectedHunks, lineSelection } = get();
    if (!changesLoading && sameDiff(changesDiff, diff)) return;
    const picked = carrySelection(changesDiff, diff, { hunks: changesSelectedHunks, lines: lineSelection });
    set({
      changesDiff: diff,
      changesLoading: false,
      changesSelectedHunks: picked.hunks,
      lineSelection: picked.lines,
    });
  } catch (error) {
    // A failed reload keeps the old diff; the host refuses to apply an out-of-date one.
    if (requestId !== changesRequestSeq || !get().changesLoading) return;
    set({ changesLoading: false });
    get().toast('error', 'Could not load the file diff.', errorDetail(error));
  }
}

/**
 * Reloads the diff on screen after a state event. Editing a file that is already
 * modified leaves the file list as it was, so the event itself is the only sign.
 */
function followOpenDiff(get: () => GitUiState, set: (partial: Partial<GitUiState>) => void): void {
  const { activeTab, tabs } = get();
  if (activeTab === 'changes') void loadChangesDiff(get, set);
  const tab = tabs.find((item) => item.id === activeTab);
  if (tab?.kind === 'diff' && tab.scope !== 'commit') void loadDiffForTab(get, set, tab.id, true);
}

async function loadDiffForTab(
  get: () => GitUiState,
  set: (partial: Partial<GitUiState>) => void,
  id: string,
  reload = false,
): Promise<void> {
  const tab = get().tabs.find((item) => item.id === id);
  if (!tab || tab.kind !== 'diff') return;
  // A commit's diff never changes; the others follow the working tree.
  const generation = tab.scope === 'commit' ? 0 : get().revision;
  const read = slotRead('diff', id, generation);
  if (read === 'fresh' && !reload) return;
  const requestId = ++diffRequestSeq;
  if (read === 'other' && !reload) {
    slotReads.delete('diff');
    set({ diffLoading: true, diffError: null });
  }
  const isCurrent = () => requestId === diffRequestSeq && get().activeTab === id;
  try {
    const diff = await bridge.request<FileDiff | null>(GIT_METHODS.fileDiff, {
      path: tab.path,
      origPath: tab.origPath,
      scope: tab.scope,
      sha: tab.sha,
      parent: tab.parent,
      base: tab.base,
      head: tab.head,
      workingTree: tab.workingTree,
    });
    if (!isCurrent()) return;
    slotReads.set('diff', { key: id, generation });
    if (!get().diffLoading && sameDiff(get().diff, diff)) return;
    set({
      diff,
      diffLoading: false,
      diffError: null,
      selectedHunks: diff?.hunks.map((hunk) => hunk.id) ?? [],
    });
  } catch (error) {
    if (isCurrent() && get().diffLoading) set({ diffLoading: false, diffError: errorDetail(error) });
  }
}

function focusTab(get: () => GitUiState, set: (partial: Partial<GitUiState>) => void, id: string): void {
  const leavingLog = get().activeTab === 'log' && id !== 'log';
  set({ activeTab: id, ...(leavingLog ? { preview: null, previewDiff: null, previewError: null } : {}) });
  loadTabData(get, set, id);
}

function loadTabData(get: () => GitUiState, set: (partial: Partial<GitUiState>) => void, id: string): void {
  const tab = get().tabs.find((item) => item.id === id);
  if (!tab) return;
  if (tab.kind === 'changes') {
    void loadChangesDiff(get, set, true);
  } else if (tab.kind === 'diff') {
    void loadDiffForTab(get, set, id);
  } else if (tab.kind === 'blame') {
    void loadBlameForTab(get, set, tab);
  } else if (tab.kind === 'history') {
    void loadHistoryForTab(get, set, tab);
  } else if (tab.kind === 'insights') {
    if (slotRead('insights', 'insights', historyGeneration) === 'stale') void get().loadInsights();
  } else if (tab.kind === 'reflog') {
    if (slotRead('reflog', 'reflog', historyGeneration) === 'stale') void get().loadReflog();
  } else if (tab.kind === 'console') {
    void get().loadConsole();
  }
}

async function loadBlameForTab(
  get: () => GitUiState,
  set: (partial: Partial<GitUiState>) => void,
  tab: Extract<GitTab, { kind: 'blame' }>,
): Promise<void> {
  // Uncommitted lines are blamed too, so any change to the working tree counts.
  const generation = get().revision;
  const read = slotRead('blame', tab.id, generation);
  if (read === 'fresh') return;
  // Clear the previous file's data so its rows never appear under this tab's header.
  if (read === 'other') {
    slotReads.delete('blame');
    set({ blame: null, blameLoading: true });
  }
  try {
    const blame = await bridge.request<GitBlameResult>(GIT_METHODS.blame, { path: tab.path });
    if (get().activeTab !== tab.id) return;
    set({ blame, blameLoading: false });
    slotReads.set('blame', { key: tab.id, generation });
  } catch (error) {
    if (get().activeTab !== tab.id) return;
    slotReads.delete('blame');
    set({ blame: null, blameLoading: false });
    get().toast('error', 'Could not load blame.', errorDetail(error));
  }
}

async function loadHistoryForTab(
  get: () => GitUiState,
  set: (partial: Partial<GitUiState>) => void,
  tab: Extract<GitTab, { kind: 'history' }>,
): Promise<void> {
  const generation = historyGeneration;
  const read = slotRead('history', tab.id, generation);
  if (read === 'fresh') return;
  if (read === 'other') {
    slotReads.delete('history');
    set({ history: null, historyLoading: true });
  }
  try {
    const result = await bridge.request<{ entries: GitFileHistoryEntry[] }>(GIT_METHODS.fileHistory, {
      path: tab.path,
    });
    if (get().activeTab !== tab.id) return;
    set({ history: result.entries, historyLoading: false });
    slotReads.set('history', { key: tab.id, generation });
  } catch (error) {
    if (get().activeTab !== tab.id) return;
    slotReads.delete('history');
    set({ history: null, historyLoading: false });
    get().toast('error', 'Could not load file history.', errorDetail(error));
  }
}
