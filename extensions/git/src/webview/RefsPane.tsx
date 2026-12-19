import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { GIT_METHODS } from '@lattice/protocol';
import type { GitRef, GitStashEntry } from '@lattice/protocol';
import {
  Checkbox,
  ContextMenu,
  Icon,
  IconButton,
  SearchInput,
  toggleValue,
  usePersistentState,
  type MenuEntry,
} from '@lattice/ui/core';
import { useGit } from './store';
import { useMultiSelect } from './selection';
import { displayTime, fileName } from './format';

export function RefsPane() {
  // Subscribed so toggling relative dates repaints the rows, which format from the module.
  useGit((state) => state.config.ui.relativeDates);
  const repo = useGit((state) => state.repo)!;
  const filter = useGit((state) => state.logFilter);
  const stashEntries = useGit((state) => state.stashEntries);
  const worktrees = useGit((state) => state.worktrees);
  const search = useGit((state) => state.refSearch);
  const [favorites, setFavorites] = usePersistentState<string[]>('lattice.git.favoriteBranches', []);
  const [mineOnly, setMineOnly] = usePersistentState<boolean>('lattice.git.refsMineOnly', false);
  const [groupByDir, setGroupByDir] = usePersistentState<boolean>('lattice.git.refsGroupByDir', false);
  const [collapsedGroups, setCollapsedGroups] = usePersistentState<string[]>(
    'lattice.git.collapsedRefGroups',
    [],
  );
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null);
  const multi = useMultiSelect();
  const myEmail = repo.user?.email.trim().toLowerCase() ?? '';

  const locals = useMemo(() => {
    const needle = search.toLowerCase();
    return repo.refs
      .filter((ref) => ref.kind === 'local')
      .filter((ref) => ref.name.toLowerCase().includes(needle))
      .filter((ref) => !mineOnly || (!!myEmail && ref.authorEmail?.toLowerCase() === myEmail))
      .sort((a, b) => {
        const fav = Number(favorites.includes(b.name)) - Number(favorites.includes(a.name));
        if (fav !== 0) return fav;
        return Number(b.isCurrent) - Number(a.isCurrent) || a.name.localeCompare(b.name);
      });
  }, [repo.refs, search, mineOnly, myEmail, favorites]);
  const remotes = useMemo(
    () =>
      repo.refs.filter(
        (ref) => ref.kind === 'remote' && ref.name.toLowerCase().includes(search.toLowerCase()),
      ),
    [repo.refs, search],
  );
  const tags = useMemo(
    () =>
      repo.refs.filter((ref) => ref.kind === 'tag' && ref.name.toLowerCase().includes(search.toLowerCase())),
    [repo.refs, search],
  );
  const visibleStashes = stashEntries.filter((entry) =>
    entry.message.toLowerCase().includes(search.toLowerCase()),
  );
  // The current branch cannot be deleted, so it never joins a multi-selection.
  const selectableNames = useMemo(
    () => locals.filter((ref) => !ref.isCurrent).map((ref) => ref.name),
    [locals],
  );
  const selectedNames = multi.orderedSelected(selectableNames);

  useEffect(() => {
    if (multi.count === 0) return;
    const allowed = new Set(selectableNames);
    const stale = [...multi.selected].filter((name) => !allowed.has(name));
    if (stale.length > 0) multi.removeMany(stale);
  }, [selectableNames, multi]);

  const toggleGroup = (id: string) => setCollapsedGroups((all) => toggleValue(all, id));

  const localSections = useMemo(() => {
    if (!groupByDir) return [{ dir: '', refs: locals }];
    const map = new Map<string, GitRef[]>();
    for (const ref of locals) {
      const slash = ref.name.lastIndexOf('/');
      const dir = slash === -1 ? '' : ref.name.slice(0, slash + 1);
      const bucket = map.get(dir);
      if (bucket) bucket.push(ref);
      else map.set(dir, [ref]);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([dir, refs]) => ({ dir, refs }));
  }, [locals, groupByDir]);

  const toggleFavorite = (name: string) => {
    setFavorites((current) =>
      current.includes(name) ? current.filter((item) => item !== name) : [...current, name],
    );
  };

  const openRefMenu = (event: MouseEvent, ref: GitRef) => {
    event.preventDefault();
    event.stopPropagation();
    const entries: MenuEntry[] = [];
    const current = repo.branch ?? 'HEAD';
    if (ref.kind === 'local') {
      const favorite = favorites.includes(ref.name);
      entries.push(
        { label: 'Checkout', icon: 'git-branch', onSelect: () => void useGit.getState().checkout(ref.name) },
        {
          label: `Checkout and Rebase onto ${current}`,
          icon: 'git-merge',
          disabled: ref.isCurrent,
          onSelect: () => void useGit.getState().checkoutRebase(ref.name),
        },
        {
          label: 'New Branch From…',
          icon: 'branch-plus',
          onSelect: () => void useGit.getState().createBranch(ref.name),
        },
        {
          label: `Merge into ${current}`,
          icon: 'git-merge',
          disabled: ref.isCurrent,
          onSelect: () => void useGit.getState().merge(ref.name),
        },
        {
          label: `Rebase ${current} onto This`,
          icon: 'git-merge',
          disabled: ref.isCurrent,
          onSelect: () => void useGit.getState().rebase(ref.name),
        },
        { separator: true },
        {
          label: 'Compare with Current Branch',
          icon: 'columns',
          disabled: ref.isCurrent,
          onSelect: () => useGit.getState().openCompare({ base: repo.branch ?? 'HEAD', head: ref.name }),
        },
        {
          label: 'Compare with Working Tree',
          icon: 'columns',
          onSelect: () => useGit.getState().openCompare({ base: ref.name, workingTree: true }),
        },
        {
          label: 'Push Branch',
          icon: 'cloud-upload',
          onSelect: () =>
            void useGit
              .getState()
              .runAction(
                GIT_METHODS.push,
                { branch: ref.name, setUpstream: !ref.upstream },
                `Pushed ${ref.name}.`,
              ),
        },
        {
          label: 'Checkout in New Worktree…',
          icon: 'folder-plus',
          onSelect: () => void useGit.getState().addWorktree(ref.name),
        },
        { separator: true },
        {
          label: favorite ? 'Remove from Favorites' : 'Add to Favorites',
          icon: 'star',
          onSelect: () => toggleFavorite(ref.name),
        },
        {
          label: 'Rename…',
          icon: 'edit',
          onSelect: () => void useGit.getState().renameBranch(ref.name),
        },
        {
          label: 'Delete Branch',
          icon: 'trash',
          danger: true,
          disabled: ref.isCurrent,
          onSelect: () => void useGit.getState().deleteBranch(ref.name),
        },
        {
          label: 'Force Delete Branch',
          icon: 'trash',
          danger: true,
          disabled: ref.isCurrent,
          onSelect: () => void useGit.getState().deleteBranch(ref.name, undefined, true),
        },
      );
    } else if (ref.kind === 'remote') {
      const remoteName = ref.name.split('/')[0] ?? 'origin';
      entries.push(
        {
          label: 'Checkout as Local Branch',
          icon: 'git-branch',
          onSelect: () => void useGit.getState().checkout(ref.name),
        },
        {
          label: `Fetch ${remoteName}`,
          icon: 'refresh',
          onSelect: () =>
            void useGit
              .getState()
              .runAction(GIT_METHODS.fetch, { remote: remoteName }, `Fetched ${remoteName}.`),
        },
        {
          label: 'Compare with Current Branch',
          icon: 'columns',
          onSelect: () => useGit.getState().openCompare({ base: repo.branch ?? 'HEAD', head: ref.name }),
        },
        {
          label: 'Compare with Working Tree',
          icon: 'columns',
          onSelect: () => useGit.getState().openCompare({ base: ref.name, workingTree: true }),
        },
        { separator: true },
        {
          label: 'Delete Remote Branch',
          icon: 'trash',
          danger: true,
          onSelect: () =>
            void useGit.getState().deleteBranch(ref.name, {
              remote: remoteName,
              remoteBranch: ref.name.split('/').slice(1).join('/'),
            }),
        },
      );
    } else {
      entries.push(
        {
          label: 'Checkout (detached)',
          icon: 'git-branch',
          onSelect: () => void useGit.getState().checkout(ref.name),
        },
        {
          label: 'Compare with Current Branch',
          icon: 'columns',
          onSelect: () => useGit.getState().openCompare({ base: repo.branch ?? 'HEAD', head: ref.name }),
        },
        {
          label: 'Delete Tag',
          icon: 'trash',
          danger: true,
          onSelect: () => void useGit.getState().deleteTag(ref.name),
        },
      );
    }
    entries.push(
      { separator: true },
      { label: 'Copy Name', icon: 'copy', onSelect: () => void useGit.getState().copy(ref.name) },
    );
    setMenu({ x: event.clientX, y: event.clientY, entries });
  };

  const openStashMenu = (event: MouseEvent, entry: GitStashEntry) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({
      x: event.clientX,
      y: event.clientY,
      entries: [
        {
          label: 'Apply',
          icon: 'arrow-down',
          onSelect: () => void useGit.getState().stashAction('apply', entry.index),
        },
        {
          label: 'Pop',
          icon: 'arrow-up',
          onSelect: () => void useGit.getState().stashAction('pop', entry.index),
        },
        {
          label: 'Drop',
          icon: 'trash',
          danger: true,
          onSelect: () => void useGit.getState().stashAction('drop', entry.index),
        },
      ],
    });
  };

  const filterTo = (ref: GitRef) => {
    void useGit.getState().loadLog({ all: false, branch: ref.name, unpushed: false });
  };

  // "All branches" and "Unpushed" own the selection while they are active.
  const isSelected = (name: string) => !filter.all && !filter.unpushed && filter.branch === name;

  const renderLocalRow = (ref: GitRef) => {
    // Favorites float to the top and keep a filled star; the rest reveal one on hover.
    const favorite = favorites.includes(ref.name);
    const checked = multi.isSelected(ref.name);
    return (
      <div
        key={ref.fullName}
        className={`git-ref-row ${isSelected(ref.name) ? 'selected' : ''} ${checked ? 'checked' : ''}`}
        onMouseDown={(event) => {
          if (event.shiftKey) event.preventDefault();
        }}
        onClick={(event) => {
          if (event.shiftKey || event.metaKey || event.ctrlKey) {
            if (!ref.isCurrent) multi.clickRow(event, ref.name, selectableNames);
            return;
          }
          if (ref.isCurrent) multi.clear();
          else multi.clickRow(event, ref.name, selectableNames);
          filterTo(ref);
        }}
        onDoubleClick={() => void useGit.getState().checkout(ref.name)}
        onContextMenu={(event) => {
          if (selectedNames.length > 0 && multi.isSelected(ref.name)) {
            event.preventDefault();
            event.stopPropagation();
            setMenu({
              x: event.clientX,
              y: event.clientY,
              entries: [
                {
                  label: `Delete ${selectedNames.length} Branches`,
                  icon: 'trash',
                  danger: true,
                  onSelect: () => void useGit.getState().deleteBranches(selectedNames),
                },
                {
                  label: `Force Delete ${selectedNames.length} Branches`,
                  icon: 'trash',
                  danger: true,
                  onSelect: () => void useGit.getState().deleteBranches(selectedNames, true),
                },
                {
                  label: 'Copy Branch Names',
                  icon: 'copy',
                  onSelect: () =>
                    void useGit
                      .getState()
                      .copy(selectedNames.join('\n'), `Copied ${selectedNames.length} branch names.`),
                },
                { separator: true },
                { label: 'Clear Selection', icon: 'close', onSelect: () => multi.clear() },
              ],
            });
            return;
          }
          if (multi.count > 0) multi.clear();
          openRefMenu(event, ref);
        }}
        title={[ref.subject, ref.authorEmail ? `last commit by ${ref.authorEmail}` : '']
          .filter(Boolean)
          .join(' — ')}
      >
        <span
          className="git-ref-check"
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <Checkbox
            checked={checked}
            onChange={(_next, event) => {
              if (ref.isCurrent) return;
              if (event.shiftKey) multi.rangeTo(ref.name, selectableNames);
              else multi.toggle(ref.name);
            }}
            label={`Select branch ${ref.name}`}
          />
        </span>
        {ref.isCurrent ? <span className="current-dot" /> : <span className="ref-spacer" />}
        <Icon name="git-branch" size={13} />
        <span className="name">{ref.name}</span>
        {!ref.isCurrent && (
          <button
            type="button"
            className={`lat-iconbtn git-ref-star ${favorite ? 'on' : ''}`}
            title={favorite ? 'Remove from favorites' : 'Add to favorites'}
            onClick={(event) => {
              event.stopPropagation();
              toggleFavorite(ref.name);
            }}
            onDoubleClick={(event) => event.stopPropagation()}
          >
            <Icon name="star" size={11} />
          </button>
        )}
        {ref.ahead > 0 && <span className="track up">↑{ref.ahead}</span>}
        {ref.behind > 0 && <span className="track down">↓{ref.behind}</span>}
      </div>
    );
  };

  return (
    <>
      <div className="git-refs">
        <div className="git-refs-search">
          <SearchInput
            value={search}
            onChange={(value) => useGit.getState().setText('refSearch', value)}
            placeholder="Filter branches"
          />
        </div>
        {selectedNames.length > 0 && (
          <div className="git-refs-selection">
            <span className="git-log-selected">{selectedNames.length} selected</span>
            <button
              type="button"
              className="lat-btn"
              title="Delete the selected branches"
              onClick={() => void useGit.getState().deleteBranches(selectedNames)}
            >
              <Icon name="trash" size={12} /> Delete
            </button>
            <button
              type="button"
              className="lat-btn"
              title="Force delete the selected branches"
              onClick={() => void useGit.getState().deleteBranches(selectedNames, true)}
            >
              Force
            </button>
            <IconButton icon="close" label="Clear selection" onClick={multi.clear} />
          </div>
        )}
        <div className="lat-side-body flush">
          <div
            className={`git-ref-row ${filter.unpushed ? 'selected' : ''}`}
            onClick={() => void useGit.getState().loadLog({ all: false, branch: null, unpushed: true })}
            title="Commits that are not on the upstream yet"
          >
            <Icon name="arrow-up" size={13} />
            <span className="name">Unpushed</span>
            {repo.upstream ? (
              <span className="count">{repo.ahead}</span>
            ) : (
              <span className="count faint">no upstream</span>
            )}
          </div>
          <div
            className={`git-ref-row ${filter.all ? 'selected' : ''}`}
            onClick={() => void useGit.getState().loadLog({ all: true, branch: null, unpushed: false })}
          >
            <Icon name="layers" size={13} />
            <span className="name">All branches</span>
          </div>

          <Group
            id="local"
            title={mineOnly ? 'Local · mine' : 'Local'}
            count={locals.length}
            closed={collapsedGroups.includes('local')}
            onToggle={() => toggleGroup('local')}
          >
            {locals.length === 0 && (
              <div className="git-ref-empty">
                {mineOnly ? 'No branches authored by you.' : 'No branches match the filter.'}
              </div>
            )}
            {localSections.map((section) => (
              <div key={section.dir || 'root'} className="git-ref-section">
                {groupByDir && section.dir && (
                  <div className="git-ref-dir" title={section.dir}>
                    <Icon name="folder" size={11} />
                    <span>{section.dir}</span>
                  </div>
                )}
                {section.refs.map(renderLocalRow)}
              </div>
            ))}
          </Group>

          {repo.remotes.length > 0 && (
            <Group
              id="remotes"
              title="Remotes"
              count={repo.remotes.length}
              closed={collapsedGroups.includes('remotes')}
              onToggle={() => toggleGroup('remotes')}
            >
              {repo.remotes.map((remote) => (
                <div
                  key={remote.name}
                  className="git-ref-row"
                  title={remote.url}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setMenu({
                      x: event.clientX,
                      y: event.clientY,
                      entries: [
                        {
                          label: `Fetch ${remote.name}`,
                          icon: 'refresh',
                          onSelect: () =>
                            void useGit
                              .getState()
                              .runAction(
                                GIT_METHODS.fetch,
                                { remote: remote.name },
                                `Fetched ${remote.name}.`,
                              ),
                        },
                        {
                          label: 'Copy URL',
                          icon: 'copy',
                          onSelect: () => void useGit.getState().copy(remote.url),
                        },
                      ],
                    });
                  }}
                >
                  <span className="ref-spacer" />
                  <Icon name="globe" size={12} style={{ color: 'var(--lat-cyan)' }} />
                  <span className="name">{remote.name}</span>
                  <span className="track">{remote.url.replace(/^.*[:/]/, '').replace(/\.git$/, '')}</span>
                </div>
              ))}
            </Group>
          )}

          {remotes.length > 0 && (
            <Group
              id="remote branches"
              title="Remote Branches"
              count={remotes.length}
              closed={collapsedGroups.includes('remote branches')}
              onToggle={() => toggleGroup('remote branches')}
            >
              {remotes.map((ref) => (
                <div
                  key={ref.fullName}
                  className={`git-ref-row ${isSelected(ref.name) ? 'selected' : ''}`}
                  onClick={() => filterTo(ref)}
                  onContextMenu={(event) => openRefMenu(event, ref)}
                  title={ref.subject}
                >
                  <span className="ref-spacer" />
                  <Icon name="cloud-download" size={12} style={{ color: 'var(--lat-cyan)' }} />
                  <span className="name">{ref.name}</span>
                </div>
              ))}
            </Group>
          )}

          {tags.length > 0 && (
            <Group
              id="tags"
              title="Tags"
              count={tags.length}
              closed={collapsedGroups.includes('tags')}
              onToggle={() => toggleGroup('tags')}
            >
              {tags.map((ref) => (
                <div
                  key={ref.fullName}
                  className={`git-ref-row ${isSelected(ref.name) ? 'selected' : ''}`}
                  onClick={() => filterTo(ref)}
                  onContextMenu={(event) => openRefMenu(event, ref)}
                >
                  <span className="ref-spacer" />
                  <Icon name="tag" size={12} style={{ color: 'var(--lat-amber)' }} />
                  <span className="name">{ref.name}</span>
                </div>
              ))}
            </Group>
          )}

          {worktrees.length > 0 && (
            <Group
              id="worktrees"
              title="Worktrees"
              count={worktrees.length}
              closed={collapsedGroups.includes('worktrees')}
              onToggle={() => toggleGroup('worktrees')}
            >
              {worktrees.map((worktree) => (
                <div
                  key={worktree.path}
                  className="git-ref-row git-worktree-row"
                  title={worktree.path}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setMenu({
                      x: event.clientX,
                      y: event.clientY,
                      entries: [
                        {
                          label: 'Copy Path',
                          icon: 'copy',
                          onSelect: () => void useGit.getState().copy(worktree.path),
                        },
                        ...(worktree.isMain
                          ? []
                          : ([
                              {
                                label: 'Remove Worktree…',
                                icon: 'trash',
                                danger: true,
                                onSelect: () => void useGit.getState().removeWorktree(worktree.path),
                              },
                            ] as MenuEntry[])),
                      ],
                    });
                  }}
                >
                  <span className="ref-spacer" />
                  <Icon name="folder" size={12} style={{ color: 'var(--lat-fg-dim)' }} />
                  <span className="name">{fileName(worktree.path) || worktree.path}</span>
                  <span className="track">{worktree.branch ?? (worktree.detached ? 'detached' : '')}</span>
                </div>
              ))}
            </Group>
          )}

          {visibleStashes.length > 0 && (
            <Group
              id="stashes"
              title="Stashes"
              count={visibleStashes.length}
              closed={collapsedGroups.includes('stashes')}
              onToggle={() => toggleGroup('stashes')}
            >
              {visibleStashes.map((entry) => (
                <div
                  key={entry.ref}
                  className="git-ref-row"
                  onContextMenu={(event) => openStashMenu(event, entry)}
                  title={`${entry.message} — ${displayTime(entry.time)}`}
                  onDoubleClick={() => void useGit.getState().stashAction('apply', entry.index)}
                >
                  <span className="ref-spacer" />
                  <Icon name="stash" size={12} style={{ color: 'var(--lat-orange)' }} />
                  <span className="name">{entry.message}</span>
                  <span className="track">{displayTime(entry.time)}</span>
                </div>
              ))}
            </Group>
          )}
        </div>
        <div className="git-refs-footer">
          <button
            type="button"
            className="lat-iconbtn"
            title="New branch"
            onClick={() => void useGit.getState().createBranch()}
          >
            <Icon name="branch-plus" size={14} />
          </button>
          <button
            type="button"
            className="lat-iconbtn"
            title="Fetch all remotes"
            onClick={() => void useGit.getState().runAction(GIT_METHODS.fetch, {}, 'Fetched.')}
          >
            <Icon name="refresh" size={14} />
          </button>
          <button
            type="button"
            className="lat-iconbtn"
            title="Add a remote"
            onClick={() => void useGit.getState().addRemote()}
          >
            <Icon name="globe" size={14} />
          </button>
          <button
            type="button"
            className="lat-iconbtn"
            title="New worktree"
            onClick={() => void useGit.getState().addWorktree()}
          >
            <Icon name="folder-plus" size={14} />
          </button>
          <span className="grow" />
          <button
            type="button"
            className={`lat-iconbtn ${mineOnly ? 'on' : ''}`}
            title="Show only branches I authored"
            onClick={() => setMineOnly(!mineOnly)}
          >
            <Icon name="user" size={14} />
          </button>
          <button
            type="button"
            className={`lat-iconbtn ${groupByDir ? 'on' : ''}`}
            title="Group branches by directory"
            onClick={() => setGroupByDir(!groupByDir)}
          >
            <Icon name="folder" size={14} />
          </button>
        </div>
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} entries={menu.entries} onClose={() => setMenu(null)} />}
    </>
  );
}

function Group({
  id,
  title,
  count,
  closed,
  onToggle,
  children,
}: {
  id: string;
  title: string;
  count: number;
  closed: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="git-ref-group">
      <button
        type="button"
        className="lat-group-title git-ref-group-head"
        aria-expanded={!closed}
        title={`${closed ? 'Expand' : 'Collapse'} ${id}`}
        onClick={onToggle}
      >
        <Icon name={closed ? 'chevron-right' : 'chevron-down'} size={11} />
        <span>{title}</span>
        <span className="count">{count}</span>
        <span className="grow" />
      </button>
      {!closed && children}
    </div>
  );
}
