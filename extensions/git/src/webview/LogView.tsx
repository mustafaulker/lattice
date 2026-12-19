import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
} from 'react';
import type { GitCommit, GitCommitFile, GitRebasePlan, GitRefLabel } from '@lattice/protocol';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Button,
  Checkbox,
  ContextMenu,
  EmptyState,
  Icon,
  IconButton,
  SearchInput,
  SplitPane,
  TextInput,
  useDelayedFlag,
  useEscapeKey,
  usePersistentState,
  uiMetrics,
  type MenuEntry,
} from '@lattice/ui/core';
import { layoutGraph } from '@lattice/protocol';
import { useGit, type GitLogFilter } from './store';
import { CommitGraph, graphWidth } from './CommitGraph';
import { DiffView } from './DiffView';
import { RefsPane } from './RefsPane';
import { RebaseDialog } from './RebaseDialog';
import { useMultiSelect } from './selection';
import { absoluteTime, dirPrefix, displayTime, fileName, shortSha, statusFromDiff } from './format';

const SIGNATURE_LABELS: Record<string, string> = {
  G: 'good signature',
  B: 'bad signature',
  U: 'unknown validity',
  X: 'expired signature',
  Y: 'expired key',
  R: 'revoked key',
  E: 'missing key',
};

interface SearchOptions {
  regex: boolean;
  matchCase: boolean;
}

/** Client-side commit text filter: plain substring by default, RegExp on request. */
function commitMatcher(raw: string, options: SearchOptions): ((commit: GitCommit) => boolean) | null {
  if (!raw) return null;
  if (options.regex) {
    try {
      const expression = new RegExp(raw, options.matchCase ? '' : 'i');
      return (commit) =>
        expression.test(commit.subject) ||
        expression.test(commit.author) ||
        expression.test(commit.email) ||
        expression.test(commit.sha) ||
        expression.test(commit.body) ||
        commit.refs.some((ref) => expression.test(ref.name));
    } catch {
      // An unfinished pattern like "fix(" falls back to plain text while typing.
    }
  }
  const needle = options.matchCase ? raw : raw.toLowerCase();
  return (commit) =>
    [
      commit.subject,
      commit.author,
      commit.email,
      commit.sha,
      commit.body,
      ...commit.refs.map((ref) => ref.name),
    ].some((field) => (options.matchCase ? field : field.toLowerCase()).includes(needle));
}

function extraFilterCount(filter: GitLogFilter): number {
  return (
    [filter.author, filter.since, filter.until, filter.path].filter((value) => value.trim()).length +
    Number(filter.firstParent) +
    Number(filter.noMerges) +
    Number(filter.sort !== 'topo')
  );
}

