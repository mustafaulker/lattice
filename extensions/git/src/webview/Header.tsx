import {
  GIT_METHODS,
  formatAutoFetchInterval,
  type GitAutoFetchMode,
  type GitAutoFetchTags,
  type GitRepoState,
} from '@lattice/protocol';
import { Button, Icon, IconButton, type MenuEntry } from '@lattice/ui/core';
import { useMenu } from './rowList';
import { useGit } from './store';
import { autoFetchSummary, displayTime, hostingNouns } from './format';

const INTERVAL_PRESETS = [60, 180, 300, 600, 900, 1800];

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** The branch that others are compared with: `main` and the like, or the upstream of one of them. */
function mainlineOf(repo: GitRepoState): string {
  const names = new Set(repo.refs.map((ref) => ref.name));
  const candidates = ['main', 'master', 'develop', 'trunk'].flatMap((name) => [name, `origin/${name}`]);
  return (
    candidates.find((name) => names.has(name) && name !== repo.branch) ??
    repo.upstream ??
    repo.branch ??
    'HEAD'
  );
}

export function Header() {
  const repo = useGit((state) => state.repo)!;
  const config = useGit((state) => state.config);
  const autoFetchStatus = useGit((state) => state.autoFetchStatus);
  const busy = useGit((state) => state.busy);
  const stashEntries = useGit((state) => state.stashEntries);
  const hosting = useGit((state) => state.hostingProject);
  const nouns = hostingNouns(hosting?.kind);
  const { menu, openMenu } = useMenu();

  const autoFetch = config.autoFetch;
  const updateConfig = (key: string, value: unknown) => void useGit.getState().updateConfig(key, value);
  const setAutoFetch = (mode: GitAutoFetchMode) => updateConfig('autoFetch', mode);
  const setAutoFetchTags = (tags: GitAutoFetchTags) => updateConfig('autoFetchTags', tags);
  const radio = (label: string, active: boolean) => (active ? `● ${label}` : label);

  const pull = (mode: 'merge' | 'rebase' | 'ff-only') =>
    void useGit.getState().runAction(GIT_METHODS.pull, { mode }, 'Pulled.');

  const push = (params: Record<string, unknown>, success: string) =>
    void useGit.getState().runAction(GIT_METHODS.push, params, success);

  const branchEntries: MenuEntry[] = [
    ...repo.refs
      .filter((ref) => ref.kind === 'local')
      .sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent) || a.name.localeCompare(b.name))
      .map<MenuEntry>((ref) => ({
        label: ref.isCurrent ? `● ${ref.name}` : ref.name,
        icon: 'git-branch',
        disabled: ref.isCurrent,
        onSelect: () => void useGit.getState().checkout(ref.name),
      })),
    { separator: true },
    { label: 'New Branch…', icon: 'branch-plus', onSelect: () => void useGit.getState().createBranch() },
    {
      label: 'Rename Current Branch…',
      icon: 'edit',
      disabled: !repo.branch,
      onSelect: () => repo.branch && void useGit.getState().renameBranch(repo.branch),
    },
    {
      label: 'Compare Branches',
      icon: 'columns',
      onSelect: () => useGit.getState().openCompare({ base: mainlineOf(repo), head: repo.branch ?? 'HEAD' }),
    },
    { separator: true },
    {
      label: 'Force Push (with lease)…',
      icon: 'cloud-upload',
      danger: true,
      onSelect: () =>
        void useGit.getState().runAction(GIT_METHODS.push, { forceWithLease: true }, 'Force push completed.'),
    },
    ...(repo.operation
      ? ([
          { separator: true },
          {
            label: `Continue ${repo.operation}`,
            icon: 'play',
            onSelect: () => void useGit.getState().continueOperation(),
          },
          ...(repo.operation !== 'merge'
            ? ([
                {
                  label: `Skip ${repo.operation}`,
                  icon: 'arrow-down',
                  onSelect: () => void useGit.getState().skipOperation(),
                },
              ] as MenuEntry[])
            : []),
          {
            label: `Abort ${repo.operation}`,
            icon: 'stop',
            danger: true,
            onSelect: () =>
              void useGit.getState().runAction(GIT_METHODS.abortOperation, {}, 'Operation aborted.'),
          },
        ] as MenuEntry[])
      : []),
  ];

  const pullEntries: MenuEntry[] = [
    { label: 'Pull with merge', icon: 'git-merge', onSelect: () => pull('merge') },
    { label: 'Pull with rebase', icon: 'git-merge', onSelect: () => pull('rebase') },
    { label: 'Pull fast-forward only', icon: 'arrow-down', onSelect: () => pull('ff-only') },
  ];

  const pushEntries: MenuEntry[] = [
    { label: 'Push', icon: 'cloud-upload', onSelect: () => push({}, 'Pushed.') },
    { label: 'Push Tags (--tags)', icon: 'tag', onSelect: () => push({ allTags: true }, 'Pushed tags.') },
    { label: 'Push with Follow Tags', icon: 'tag', onSelect: () => push({ tags: true }, 'Pushed.') },
    ...(repo.remotes.length > 0 ? ([{ separator: true }] as MenuEntry[]) : []),
    ...repo.remotes.map<MenuEntry>((remote) => ({
      label: `Push to ${remote.name}`,
      icon: 'globe',
      onSelect: () => push({ remote: remote.name }, `Pushed to ${remote.name}.`),
    })),
    { separator: true },
    {
      label: 'Force Push (with lease)…',
      icon: 'cloud-upload',
      danger: true,
      onSelect: () => push({ forceWithLease: true }, 'Force push completed.'),
    },
  ];

  const intervalOptions = [...new Set([...INTERVAL_PRESETS, autoFetch.interval])].sort((a, b) => a - b);
  const fetchEntries: MenuEntry[] = [
    {
      label: 'Fetch All Remotes Now',
      icon: 'cloud-download',
      onSelect: () => void useGit.getState().runAction(GIT_METHODS.fetch, {}, 'Fetched.'),
    },
    { separator: true },
    {
      label: `Auto Fetch: ${autoFetch.mode === 'off' ? 'Off' : autoFetch.mode === 'all' ? 'All remotes' : 'Default remote'}`,
      icon: 'refresh',
      children: [
        {
          label: radio('Default remote', autoFetch.mode === 'default'),
          onSelect: () => setAutoFetch('default'),
        },
        { label: radio('All remotes', autoFetch.mode === 'all'), onSelect: () => setAutoFetch('all') },
        { label: radio('Off', autoFetch.mode === 'off'), onSelect: () => setAutoFetch('off') },
      ],
    },
    {
      label: `Every ${formatAutoFetchInterval(autoFetch.interval)}`,
      icon: 'clock',
      children: [
        ...intervalOptions.map<MenuEntry>((seconds) => ({
          label: radio(
            `${formatAutoFetchInterval(seconds)}${INTERVAL_PRESETS.includes(seconds) ? '' : ' (custom)'}`,
            autoFetch.interval === seconds,
          ),
          onSelect: () => updateConfig('autoFetchInterval', seconds),
        })),
        { separator: true },
        {
          label: 'Custom Interval…',
          icon: 'settings',
          onSelect: () => void useGit.getState().openSettings('lattice.git.autoFetchInterval'),
        },
      ],
    },
    {
      label: 'Fetch Tags',
      icon: 'tag',
      children: [
        {
          label: radio('Reachable tags (auto)', autoFetch.tags === 'auto'),
          onSelect: () => setAutoFetchTags('auto'),
        },
        {
          label: radio('All tags (--tags)', autoFetch.tags === 'all'),
          onSelect: () => setAutoFetchTags('all'),
        },
        {
          label: radio('No tags (--no-tags)', autoFetch.tags === 'none'),
          onSelect: () => setAutoFetchTags('none'),
        },
      ],
    },
    {
      label: radio('Prune deleted remote branches', autoFetch.prune),
      icon: 'trash',
      onSelect: () => updateConfig('autoFetchPrune', !autoFetch.prune),
    },
  ];
  if (autoFetchStatus.lastError) {
    fetchEntries.push(
      { separator: true },
      {
        label: `Last auto fetch failed: ${truncate(autoFetchStatus.lastError, 60)}`,
        icon: 'warning',
        disabled: true,
        onSelect: () => undefined,
      },
    );
  }
  fetchEntries.push(
    { separator: true },
    {
      label: 'Auto Fetch Settings…',
      icon: 'settings',
      onSelect: () => void useGit.getState().openSettings('lattice.git.autoFetch'),
    },
  );

  const stashEntriesMenu: MenuEntry[] = [
    { label: 'Stash Changes…', icon: 'stash', onSelect: () => void useGit.getState().stashPush() },
    {
      label: 'Stash Changes (Include Untracked)…',
      icon: 'stash',
      onSelect: () => void useGit.getState().stashPush(true),
    },
    {
      label: 'Pop Latest',
      icon: 'arrow-up',
      disabled: stashEntries.length === 0,
      onSelect: () => void useGit.getState().stashAction('pop', stashEntries[0]),
    },
    {
      label: 'Apply Latest',
      icon: 'arrow-down',
      disabled: stashEntries.length === 0,
      onSelect: () => void useGit.getState().stashAction('apply', stashEntries[0]),
    },
    {
      label: 'Drop Latest',
      icon: 'trash',
      danger: true,
      disabled: stashEntries.length === 0,
      onSelect: () => void useGit.getState().stashAction('drop', stashEntries[0]),
    },
    ...(stashEntries.length > 0 ? ([{ separator: true }] as MenuEntry[]) : []),
    ...stashEntries.slice(0, 8).map<MenuEntry>((entry) => ({
      label: `${entry.message} · ${displayTime(entry.time)}`,
      icon: 'stash',
      onSelect: () => void useGit.getState().stashAction('apply', entry),
    })),
  ];

  return (
    <div className="git-header">
      <button
        type="button"
        className="lat-pill git-repo-pill"
        title={repo.root}
        onClick={(event) =>
          openMenu(event, [
            {
              label: 'Copy Repository Path',
              icon: 'copy',
              onSelect: () => void useGit.getState().copy(repo.root),
            },
            {
              label: 'Open Git Console',
              icon: 'terminal',
              onSelect: () => void useGit.getState().openConsole(),
            },
            {
              label: 'Apply Patch…',
              icon: 'save',
              onSelect: () => void useGit.getState().applyPatch(),
            },
            {
              label: 'Refresh',
              icon: 'refresh',
              onSelect: () => void useGit.getState().refreshAll(true),
            },
          ])
        }
      >
        <Icon name="git-branch" size={13} />
        <span>{repo.name}</span>
        <span className="sub">{repo.detached ? `HEAD ${repo.head?.slice(0, 7)}` : repo.branch}</span>
        <Icon name="chevron-down" size={11} />
      </button>

      <div className="divider" />
      <IconButton
        icon="cloud-download"
        label={`Fetch all remotes — ${autoFetchSummary(autoFetch, autoFetchStatus)}`}
        active={autoFetchStatus.running}
        onClick={() => void useGit.getState().runAction(GIT_METHODS.fetch, {}, 'Fetched.')}
      />
      <IconButton
        icon="chevron-down"
        size={11}
        label="Fetch options and auto fetch settings"
        onClick={(event) => openMenu(event, fetchEntries)}
      />
      <Button
        variant={repo.ahead === 0 && repo.behind > 0 ? 'primary' : 'ghost'}
        icon="arrow-down"
        count={repo.behind || undefined}
        title={`Fetch and integrate upstream changes (${config.pullMode})`}
        onClick={() => pull(config.pullMode)}
      >
        Pull
      </Button>
      <IconButton
        icon="chevron-down"
        size={11}
        label="Pull options"
        onClick={(event) => openMenu(event, pullEntries)}
      />
      <Button
        variant={repo.ahead > 0 ? 'primary' : 'ghost'}
        icon="arrow-up"
        count={repo.ahead || undefined}
        title="Push local commits to the upstream"
        onClick={() => push({}, 'Pushed.')}
      >
        Push
      </Button>
      <IconButton
        icon="chevron-down"
        size={11}
        label="Push options"
        onClick={(event) => openMenu(event, pushEntries)}
      />

      <div className="divider" />
      <Button
        icon="git-branch"
        title="Switch, create or delete a branch"
        onClick={(event) => openMenu(event, branchEntries)}
      >
        {repo.branch ?? 'detached'}
        <Icon name="chevron-down" size={11} />
      </Button>
      <Button
        icon="stash"
        title="Stash or restore uncommitted changes"
        onClick={(event) => openMenu(event, stashEntriesMenu)}
      >
        Stash
        {stashEntries.length > 0 && <span className="count">{stashEntries.length}</span>}
      </Button>
      {hosting && (
        <>
          <div className="divider" />
          <Button
            icon="git-pull-request"
            className="git-header-hosting"
            title={`${nouns.reviews} on ${hosting.host}/${hosting.path}`}
            aria-label={nouns.reviews}
            onClick={() => useGit.getState().openHosting('reviews')}
          >
            <span className="label">{nouns.reviews}</span>
          </Button>
          <Button
            icon="pipeline"
            className="git-header-hosting"
            title={`${nouns.pipelines} on ${hosting.host}/${hosting.path}`}
            aria-label={nouns.pipelines}
            onClick={() => useGit.getState().openHosting('pipelines')}
          >
            <span className="label">{nouns.pipelines}</span>
          </Button>
        </>
      )}

      <div className="grow" />
      {repo.operation && !busy && (
        <span className="git-header-operation">
          <button
            type="button"
            className="lat-btn primary"
            title={`Continue the ${repo.operation} in progress`}
            onClick={() => void useGit.getState().continueOperation()}
          >
            <Icon name="play" size={11} /> Continue
          </button>
          {repo.operation !== 'merge' && (
            <button
              type="button"
              className="lat-btn"
              title={`Skip the current commit in the ${repo.operation}`}
              onClick={() => void useGit.getState().skipOperation()}
            >
              Skip
            </button>
          )}
          <button
            type="button"
            className="lat-btn"
            title={`Abort the ${repo.operation} in progress`}
            onClick={() =>
              void useGit.getState().runAction(GIT_METHODS.abortOperation, {}, 'Operation aborted.')
            }
          >
            <Icon name="stop" size={11} /> Abort
          </button>
        </span>
      )}
      {(busy || repo.conflicted) && (
        <span className="git-header-status">
          {busy ? (
            <>
              <span className="lat-spinner small" /> Working…
            </>
          ) : (
            <>
              <Icon name="warning" size={12} /> Resolve conflicts
            </>
          )}
        </span>
      )}
      <IconButton icon="refresh" label="Refresh" onClick={() => void useGit.getState().refreshAll(true)} />

      {menu}
    </div>
  );
}
