import { useEffect, useMemo } from 'react';
import type { GitStatusEntry } from '@lattice/protocol';
import { GIT_METHODS } from '@lattice/protocol';
import {
  Button,
  Checkbox,
  Icon,
  IconButton,
  formatShortcut,
  platformShortcut,
  usePersistentState,
  type MenuEntry,
} from '@lattice/ui/core';
import { useGit, entryInScope } from './store';
import { useMultiSelect, type MultiSelect } from './selection';
import { DiffView } from './DiffView';
import { RowCheckbox, useMenu, useRowList } from './rowList';
import { dirPrefix, fileName, plural, statusLetter } from './format';

interface ChangeItem {
  entry: GitStatusEntry;
  scope: 'worktree' | 'staged';
}

function rowKey(scope: 'worktree' | 'staged', path: string): string {
  return `${scope}:${path}`;
}

function dedupeByPath(entries: GitStatusEntry[]): GitStatusEntry[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (seen.has(entry.path)) return false;
    seen.add(entry.path);
    return true;
  });
}

export function ChangesView() {
  const [listClosed, setListClosed] = usePersistentState<boolean>('lattice.git.changesCollapsed', false);
  const [groupByDir, setGroupByDir] = usePersistentState<boolean>('lattice.git.changesGroupByDir', false);
  const repo = useGit((state) => state.repo)!;
  const selection = useGit((state) => state.changesSelection);
  const diff = useGit((state) => state.changesDiff);
  const loading = useGit((state) => state.changesLoading);
  const selectedHunks = useGit((state) => state.changesSelectedHunks);
  const busy = useGit((state) => state.busy);
  const { menu, openMenu } = useMenu();
  const multi = useMultiSelect();
  const list = useRowList();

  const staged = useMemo(() => repo.entries.filter((entry) => entryInScope(entry, 'staged')), [repo.entries]);
  const unstaged = useMemo(
    () => repo.entries.filter((entry) => entryInScope(entry, 'worktree')),
    [repo.entries],
  );
  const stagedOrder = useMemo(() => staged.map((entry) => rowKey('staged', entry.path)), [staged]);
  const unstagedOrder = useMemo(() => unstaged.map((entry) => rowKey('worktree', entry.path)), [unstaged]);

  const chosenItems = useMemo(() => {
    const items: ChangeItem[] = [];
    const keys = multi.selected;
    for (const entry of repo.entries) {
      if (keys.has(rowKey('worktree', entry.path))) items.push({ entry, scope: 'worktree' });
      if (keys.has(rowKey('staged', entry.path))) items.push({ entry, scope: 'staged' });
    }
    return items;
  }, [repo.entries, multi.selected]);
  const chosenEntries = useMemo(() => dedupeByPath(chosenItems.map((item) => item.entry)), [chosenItems]);
  const stageableChosen = useMemo(
    () => chosenItems.filter((item) => item.scope === 'worktree').map((item) => item.entry),
    [chosenItems],
  );
  const stagedChosen = useMemo(
    () => chosenItems.filter((item) => item.scope === 'staged').map((item) => item.entry),
    [chosenItems],
  );

  useEffect(() => {
    if (repo.entries.length === 0) {
      if (selection) useGit.getState().clearChangesSelection();
      return;
    }
    if (selection) {
      const stillThere = repo.entries.some(
        (entry) => entry.path === selection.entry.path && entryInScope(entry, selection.scope),
      );
      if (!stillThere) useGit.getState().clearChangesSelection();
      return;
    }
    const first = unstaged[0] ?? staged[0];
    if (first) {
      void useGit.getState().selectChangesFile({
        entry: first,
        scope: unstaged.includes(first) ? 'worktree' : 'staged',
      });
    }
    // oxlint-disable-next-line react/exhaustive-deps -- reacts to new file lists, not to the selection it sets
  }, [repo.entries]);

  useEffect(() => {
    if (multi.count === 0) return;
    const keys = new Set([...stagedOrder, ...unstagedOrder]);
    if ([...multi.selected].some((key) => !keys.has(key))) multi.clear();
    // oxlint-disable-next-line react/exhaustive-deps -- drops stale keys only when the file list changes
  }, [repo.entries]);

  const openFileMenu = (event: React.MouseEvent, entry: GitStatusEntry, scope: 'worktree' | 'staged') => {
    event.preventDefault();
    event.stopPropagation();
    const key = rowKey(scope, entry.path);
    if (multi.count > 0 && multi.isSelected(key)) {
      openMenu(event, selectedEntriesMenu());
      return;
    }
    if (multi.count > 0) multi.clear();
    const conflictEntries: MenuEntry[] = entry.conflicted
      ? [
          {
            label: 'Accept Current Changes (Ours)',
            icon: 'check',
            onSelect: () => void useGit.getState().resolveConflict(entry.path, 'ours'),
          },
          {
            label: 'Accept Incoming Changes (Theirs)',
            icon: 'check',
            onSelect: () => void useGit.getState().resolveConflict(entry.path, 'theirs'),
          },
          { separator: true },
        ]
      : [];
    const entries: MenuEntry[] = [
      ...conflictEntries,
      scope === 'worktree'
        ? {
            label: 'Stage File',
            icon: 'arrow-up' as const,
            onSelect: () => void useGit.getState().stage(entry),
          }
        : {
            label: 'Unstage File',
            icon: 'arrow-down' as const,
            onSelect: () => void useGit.getState().unstage(entry),
          },
      {
        label: 'Discard Changes…',
        icon: 'discard',
        danger: true,
        onSelect: () => void useGit.getState().discard(entry, scope === 'staged' ? 'all' : 'worktree'),
      },
      { separator: true },
      { label: 'Open File', icon: 'file', onSelect: () => void useGit.getState().openInEditor(entry.path) },
      {
        label: 'Open Repository Version (Read-Only)',
        icon: 'lock',
        onSelect: () => void useGit.getState().openInEditor(entry.origPath ?? entry.path, 'HEAD', true),
      },
      { separator: true },
      {
        label: 'File History',
        icon: 'history',
        onSelect: () => void useGit.getState().handleOpenView({ kind: 'history', path: entry.path }),
      },
      {
        label: 'Blame File',
        icon: 'user',
        onSelect: () => void useGit.getState().handleOpenView({ kind: 'blame', path: entry.path }),
      },
      { separator: true },
      {
        label: 'Copy Patch for File',
        icon: 'copy',
        onSelect: () =>
          void useGit.getState().createPatch(
            {
              scope: scope === 'staged' ? 'staged' : 'local',
              paths: [{ path: entry.path, origPath: entry.origPath }],
            },
            'copy',
          ),
      },
      { label: 'Copy Path', icon: 'copy', onSelect: () => void useGit.getState().copy(entry.path) },
    ];
    openMenu(event, entries);
  };

  const selectedEntriesMenu = (): MenuEntry[] => {
    const chosen = chosenItems;
    const files = chosenEntries;
    return [
      {
        label: `Stage ${stageableChosen.length} ${stageableChosen.length === 1 ? 'File' : 'Files'}`,
        icon: 'arrow-up',
        disabled: stageableChosen.length === 0,
        onSelect: () => {
          if (stageableChosen.length > 0) void useGit.getState().stageEntries(stageableChosen);
        },
      },
      {
        label: `Unstage ${stagedChosen.length} ${stagedChosen.length === 1 ? 'File' : 'Files'}`,
        icon: 'arrow-down',
        disabled: stagedChosen.length === 0,
        onSelect: () => {
          if (stagedChosen.length > 0) void useGit.getState().unstageEntries(stagedChosen);
        },
      },
      {
        label: `Commit ${files.length === 1 ? 'Selected File' : `${files.length} Selected Files`}…`,
        icon: 'check',
        onSelect: () => void useGit.getState().commitSelected(files),
      },
      { separator: true },
      {
        label: `Copy ${files.length} ${files.length === 1 ? 'Path' : 'Paths'}`,
        icon: 'copy',
        onSelect: () =>
          void useGit
            .getState()
            .copy(
              files.map((entry) => entry.path).join('\n'),
              `Copied ${files.length} ${files.length === 1 ? 'path' : 'paths'}.`,
            ),
      },
      {
        label: 'Copy Patch',
        icon: 'copy',
        onSelect: () =>
          void useGit.getState().createPatch(
            {
              scope: chosen.every((item) => item.scope === 'staged') ? 'staged' : 'local',
              paths: files.map((entry) => ({ path: entry.path, origPath: entry.origPath })),
            },
            'copy',
          ),
      },
      { separator: true },
      {
        label: `Discard Changes in ${chosen.length} ${chosen.length === 1 ? 'File' : 'Files'}…`,
        icon: 'discard',
        danger: true,
        onSelect: () => void useGit.getState().discardEntries(chosen),
      },
      { separator: true },
      { label: 'Clear Selection', icon: 'close', onSelect: () => multi.clear() },
    ];
  };

  const stageAll = () =>
    void useGit.getState().runAction(GIT_METHODS.stage, {
      paths: unstaged.map((entry) => ({ path: entry.path, origPath: entry.origPath })),
    });
  const unstageAll = () =>
    void useGit.getState().runAction(GIT_METHODS.unstage, {
      paths: staged.map((entry) => ({ path: entry.path, origPath: entry.origPath })),
    });

  const scope = selection?.scope ?? 'worktree';
  const lineSelection = useGit((state) => state.lineSelection);
  const lineCount = Object.values(lineSelection).reduce((sum, indexes) => sum + indexes.length, 0);
  const clearLines = () => useGit.getState().clearLines();
  // The parts of a conflict cannot be staged one by one.
  const conflict = selection?.entry.conflicted ? selection.entry.path : null;
  const hunkActions =
    conflict !== null ? (
      <>
        {(['ours', 'theirs'] as const).map((side) => (
          <Button
            key={side}
            icon="check"
            title={`Take the whole file from ${side === 'ours' ? 'the current branch' : 'the other side'}`}
            disabled={!!busy}
            onClick={() => void useGit.getState().resolveConflict(conflict, side)}
          >
            Accept {side === 'ours' ? 'Ours' : 'Theirs'}
          </Button>
        ))}
      </>
    ) : selection && diff?.hunks.length && lineCount > 0 ? (
      <>
        <Button
          variant="primary"
          icon={scope === 'worktree' ? 'arrow-up' : 'arrow-down'}
          title={scope === 'worktree' ? 'Stage the selected lines' : 'Unstage the selected lines'}
          disabled={!!busy}
          onClick={() =>
            void useGit.getState().applyLines(scope === 'worktree' ? 'stage' : 'unstage', 'changes')
          }
        >
          {scope === 'worktree' ? 'Stage' : 'Unstage'} {lineCount} {lineCount === 1 ? 'line' : 'lines'}
        </Button>
        {scope === 'worktree' && (
          <Button
            icon="discard"
            title="Discard the selected lines from the working tree"
            disabled={!!busy}
            onClick={() => void useGit.getState().discardLines()}
          >
            Discard
          </Button>
        )}
        <Button icon="close" title="Clear the line selection" disabled={!!busy} onClick={clearLines}>
          Clear
        </Button>
      </>
    ) : selection && diff?.hunks.length ? (
      <>
        {scope === 'worktree' ? (
          <>
            <Button
              variant="primary"
              icon="arrow-up"
              title="Stage the selected hunks"
              disabled={!!busy || selectedHunks.length === 0}
              onClick={() => void useGit.getState().applyHunks('stage', 'changes')}
            >
              Stage {selectedHunks.length < diff.hunks.length ? 'Selected' : 'All'}
            </Button>
            <Button
              icon="discard"
              title="Discard the selected hunks"
              disabled={!!busy || selectedHunks.length === 0}
              onClick={() => void useGit.getState().applyHunks('discard', 'changes')}
            >
              Discard
            </Button>
          </>
        ) : (
          <Button
            variant="primary"
            icon="arrow-down"
            title="Unstage the selected hunks"
            disabled={!!busy || selectedHunks.length === 0}
            onClick={() => void useGit.getState().applyHunks('unstage', 'changes')}
          >
            Unstage {selectedHunks.length < diff.hunks.length ? 'Selected' : 'All'}
          </Button>
        )}
        <IconButton
          icon="file"
          label="Open file"
          onClick={() => void useGit.getState().openInEditor(selection.entry.path)}
        />
      </>
    ) : null;

  return (
    <div className="git-changes">
      <aside className="git-changes-list">
        <div className="lat-side-head">
          <button
            type="button"
            className="git-section-toggle"
            aria-expanded={!listClosed}
            title={`${listClosed ? 'Expand' : 'Collapse'} the changed files`}
            onClick={() => setListClosed(!listClosed)}
          >
            <Icon name={listClosed ? 'chevron-right' : 'chevron-down'} size={11} />
            <span>Local Changes</span>
          </button>
          <span className="grow" />
          <IconButton
            icon="folder"
            label="Group changed files by directory"
            active={groupByDir}
            size={13}
            onClick={() => setGroupByDir(!groupByDir)}
          />
          <span className="git-count">{repo.entries.length}</span>
        </div>
        {!listClosed && multi.count > 0 && (
          <div className="git-changes-selection">
            <span className="git-log-selected">{multi.count} selected</span>
            <div className="git-changes-selection-actions">
              <Button
                icon="arrow-up"
                title="Stage the selected files"
                disabled={!!busy || stageableChosen.length === 0}
                onClick={() => void useGit.getState().stageEntries(stageableChosen)}
              >
                Stage
              </Button>
              <Button
                icon="arrow-down"
                title="Unstage the selected files"
                disabled={!!busy || stagedChosen.length === 0}
                onClick={() => void useGit.getState().unstageEntries(stagedChosen)}
              >
                Unstage
              </Button>
              <Button
                icon="check"
                title="Commit only the selected files"
                disabled={!!busy}
                onClick={() => void useGit.getState().commitSelected(chosenEntries)}
              >
                Commit…
              </Button>
              <Button
                icon="copy"
                title="Copy the selected paths, one per line"
                onClick={() =>
                  void useGit
                    .getState()
                    .copy(
                      chosenEntries.map((entry) => entry.path).join('\n'),
                      `Copied ${chosenEntries.length} ${chosenEntries.length === 1 ? 'path' : 'paths'}.`,
                    )
                }
              >
                Paths
              </Button>
              <Button
                icon="save"
                title="Copy a patch of the selected files"
                onClick={() =>
                  void useGit.getState().createPatch(
                    {
                      scope: chosenItems.every((item) => item.scope === 'staged') ? 'staged' : 'local',
                      paths: chosenEntries.map((entry) => ({ path: entry.path, origPath: entry.origPath })),
                    },
                    'copy',
                  )
                }
              >
                Patch
              </Button>
              <Button
                icon="discard"
                title="Discard changes in the selected files"
                disabled={!!busy}
                onClick={() => void useGit.getState().discardEntries(chosenItems)}
              >
                Discard
              </Button>
              <IconButton icon="close" label="Clear selection" onClick={multi.clear} />
            </div>
          </div>
        )}
        {!listClosed && (
          <div className="lat-side-body flush" {...list}>
            <ChangeGroup
              title="Staged"
              count={staged.length}
              entries={staged}
              ordered={stagedOrder}
              scope="staged"
              selectedEntry={selection?.scope === 'staged' ? selection.entry : null}
              groupByDir={groupByDir}
              multi={multi}
              onSelect={(entry) => void useGit.getState().selectChangesFile({ entry, scope: 'staged' })}
              onMenu={openFileMenu}
              groupAction={
                staged.length > 0
                  ? { label: 'Unstage All', icon: 'arrow-down', onClick: unstageAll }
                  : undefined
              }
            />
            <ChangeGroup
              title="Changes"
              count={unstaged.length}
              entries={unstaged}
              ordered={unstagedOrder}
              scope="worktree"
              selectedEntry={selection?.scope === 'worktree' ? selection.entry : null}
              groupByDir={groupByDir}
              multi={multi}
              onSelect={(entry) => void useGit.getState().selectChangesFile({ entry, scope: 'worktree' })}
              onMenu={openFileMenu}
              groupAction={
                unstaged.length > 0 ? { label: 'Stage All', icon: 'arrow-up', onClick: stageAll } : undefined
              }
            />
            {repo.entries.length === 0 && (
              <div className="git-changes-clean">
                <Icon name="success" size={20} />
                <div>Working tree clean</div>
                <span className="lat-faint">Everything is committed.</span>
              </div>
            )}
          </div>
        )}
      </aside>

      <div className="git-changes-diff">
        {repo.conflicted && (
          <div className="git-conflict-banner">
            <Icon name="warning" size={14} />
            <span>Merge conflicts detected.</span>
            <button
              type="button"
              className="lat-btn"
              title="Open the first conflicted file in the editor"
              onClick={() => {
                const conflicted = repo.entries.find((entry) => entry.conflicted);
                if (conflicted) void useGit.getState().openInEditor(conflicted.path);
              }}
            >
              Open conflicted file
            </button>
          </div>
        )}
        <DiffView
          diff={diff}
          loading={loading}
          selectedHunks={selectedHunks}
          onToggleHunk={(id) => {
            const current = useGit.getState().changesSelectedHunks;
            useGit
              .getState()
              .setChangesHunks(
                current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
              );
          }}
          onToggleAll={(checked) =>
            useGit.getState().setChangesHunks(checked ? (diff?.hunks.map((hunk) => hunk.id) ?? []) : [])
          }
          interactive={conflict === null}
          selectedLines={lineSelection}
          onToggleLine={
            conflict === null ? (hunkId, index) => useGit.getState().toggleLine(hunkId, index) : undefined
          }
          actions={hunkActions}
          scopeLabel={conflict !== null ? 'conflict' : scope === 'staged' ? 'staged' : 'working tree'}
          onCopy={(text) => void useGit.getState().copy(text)}
          onOpenFile={diff ? () => void useGit.getState().openInEditor(diff.path, 'HEAD') : undefined}
          openFileTitle="Open the file in the editor (falls back to the repository version when it is deleted in the working tree)"
        />
      </div>

      <CommitPanel />

      {menu}
    </div>
  );
}