export function LogView() {
  const repo = useGit((state) => state.repo)!;
  const log = useGit((state) => state.log);
  const filter = useGit((state) => state.logFilter);
  const loading = useGit((state) => state.logLoading);
  const hasMore = useGit((state) => state.hasMore);
  const selectedSha = useGit((state) => state.selectedSha);
  const changesCount = useGit((state) => state.repo?.entries.length ?? 0);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [searchOptions, setSearchOptions] = usePersistentState<SearchOptions>(
    'lattice.git.logSearchOptions',
    {
      regex: false,
      matchCase: false,
    },
  );
  const [filtersOpen, setFiltersOpen] = usePersistentState<boolean>('lattice.git.logFiltersOpen', false);
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null);
  const [rebasePlan, setRebasePlan] = useState<GitRebasePlan | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const multi = useMultiSelect();

  const currentSha = repo.refs.find((ref) => ref.isCurrent)?.sha;
  const myEmail = repo.user?.email.trim().toLowerCase() ?? '';
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search), 150);
    return () => clearTimeout(timer);
  }, [search]);

  const visible = useMemo(() => {
    const matcher = commitMatcher(query.trim(), searchOptions);
    if (!matcher) return log;
    return log.filter(matcher);
  }, [log, query, searchOptions]);

  const ordered = useMemo(() => visible.map((commit) => commit.sha), [visible]);
  const indexBySha = useMemo(() => new Map(ordered.map((sha, index) => [sha, index])), [ordered]);
  const layout = useMemo(() => layoutGraph(visible), [visible]);
  const rowBySha = useMemo(() => new Map(layout.rows.map((row) => [row.sha, row])), [layout]);
  const laneWidth = graphWidth(layout.maxLane);
  const selected = log.find((commit) => commit.sha === selectedSha) ?? null;
  const preview = useGit((state) => state.preview);
  const previewDiff = useGit((state) => state.previewDiff);
  const previewLoading = useGit((state) => state.previewLoading);
  const previewError = useGit((state) => state.previewError);
  const filterBadge = extraFilterCount(filter);

  useEscapeKey(Boolean(preview), () => useGit.getState().closePreview());

  // Selected hashes can disappear when the visible list changes; drop stale picks.
  useEffect(() => {
    if (multi.count === 0) return;
    const visibleSet = new Set(ordered);
    if ([...multi.selected].some((sha) => !visibleSet.has(sha))) multi.clear();
  }, [ordered, multi]);

  const density = useGit((state) => state.config.ui.density);
  const showSpinner = useDelayedFlag(loading);
  // Subscribed so toggling relative dates repaints the rows, which format from the module.
  useGit((state) => state.config.ui.relativeDates);
  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => uiMetrics().rowTall,
    overscan: 20,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [density, virtualizer]);

  const copyHashes = (shas: string[]) => {
    if (shas.length === 0) return;
    void useGit
      .getState()
      .copy(
        shas.join('\n'),
        shas.length === 1 ? 'Copied commit hash.' : `Copied ${shas.length} commit hashes.`,
      );
  };

  const openRebase = async (commit: GitCommit) => {
    const state = useGit.getState();
    const plan = await state.rebasePlan(commit.parents[0] ? { base: commit.parents[0] } : { root: true });
    if (!plan) return;
    if (plan.commits.length === 0) {
      state.toast('warning', 'There are no local commits to rebase from here.');
      return;
    }
    setRebasePlan(plan);
  };

  const goToCommit = async () => {
    const value = await useGit.getState().input('Go to commit (hash, branch or tag)', '');
    if (!value?.trim()) return;
    multi.clear();
    await useGit.getState().goToRevision(value);
  };

  const requestCopy = (text: string) => void useGit.getState().copy(text);

  const commitEntries = (commit: GitCommit): MenuEntry[] => [
    {
      label: 'Copy Commit Hash',
      icon: 'copy',
      onSelect: () => requestCopy(commit.sha),
    },
    {
      label: 'Create Branch Here…',
      icon: 'branch-plus',
      onSelect: () => void useGit.getState().createBranch(commit.sha),
    },
    { label: 'Create Tag Here…', icon: 'tag', onSelect: () => void useGit.getState().createTag(commit.sha) },
    {
      label: 'Edit Commit Message…',
      icon: 'edit',
      onSelect: () => void useGit.getState().rewordCommit(commit.sha, commit.subject, commit.body),
    },
    { separator: true },
    {
      label: 'Checkout Revision (detached)',
      icon: 'git-commit',
      onSelect: () => void useGit.getState().checkoutRevision(commit.sha),
    },
    {
      label: 'Cherry-pick',
      icon: 'copy',
      onSelect: () => void useGit.getState().cherryPick(commit.sha),
    },
    {
      label: 'Revert Commit',
      icon: 'discard',
      onSelect: () => void useGit.getState().revertCommit(commit.sha),
    },
    { separator: true },
    {
      label: 'Fixup into Parent',
      icon: 'layers',
      disabled: commit.parents.length === 0,
      onSelect: () => commit.parents[0] && void useGit.getState().fixupCommit(commit.sha, commit.parents[0]),
    },
    {
      label: 'Interactive Rebase from Here…',
      icon: 'git-merge',
      onSelect: () => void openRebase(commit),
    },
    { separator: true },
    {
      label: `Merge into ${repo.branch ?? 'current'}`,
      icon: 'git-merge',
      onSelect: () => void useGit.getState().merge(commit.sha),
    },
    {
      label: `Rebase ${repo.branch ?? 'current'} onto This`,
      icon: 'git-merge',
      onSelect: () => void useGit.getState().rebase(commit.sha),
    },
    {
      label: 'Compare with Current Branch',
      icon: 'columns',
      onSelect: () => useGit.getState().openCompare({ base: commit.sha, head: repo.branch ?? 'HEAD' }),
    },
    {
      label: `Show Commits by ${commit.author}`,
      icon: 'user',
      onSelect: () =>
        void useGit.getState().loadLog({ all: true, branch: null, unpushed: false, author: commit.author }),
    },
    { separator: true },
    {
      label: 'Create Patch (Copy)',
      icon: 'copy',
      onSelect: () => void useGit.getState().createPatch({ scope: 'commit', sha: commit.sha }, 'copy'),
    },
    {
      label: 'Save Patch…',
      icon: 'save',
      onSelect: () => void useGit.getState().createPatch({ scope: 'commit', sha: commit.sha }, 'save'),
    },
    { separator: true },
    {
      label: 'Undo This Commit (soft)',
      icon: 'discard',
      disabled: commit.sha !== repo.head || commit.parents.length === 0,
      onSelect: () => commit.parents[0] && void useGit.getState().reset(commit.parents[0], 'soft'),
    },
    {
      label: 'Reset --soft to Here',
      icon: 'discard',
      onSelect: () => void useGit.getState().reset(commit.sha, 'soft'),
    },
    {
      label: 'Reset --mixed to Here',
      icon: 'discard',
      onSelect: () => void useGit.getState().reset(commit.sha, 'mixed'),
    },
    {
      label: 'Reset --keep to Here',
      icon: 'discard',
      onSelect: () => void useGit.getState().reset(commit.sha, 'keep'),
    },
    {
      label: 'Reset --hard to Here',
      icon: 'discard',
      danger: true,
      onSelect: () => void useGit.getState().reset(commit.sha, 'hard'),
    },
  ];

  const multiEntries = (shas: string[]): MenuEntry[] => {
    const commits = shas
      .map((sha) => log.find((commit) => commit.sha === sha))
      .filter((commit): commit is GitCommit => Boolean(commit));
    const entries: MenuEntry[] = [
      { label: `Copy ${shas.length} Commit Hashes`, icon: 'copy', onSelect: () => copyHashes(shas) },
      { separator: true },
      {
        label: `Cherry-pick ${shas.length} Commits`,
        icon: 'copy',
        // Visible order is newest first; git applies cherry-picks in the order given.
        onSelect: () => void useGit.getState().cherryPickMany([...shas].reverse()),
      },
      {
        label: `Revert ${shas.length} Commits`,
        icon: 'discard',
        onSelect: () => void useGit.getState().revertMany(shas),
      },
      {
        label: `Squash ${shas.length} Commits…`,
        icon: 'layers',
        disabled: shas.length < 2,
        onSelect: () =>
          void useGit.getState().squashCommits(
            commits.map((commit) => commit.sha),
            commits.at(-1)?.subject ?? 'Squashed commit',
          ),
      },
      {
        label: `Drop ${shas.length} Commits…`,
        icon: 'trash',
        danger: true,
        onSelect: () => void useGit.getState().dropCommits(shas),
      },
    ];
    if (commits.length === 2) {
      // `commits` keeps the visible order, so the first one is the newer commit.
      const [newer, older] = commits;
      entries.push({
        label: `Fixup ${shortSha(newer!.sha)} into ${shortSha(older!.sha)}`,
        icon: 'layers',
        onSelect: () => void useGit.getState().fixupCommit(newer!.sha, older!.sha),
      });
    }
    entries.push(
      { separator: true },
      { label: 'Clear Selection', icon: 'close', onSelect: () => multi.clear() },
    );
    return entries;
  };

  // Keyboard shortcuts for the commit list: arrows walk commits, Shift+arrows
  // extend the multi-selection, Left/Right jump to the parent or first child,
  // Cmd/Ctrl+A selects everything visible and Cmd/Ctrl+C copies the hashes.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (preview || rebasePlan) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.closest('input, textarea, select, [contenteditable="true"]') ||
          target.closest('.lat-menu') ||
          target.closest('.git-modal'))
      ) {
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      // Selected text (a toast message, commit details, a diff line) belongs to
      // the browser's own copy; only the clipboard shortcuts yield to it.
      const selection = window.getSelection();
      const hasSelectedText = !!selection && !selection.isCollapsed && selection.toString().length > 0;
      if (hasSelectedText && mod && (key === 'c' || key === 'x' || key === 'a')) return;
      if (mod && key === 'a') {
        if (ordered.length === 0) return;
        event.preventDefault();
        multi.selectAll(ordered);
        return;
      }
      if (mod && key === 'c') {
        const copies = multi.count > 0 ? multi.orderedSelected(ordered) : selectedSha ? [selectedSha] : [];
        if (copies.length === 0) return;
        event.preventDefault();
        copyHashes(copies);
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'Escape') {
        if (multi.count > 0) {
          event.preventDefault();
          multi.clear();
        }
        return;
      }
      const index = selectedSha ? (indexBySha.get(selectedSha) ?? -1) : -1;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (visible.length === 0) return;
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const nextIndex =
          index === -1
            ? step > 0
              ? 0
              : visible.length - 1
            : Math.min(visible.length - 1, Math.max(0, index + step));
        const nextSha = ordered[nextIndex]!;
        event.preventDefault();
        if (event.shiftKey) {
          multi.rangeTo(nextSha, ordered, selectedSha);
        } else {
          if (multi.count > 0) multi.clear();
          multi.setAnchor(nextSha);
        }
        virtualizer.scrollToIndex(nextIndex, { align: 'auto' });
        if (nextSha !== selectedSha) void useGit.getState().selectCommit(nextSha);
        return;
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        if (!selectedSha) return;
        const commit = log.find((item) => item.sha === selectedSha);
        if (!commit) return;
        const targetSha =
          event.key === 'ArrowLeft'
            ? commit.parents[0]
            : (
                visible.find((item) => item.parents[0] === selectedSha) ??
                visible.find((item) => item.parents.includes(selectedSha))
              )?.sha;
        if (!targetSha) return;
        const targetIndex = indexBySha.get(targetSha);
        if (targetIndex === undefined) {
          if (event.key === 'ArrowLeft') {
            useGit.getState().toast('info', `Parent ${shortSha(targetSha)} is outside the current filter.`);
          }
          return;
        }
        event.preventDefault();
        multi.clear();
        multi.setAnchor(targetSha);
        virtualizer.scrollToIndex(targetIndex, { align: 'auto' });
        void useGit.getState().selectCommit(targetSha);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    preview,
    rebasePlan,
    visible,
    ordered,
    indexBySha,
    selectedSha,
    multi,
    virtualizer,
    log,
    searchOptions,
  ]);

  const nothingToPush =
    filter.unpushed && !search.trim() && filterBadge === 0 && !filter.all && !!repo.upstream;
  const selectAllChecked = visible.length > 0 && multi.count === visible.length;

  return (
    <>
      <SplitPane
        initial={238}
        min={170}
        max={420}
        first={<RefsPane />}
        second={
          <div className="git-log-area">
            {preview ? (
              <div className="git-preview">
                <DiffView
                  diff={previewDiff}
                  loading={previewLoading}
                  error={previewError}
                  leading={
                    <button
                      type="button"
                      className="lat-btn"
                      title="Back to the commit list (Esc)"
                      onClick={() => useGit.getState().closePreview()}
                    >
                      <Icon name="chevron-left" size={12} /> Commits
                    </button>
                  }
                  actions={
                    <button
                      type="button"
                      className="lat-btn"
                      title="Open this diff in its own tab"
                      onClick={() =>
                        void useGit.getState().openDiffTab({
                          path: preview.path,
                          origPath: preview.origPath,
                          scope: 'commit',
                          sha: preview.sha,
                          parent: preview.parent,
                        })
                      }
                    >
                      <Icon name="external" size={12} /> Open tab
                    </button>
                  }
                  onOpenFile={() => void useGit.getState().openInEditor(preview.path, preview.sha)}
                  openFileTitle="Open the file in the editor (falls back to the commit's version when it is not in the working tree)"
                  onCopy={requestCopy}
                />
              </div>
            ) : (
              <div className="git-log-column">
                <div className="git-log-toolbar">
                  <SearchInput
                    value={search}
                    onChange={setSearch}
                    placeholder="Search commits, authors, hashes"
                  />
                  <button
                    type="button"
                    className={`lat-btn git-toggle ${searchOptions.regex ? 'active' : ''}`}
                    title="Treat the search text as a regular expression"
                    aria-pressed={searchOptions.regex}
                    onClick={() => setSearchOptions({ ...searchOptions, regex: !searchOptions.regex })}
                  >
                    .*
                  </button>
                  <button
                    type="button"
                    className={`lat-btn git-toggle ${searchOptions.matchCase ? 'active' : ''}`}
                    title="Match case in the search"
                    aria-pressed={searchOptions.matchCase}
                    onClick={() =>
                      setSearchOptions({ ...searchOptions, matchCase: !searchOptions.matchCase })
                    }
                  >
                    Aa
                  </button>
                  <IconButton
                    icon="filter"
                    label="Filter commits by author, date and path"
                    active={filtersOpen || filterBadge > 0}
                    onClick={() => setFiltersOpen(!filtersOpen)}
                  />
                  <span className="git-log-count">
                    {visible.length}
                    {hasMore ? '+' : ''} {filter.unpushed && repo.upstream ? 'unpushed' : 'commits'}
                    {filterBadge > 0 && ` · ${filterBadge} filter${filterBadge === 1 ? '' : 's'}`}
                  </span>
                  {showSpinner && <span className="lat-spinner small" />}
                  {multi.count > 0 && (
                    <span className="git-log-selection">
                      <span className="git-log-selected">{multi.count} selected</span>
                      <button
                        type="button"
                        className="lat-btn"
                        title="Copy the selected commit hashes, one per line"
                        onClick={() => copyHashes(multi.orderedSelected(ordered))}
                      >
                        <Icon name="copy" size={12} /> Copy Hashes
                      </button>
                      <IconButton icon="close" label="Clear selection" onClick={multi.clear} />
                    </span>
                  )}
                  <span className="grow" />
                  <IconButton
                    icon="git-commit"
                    label="Go to commit (hash, branch or tag)"
                    onClick={() => void goToCommit()}
                  />
                  <IconButton
                    icon="history"
                    label="Reflog: restore lost commits"
                    onClick={() => void useGit.getState().openReflog()}
                  />
                </div>
                {filtersOpen && (
                  <LogFilterBar
                    filter={filter}
                    onApply={(patch) => void useGit.getState().loadLog(patch)}
                    onClear={() =>
                      void useGit.getState().loadLog({
                        author: '',
                        since: '',
                        until: '',
                        path: '',
                        firstParent: false,
                        noMerges: false,
                        sort: 'topo',
                      })
                    }
                  />
                )}
                <div
                  className="git-log-wip"
                  onClick={() => useGit.getState().activateTab('changes')}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(event) => event.key === 'Enter' && useGit.getState().activateTab('changes')}
                >
                  <span className="git-log-check-cell" />
                  <span className="graph-space" style={{ width: laneWidth }} />
                  <span className="wip-dot" />
                  <span className="wip-title">Working Changes</span>
                  <span className="wip-branch">{repo.branch ?? 'detached'}</span>
                  <span className="wip-count">{changesCount} files</span>
                  <span className="grow" />
                  <span className="wip-hint">Open</span>
                </div>
                <div className="git-log-head">
                  <span className="git-log-check-cell">
                    <Checkbox
                      checked={selectAllChecked}
                      onChange={(checked) => (checked ? multi.selectAll(ordered) : multi.clear())}
                      label="Select all visible commits"
                    />
                  </span>
                  <span className="graph-space" style={{ width: laneWidth }} />
                  <span className="head-subject">Description</span>
                  <span className="head-sha">SHA</span>
                  <span className="head-author">Author</span>
                  <span className="head-date">Date</span>
                </div>
                <div className="git-log-scroll" ref={scrollRef}>
                  {visible.length === 0 && !loading ? (
                    nothingToPush ? (
                      <EmptyState
                        icon="arrow-up"
                        title="Nothing to push"
                        hint={`Every commit on ${repo.branch ?? 'this branch'} is already on ${repo.upstream}.`}
                        action={
                          <button
                            type="button"
                            className="lat-btn secondary"
                            title="Browse every commit on this branch"
                            onClick={() => void useGit.getState().loadLog({ unpushed: false })}
                          >
                            Show branch history
                          </button>
                        }
                      />
                    ) : (
                      <EmptyState
                        icon="git-branch"
                        title={search.trim() || filterBadge > 0 ? 'No matching commits' : 'No commits yet'}
                        hint={
                          search.trim() || filterBadge > 0
                            ? 'Try a different search term or clear the filters.'
                            : 'Create the first commit in the Changes tab.'
                        }
                      />
                    )
                  ) : (
                    <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
                      {virtualizer.getVirtualItems().map((virtualRow) => {
                        const commit = visible[virtualRow.index]!;
                        const row = rowBySha.get(commit.sha)!;
                        const checked = multi.isSelected(commit.sha);
                        const mine = !!myEmail && commit.email.toLowerCase() === myEmail;
                        return (
                          <div
                            key={commit.sha}
                            className={`git-log-row ${selectedSha === commit.sha ? 'selected' : ''} ${
                              currentSha === commit.sha ? 'current' : ''
                            } ${checked ? 'checked' : ''} ${mine ? 'mine' : ''}`}
                            style={{ transform: `translateY(${virtualRow.start}px)` }}
                            onMouseDown={(event) => {
                              // Shift-click selects rows, not the text under the cursor.
                              if (event.shiftKey) event.preventDefault();
                            }}
                            onClick={(event) => {
                              multi.clickRow(event, commit.sha, ordered);
                              void useGit.getState().selectCommit(commit.sha);
                            }}
                            onContextMenu={(event) => {
                              event.preventDefault();
                              if (multi.count > 0 && multi.isSelected(commit.sha)) {
                                setMenu({
                                  x: event.clientX,
                                  y: event.clientY,
                                  entries: multiEntries(multi.orderedSelected(ordered)),
                                });
                                return;
                              }
                              if (multi.count > 0) multi.clear();
                              void useGit.getState().selectCommit(commit.sha);
                              setMenu({ x: event.clientX, y: event.clientY, entries: commitEntries(commit) });
                            }}
                          >
                            <span
                              className="git-log-check-cell"
                              onClick={(event) => event.stopPropagation()}
                              onDoubleClick={(event) => event.stopPropagation()}
                            >
                              <Checkbox
                                checked={checked}
                                onChange={(_next, event) => {
                                  if (event.shiftKey) multi.rangeTo(commit.sha, ordered);
                                  else multi.toggle(commit.sha);
                                }}
                                label={`Select commit ${shortSha(commit.sha)}`}
                              />
                            </span>
                            <span className="git-graph-cell" style={{ width: laneWidth }}>
                              <CommitGraph
                                row={row}
                                maxLane={layout.maxLane}
                                height={uiMetrics().rowTall}
                                current={currentSha === commit.sha}
                              />
                            </span>
                            <span className="git-log-subject">
                              {commit.refs.slice(0, 3).map((ref) => (
                                <RefBadge key={`${ref.kind}:${ref.name}`} ref={ref} />
                              ))}
                              {commit.refs.length > 3 && (
                                <span
                                  className="git-ref-badge more"
                                  title={commit.refs
                                    .slice(3)
                                    .map((ref) => ref.name)
                                    .join(', ')}
                                >
                                  +{commit.refs.length - 3}
                                </span>
                              )}
                              <span className={`text ${row.isMerge ? 'merge' : ''}`} title={commit.subject}>
                                {commit.subject || '(no subject)'}
                              </span>
                            </span>
                            <span className="git-log-sha" title={commit.sha}>
                              {shortSha(commit.sha)}
                            </span>
                            <span className="git-log-author" title={`${commit.author} <${commit.email}>`}>
                              <span className="git-log-avatar" style={avatarStyle(commit.email)}>
                                {initials(commit.author)}
                              </span>
                              {commit.author}
                            </span>
                            <span className="git-log-date" title={absoluteTime(commit.commitTime)}>
                              {displayTime(commit.commitTime)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
                {hasMore && (
                  <button
                    type="button"
                    className="git-load-more"
                    title="Load older commits"
                    onClick={() => void useGit.getState().loadMore()}
                    disabled={loading}
                  >
                    Load more commits
                  </button>
                )}
              </div>
            )}
            <CommitDetails
              commit={selected}
              currentSha={currentSha}
              onMenu={(event, entries) => setMenu({ x: event.clientX, y: event.clientY, entries })}
              menuEntries={selected ? commitEntries(selected) : []}
            />
          </div>
        }
      />
      {menu && <ContextMenu x={menu.x} y={menu.y} entries={menu.entries} onClose={() => setMenu(null)} />}
      {rebasePlan && (
        <RebaseDialog
          plan={rebasePlan}
          onClose={() => setRebasePlan(null)}
          onSubmit={async (params) => {
            await useGit.getState().interactiveRebase(params);
            setRebasePlan(null);
          }}
        />
      )}
    </>
  );
}

function filterDraft(filter: GitLogFilter) {
  return {
    author: filter.author,
    since: filter.since,
    until: filter.until,
    path: filter.path,
    firstParent: filter.firstParent,
    noMerges: filter.noMerges,
    sort: filter.sort,
  };
}

function LogFilterBar({
  filter,
  onApply,
  onClear,
}: {
  filter: GitLogFilter;
  onApply: (patch: Partial<GitLogFilter>) => void;
  onClear: () => void;
}) {
  const [draft, setDraft] = useState(() => filterDraft(filter));
  useEffect(() => {
    setDraft(filterDraft(filter));
    // oxlint-disable-next-line react/exhaustive-deps -- the filter object is new on every render
  }, [
    filter.author,
    filter.since,
    filter.until,
    filter.path,
    filter.firstParent,
    filter.noMerges,
    filter.sort,
  ]);

  const apply = () => onApply(draft);
  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      apply();
    }
  };

  return (
    <div className="git-log-filters">
      <label className="git-filter-field">
        <span>Author</span>
        <TextInput
          value={draft.author}
          placeholder="Name or email"
          onChange={(event) => setDraft({ ...draft, author: event.target.value })}
          onKeyDown={onKeyDown}
        />
      </label>
      <label className="git-filter-field">
        <span>Since</span>
        <TextInput
          value={draft.since}
          placeholder="2 weeks ago"
          onChange={(event) => setDraft({ ...draft, since: event.target.value })}
          onKeyDown={onKeyDown}
        />
      </label>
      <label className="git-filter-field">
        <span>Until</span>
        <TextInput
          value={draft.until}
          placeholder="yesterday"
          onChange={(event) => setDraft({ ...draft, until: event.target.value })}
          onKeyDown={onKeyDown}
        />
      </label>
      <label className="git-filter-field grow">
        <span>Path</span>
        <TextInput
          value={draft.path}
          placeholder="src/git"
          onChange={(event) => setDraft({ ...draft, path: event.target.value })}
          onKeyDown={onKeyDown}
        />
      </label>
      <label className="lat-checkline">
        <Checkbox
          checked={draft.firstParent}
          onChange={(value) => setDraft({ ...draft, firstParent: value })}
          label="First parent only"
        />
        <span>First parent</span>
      </label>
      <label className="lat-checkline">
        <Checkbox
          checked={draft.noMerges}
          onChange={(value) => setDraft({ ...draft, noMerges: value })}
          label="Hide merge commits"
        />
        <span>No merges</span>
      </label>
      <label className="git-filter-field">
        <span>Order</span>
        <select
          className="lat-select"
          value={draft.sort}
          onChange={(event) => setDraft({ ...draft, sort: event.target.value as 'topo' | 'date' })}
        >
          <option value="topo">Topological</option>
          <option value="date">Date</option>
        </select>
      </label>
      <Button variant="primary" icon="filter" onClick={apply} title="Apply the filters">
        Apply
      </Button>
      <Button icon="close" onClick={onClear} title="Clear the filters">
        Clear
      </Button>
    </div>
  );
}

function RefBadge({ ref }: { ref: GitRefLabel }) {
  const label = ref.kind === 'head' ? 'HEAD' : ref.name;
  return (
    <span className={`git-ref-badge ${ref.kind}`} title={`${ref.kind}: ${ref.name}`}>
      {ref.kind === 'tag' && <Icon name="tag" size={9} />}
      <span className="git-ref-label">{label}</span>
    </span>
  );
}

function CommitDetails({
  commit,
  currentSha,
  menuEntries,
  onMenu,
}: {
  commit: GitCommit | null;
  currentSha?: string;
  menuEntries: MenuEntry[];
  onMenu: (event: MouseEvent, entries: MenuEntry[]) => void;
}) {
  const files = useGit((state) => state.commitFiles);
  const filesLoading = useGit((state) => state.commitFilesLoading);
  const selectedParent = useGit((state) => state.selectedParent);
  const repo = useGit((state) => state.repo);
  const containing = useGit((state) => (commit ? state.containing[commit.sha] : undefined)) ?? [];
  const signature = useGit((state) => (commit ? state.signatures[commit.sha] : undefined));
  const showFilesSpinner = useDelayedFlag(filesLoading);
  const [fileMenu, setFileMenu] = useState<{ x: number; y: number; file: GitCommitFile } | null>(null);

  if (!commit) {
    return (
      <aside className="git-details">
        <EmptyState
          icon="git-commit"
          title="Select a commit"
          hint="Its message, files and actions will appear here."
        />
      </aside>
    );
  }

  const additions = files.reduce((sum, file) => sum + (file.additions ?? 0), 0);
  const deletions = files.reduce((sum, file) => sum + (file.deletions ?? 0), 0);
  const parent = selectedParent ?? undefined;
  const mine = !!repo?.user?.email && commit.email.toLowerCase() === repo.user.email.trim().toLowerCase();
  const previewFile = (file: GitCommitFile) =>
    void useGit.getState().previewCommitFile({
      path: file.path,
      origPath: file.origPath,
      sha: commit.sha,
      parent,
    });

  return (
    <aside className="git-details">
      <div className="git-details-head">
        <div className="git-details-title">{commit.subject || '(no subject)'}</div>
        <div className="git-details-refs">
          {commit.refs.map((ref) => (
            <RefBadge key={`${ref.kind}:${ref.name}`} ref={ref} />
          ))}
          {currentSha === commit.sha && <span className="git-ref-badge local">current</span>}
          {signature && signature !== 'N' && (
            <span
              className={`git-ref-badge signature ${signature === 'G' ? 'good' : 'bad'}`}
              title={SIGNATURE_LABELS[signature] ?? 'Signed commit'}
            >
              <Icon name="lock" size={9} />
              <span className="git-ref-label">{signature === 'G' ? 'verified' : 'signature'}</span>
            </span>
          )}
          {mine && <span className="git-ref-badge local">you</span>}
        </div>
        <div className="git-details-meta">
          <span className="mono">{shortSha(commit.sha)}</span>
          <button
            type="button"
            className="lat-iconbtn"
            title="Copy full hash"
            onClick={() => void useGit.getState().copy(commit.sha)}
          >
            <Icon name="copy" size={11} />
          </button>
          <span className="grow" />
          <button
            type="button"
            className="lat-iconbtn"
            title="More actions"
            onClick={(event) => onMenu(event, menuEntries)}
          >
            <Icon name="more" size={13} />
          </button>
        </div>
        <div className="git-details-author">
          <span className="avatar">{initials(commit.author)}</span>
          <span className="author-name">{commit.author}</span>
          <span className="lat-faint" title={commit.email}>
            {commit.email}
          </span>
        </div>
        <div className="git-details-dates">
          <span title={absoluteTime(commit.authorTime)}>Authored {displayTime(commit.authorTime)}</span>
          <span title={absoluteTime(commit.commitTime)}>Committed {displayTime(commit.commitTime)}</span>
        </div>
        {commit.parents.length > 1 && (
          <label className="git-details-parent">
            <span className="git-details-branches-label">Show changes to</span>
            <select
              className="lat-select"
              value={selectedParent ?? commit.parents[0]!}
              aria-label="Parent commit to compare against"
              onChange={(event) => void useGit.getState().selectCommit(commit.sha, event.target.value)}
            >
              {commit.parents.map((sha, index) => (
                <option key={sha} value={sha}>
                  Parent {index + 1} · {shortSha(sha)}
                </option>
              ))}
            </select>
          </label>
        )}
        {containing.length > 0 && (
          <div className="git-details-branches">
            <span className="git-details-branches-label">In branches</span>
            {containing.slice(0, 6).map((branch) => (
              <span
                key={`${branch.kind}:${branch.name}`}
                className={`git-ref-badge containing ${branch.kind} ${branch.isCurrent ? 'current' : ''}`}
                title={
                  branch.isCurrent
                    ? 'current branch'
                    : branch.kind === 'remote'
                      ? 'remote branch'
                      : 'local branch'
                }
              >
                <span className="git-ref-label">{branch.name}</span>
              </span>
            ))}
            {containing.length > 6 && (
              <span
                className="git-ref-badge more"
                title={containing
                  .slice(6)
                  .map((branch) => branch.name)
                  .join(', ')}
              >
                +{containing.length - 6}
              </span>
            )}
          </div>
        )}
        {commit.body && <pre className="git-details-body">{commit.body}</pre>}
        <div className="git-details-actions">
          <button
            type="button"
            className="lat-btn"
            title="Create a branch at this commit"
            onClick={() => void useGit.getState().createBranch(commit.sha)}
          >
            <Icon name="branch-plus" size={13} /> Branch
          </button>
          <button
            type="button"
            className="lat-btn"
            title="Cherry-pick this commit onto the current branch"
            onClick={() => void useGit.getState().cherryPick(commit.sha)}
          >
            <Icon name="copy" size={13} /> Cherry-pick
          </button>
          <button
            type="button"
            className="lat-btn"
            title="Check out this commit in detached HEAD"
            onClick={() => void useGit.getState().checkoutRevision(commit.sha)}
          >
            <Icon name="git-commit" size={13} /> Checkout
          </button>
          <button
            type="button"
            className="lat-btn"
            title="Save this commit as a patch file"
            onClick={() => void useGit.getState().createPatch({ scope: 'commit', sha: commit.sha }, 'save')}
          >
            <Icon name="save" size={13} /> Patch
          </button>
        </div>
      </div>

      <div className="git-files-head">
        <span>{files.length} files changed</span>
        <span className="stat">
          <span className="add">+{additions}</span> <span className="del">−{deletions}</span>
        </span>
        {showFilesSpinner && <span className="lat-spinner small" />}
      </div>
      <div className="git-files">
        {files.map((file) => (
          <div
            key={`${file.path}:${file.origPath ?? ''}`}
            className="git-file-row"
            onClick={() => previewFile(file)}
            onDoubleClick={() => void useGit.getState().openInEditor(file.path, commit.sha)}
            onContextMenu={(event) => {
              event.preventDefault();
              setFileMenu({ x: event.clientX, y: event.clientY, file });
            }}
            title={file.path}
          >
            <span className={`status ${file.status}`}>{statusFromDiff(file.status)}</span>
            <span className="path">
              <span className="dir">{dirPrefix(file.path)}</span>
              {fileName(file.path)}
            </span>
            <span className="stat">
              {file.additions !== null && <span className="add">+{file.additions}</span>}
              {file.deletions !== null && <span className="del">−{file.deletions}</span>}
            </span>
          </div>
        ))}
      </div>
      {fileMenu && (
        <ContextMenu
          x={fileMenu.x}
          y={fileMenu.y}
          entries={[
            {
              label: 'Preview Diff',
              icon: 'file-diff',
              onSelect: () => previewFile(fileMenu.file),
            },
            {
              label: 'Open Diff in New Tab',
              icon: 'external',
              onSelect: () =>
                void useGit.getState().openDiffTab({
                  path: fileMenu.file.path,
                  origPath: fileMenu.file.origPath,
                  scope: 'commit',
                  sha: commit.sha,
                  parent,
                }),
            },
            {
              label: 'Open File',
              icon: 'file',
              onSelect: () => void useGit.getState().openInEditor(fileMenu.file.path, commit.sha),
            },
            {
              label: 'Open Revision (Read-Only)',
              icon: 'lock',
              onSelect: () => void useGit.getState().openInEditor(fileMenu.file.path, commit.sha, true),
            },
            { separator: true },
            {
              label: 'Cherry-pick File Changes',
              icon: 'copy',
              onSelect: () =>
                void useGit.getState().cherryPickFile(commit.sha, fileMenu.file.path, fileMenu.file.origPath),
            },
            {
              label: 'Revert File Changes',
              icon: 'discard',
              onSelect: () =>
                void useGit.getState().revertFile(commit.sha, fileMenu.file.path, fileMenu.file.origPath),
            },
            {
              label: 'Copy Patch for File',
              icon: 'copy',
              onSelect: () =>
                void useGit.getState().createPatch(
                  {
                    scope: 'commit',
                    sha: commit.sha,
                    paths: [{ path: fileMenu.file.path, origPath: fileMenu.file.origPath }],
                  },
                  'copy',
                ),
            },
            {
              label: 'Save Patch for File…',
              icon: 'save',
              onSelect: () =>
                void useGit.getState().createPatch(
                  {
                    scope: 'commit',
                    sha: commit.sha,
                    paths: [{ path: fileMenu.file.path, origPath: fileMenu.file.origPath }],
                  },
                  'save',
                ),
            },
            { separator: true },
            {
              label: 'File History',
              icon: 'history',
              onSelect: () =>
                void useGit.getState().handleOpenView({ kind: 'history', path: fileMenu.file.path }),
            },
            {
              label: 'Blame File',
              icon: 'user',
              onSelect: () =>
                void useGit.getState().handleOpenView({ kind: 'blame', path: fileMenu.file.path }),
            },
            { separator: true },
            {
              label: 'Copy Path',
              icon: 'copy',
              onSelect: () => void useGit.getState().copy(fileMenu.file.path),
            },
          ]}
          onClose={() => setFileMenu(null)}
        />
      )}
    </aside>
  );
}

function avatarStyle(seed: string): { background: string; color: string } {
  let hue = 0;
  for (let index = 0; index < seed.length; index++) hue = (hue * 31 + seed.charCodeAt(index)) % 360;
  return {
    background: `color-mix(in srgb, hsl(${hue} 55% 50%) 20%, transparent)`,
    color: `color-mix(in srgb, hsl(${hue} 65% 60%) 55%, var(--lat-fg))`,
  };
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}