function ChangeGroup({
  title,
  count,
  entries,
  ordered,
  scope,
  selectedEntry,
  groupByDir,
  multi,
  onSelect,
  onMenu,
  groupAction,
}: {
  title: string;
  count: number;
  entries: GitStatusEntry[];
  ordered: string[];
  scope: 'worktree' | 'staged';
  selectedEntry: GitStatusEntry | null;
  groupByDir: boolean;
  multi: MultiSelect;
  onSelect: (entry: GitStatusEntry) => void;
  onMenu: (event: React.MouseEvent, entry: GitStatusEntry, scope: 'worktree' | 'staged') => void;
  groupAction?: { label: string; icon: 'arrow-up' | 'arrow-down'; onClick: () => void };
}) {
  const allChecked =
    entries.length > 0 && entries.every((entry) => multi.isSelected(rowKey(scope, entry.path)));
  const sections = useMemo(() => {
    if (!groupByDir) return [{ dir: '', entries }];
    const map = new Map<string, GitStatusEntry[]>();
    for (const entry of entries) {
      const dir = dirPrefix(entry.path) || '/';
      const bucket = map.get(dir);
      if (bucket) bucket.push(entry);
      else map.set(dir, [entry]);
    }
    return [...map.entries()].map(([dir, list]) => ({ dir, entries: list }));
  }, [entries, groupByDir]);

  return (
    <div className="git-change-group">
      <div className="git-change-group-head">
        <span className="git-change-check">
          <Checkbox
            checked={allChecked}
            onChange={(checked) => (checked ? multi.addMany(ordered) : multi.removeMany(ordered))}
            label={`Select all ${title.toLowerCase()} files`}
          />
        </span>
        <span>{title}</span>
        <span className="git-count">{count}</span>
        <span className="grow" />
        {groupAction && (
          <button type="button" className="lat-btn" title={groupAction.label} onClick={groupAction.onClick}>
            <Icon name={groupAction.icon} size={12} />
          </button>
        )}
      </div>
      {sections.map((section) => (
        <div key={section.dir || 'root'} className="git-change-section">
          {groupByDir && section.dir && (
            <div className="git-change-dir" title={section.dir}>
              <Icon name="folder" size={11} />
              <span>{section.dir}</span>
            </div>
          )}
          {section.entries.map((entry) => {
            const key = rowKey(scope, entry.path);
            const selected = selectedEntry?.path === entry.path && entryInScope(entry, scope);
            const checked = multi.isSelected(key);
            return (
              <div
                key={key}
                data-row={key}
                tabIndex={selected || (!selectedEntry && entry === entries[0]) ? 0 : -1}
                className={`git-change-row ${selected ? 'selected' : ''} ${checked ? 'checked' : ''}`}
                onMouseDown={(event) => {
                  if (event.shiftKey) event.preventDefault();
                }}
                onClick={(event) => {
                  multi.clickRow(event, key, ordered);
                  onSelect(entry);
                }}
                onDoubleClick={() => void useGit.getState().openInEditor(entry.path)}
                onContextMenu={(event) => onMenu(event, entry, scope)}
                title={entry.origPath ? `${entry.origPath} → ${entry.path}` : entry.path}
              >
                <span
                  className="git-change-check"
                  onClick={(event) => event.stopPropagation()}
                  onDoubleClick={(event) => event.stopPropagation()}
                >
                  <RowCheckbox
                    checked={checked}
                    onChange={(event) => {
                      if (event.shiftKey) multi.rangeTo(key, ordered);
                      else multi.toggle(key);
                    }}
                    label={`Select ${entry.path}`}
                  />
                </span>
                <span className={`git-file-status ${entry.status}`}>{statusLetter(entry)}</span>
                <span className="path">
                  <span className="dir">{groupByDir ? '' : dirPrefix(entry.path)}</span>
                  {fileName(entry.path)}
                </span>
                <span className="row-actions" onDoubleClick={(event) => event.stopPropagation()}>
                  {scope === 'worktree' ? (
                    <button
                      type="button"
                      className="lat-iconbtn"
                      tabIndex={-1}
                      title="Stage file"
                      onClick={(event) => {
                        event.stopPropagation();
                        void useGit.getState().stage(entry);
                      }}
                    >
                      <Icon name="arrow-up" size={12} />
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="lat-iconbtn"
                      tabIndex={-1}
                      title="Unstage file"
                      onClick={(event) => {
                        event.stopPropagation();
                        void useGit.getState().unstage(entry);
                      }}
                    >
                      <Icon name="arrow-down" size={12} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="lat-iconbtn"
                    tabIndex={-1}
                    title="Discard changes"
                    onClick={(event) => {
                      event.stopPropagation();
                      void useGit.getState().discard(entry, scope === 'staged' ? 'all' : 'worktree');
                    }}
                  >
                    <Icon name="discard" size={12} />
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function CommitPanel() {
  const repo = useGit((state) => state.repo)!;
  const recent = useGit((state) => state.log);
  const { menu, openMenu } = useMenu();
  const message = useGit((state) => state.message);
  const amend = useGit((state) => state.amend);
  const signoff = useGit((state) => state.signoff);
  const author = useGit((state) => state.author);
  const runHooks = useGit((state) => state.runHooks);
  const busy = useGit((state) => state.busy);
  const stagedCount = repo.entries.filter((entry) => entryInScope(entry, 'staged')).length;
  const [showAuthor, setShowAuthor] = usePersistentState<boolean>('lattice.git.commitAuthorOpen', false);
  const [showOptions, setShowOptions] = usePersistentState<boolean>('lattice.git.commitOptionsOpen', true);

  const commit = (push: boolean) => {
    if (stagedCount === 0 && !amend) {
      useGit.getState().toast('warning', 'Stage at least one file before committing.');
      return;
    }
    void useGit.getState().commit(push);
  };

  return (
    <aside className="git-commit-panel">
      <div className="lat-side-head">
        <span>Commit to</span>
        <span className="git-commit-branch">{repo.branch ?? 'detached'}</span>
        <span className="grow" />
        <button
          type="button"
          className={`lat-iconbtn ${showOptions ? 'on' : ''}`}
          title="Commit options: amend, sign-off, hooks"
          onClick={() => setShowOptions(!showOptions)}
        >
          <Icon name="settings" size={12} />
        </button>
        {recent.length > 0 && (
          <button
            type="button"
            className="lat-iconbtn"
            title="Recent commit messages"
            onClick={(event) =>
              openMenu(
                event,
                recentEntries(recent).map((subject) => ({
                  label: subject,
                  icon: 'git-commit',
                  onSelect: () => useGit.getState().replaceMessage(subject),
                })),
              )
            }
          >
            <Icon name="history" size={12} />
          </button>
        )}
      </div>
      <div className="git-commit-body">
        <textarea
          className="lat-textarea git-message"
          placeholder="Commit message"
          value={message}
          onChange={(event) => useGit.getState().setMessage(event.target.value)}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              event.preventDefault();
              commit(false);
            }
          }}
        />
        <SubjectHint message={message} />
        {showOptions && (
          <>
            <div className="git-commit-options">
              <label className="lat-checkline">
                <Checkbox checked={amend} onChange={useGit.getState().setAmend} label="Amend last commit" />
                <span>Amend</span>
              </label>
              <label className="lat-checkline">
                <Checkbox checked={signoff} onChange={useGit.getState().setSignoff} label="Sign off commit" />
                <span>Sign-off</span>
              </label>
              <label className="lat-checkline">
                <Checkbox
                  checked={runHooks}
                  onChange={useGit.getState().setRunHooks}
                  label="Run Git hooks for this commit"
                />
                <span>Run hooks</span>
              </label>
            </div>
            <div className="git-commit-author-row">
              <button
                type="button"
                className="lat-btn"
                title="Override the commit author"
                aria-expanded={showAuthor}
                onClick={() => setShowAuthor(!showAuthor)}
              >
                <Icon name="user" size={12} /> Author
              </button>
              {showAuthor && (
                <input
                  className="lat-input git-commit-author"
                  placeholder="Name <email>"
                  value={author}
                  spellCheck={false}
                  onChange={(event) => useGit.getState().setAuthor(event.target.value)}
                />
              )}
            </div>
          </>
        )}
        <div className="git-commit-summary">
          <span>{plural(stagedCount, 'file')} staged</span>
          <span className="lat-faint">{formatShortcut('Mod+Enter')} to commit</span>
        </div>
        <Button
          variant="primary"
          icon="check"
          className="git-commit-btn"
          title={amend ? 'Replace the last commit' : 'Commit the staged files'}
          aria-keyshortcuts={platformShortcut('Mod+Enter')}
          disabled={!!busy || (stagedCount === 0 && !amend)}
          onClick={() => commit(false)}
        >
          {busy === GIT_METHODS.commit ? 'Committing…' : amend ? 'Amend Commit' : 'Commit'}
        </Button>
        <Button
          icon="cloud-upload"
          className="git-commit-btn"
          title="Commit the staged files and push to the upstream"
          disabled={!!busy || (stagedCount === 0 && !amend)}
          onClick={() => commit(true)}
        >
          Commit &amp; Push
        </Button>
        {repo.conflicted && <div className="git-commit-warning">Resolve conflicts before committing.</div>}
        {!runHooks && (
          <div className="git-commit-hint">
            <Icon name="warning" size={11} /> Git hooks are skipped.
          </div>
        )}
      </div>
      {menu}
    </aside>
  );
}

/** Git tools cut a long first line off, so its length shows once it matters. */
function SubjectHint({ message }: { message: string }) {
  const [subject = '', second] = message.split('\n');
  if (second?.trim()) {
    return (
      <div className="git-subject long">Leave the second line empty, so the first one stays the title.</div>
    );
  }
  if (subject.length <= 50) return null;
  return (
    <div className={`git-subject ${subject.length > 72 ? 'long' : ''}`}>
      First line: {subject.length} of 72 characters
    </div>
  );
}

/** Distinct recent subjects, newest first, without the current message. */
function recentEntries(commits: { subject: string }[]): string[] {
  const seen = new Set<string>();
  const subjects: string[] = [];
  for (const commit of commits) {
    const subject = commit.subject.trim();
    if (!subject || seen.has(subject)) continue;
    seen.add(subject);
    subjects.push(subject);
    if (subjects.length >= 10) break;
  }
  return subjects;
}
