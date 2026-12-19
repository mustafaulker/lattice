import type { GitReflogEntry } from '@lattice/protocol';
import { EmptyState, Icon, useDelayedFlag, type MenuEntry } from '@lattice/ui/core';
import { useMenu, useRowList } from './rowList';
import { useGit } from './store';
import { absoluteTime, displayTime, shortSha } from './format';

/**
 * The reflog is the safety net behind every branch update: checkouts, resets,
 * rebases and dropped stashes all leave an entry that can be turned back into a
 * branch. It is the tool window's "restore lost work" surface.
 */
export function ReflogView() {
  const entries = useGit((state) => state.reflog);
  const loading = useGit((state) => state.reflogLoading);
  const showSpinner = useDelayedFlag(loading);
  const { menu, openMenu } = useMenu();

  const list = useRowList();

  const showInLog = (entry: GitReflogEntry) => {
    useGit.getState().activateTab('log');
    void useGit.getState().selectCommit(entry.sha);
  };

  const rowEntries = (entry: GitReflogEntry): MenuEntry[] => [
    {
      label: 'Create Branch Here…',
      icon: 'branch-plus',
      onSelect: () => void useGit.getState().reflogCheckout(entry),
    },
    {
      label: 'Show in Commits',
      icon: 'git-commit',
      onSelect: () => showInLog(entry),
    },
    { separator: true },
    { label: 'Copy Hash', icon: 'copy', onSelect: () => void useGit.getState().copy(entry.sha) },
    {
      label: 'Reset --hard to Here',
      icon: 'discard',
      danger: true,
      onSelect: () => void useGit.getState().reset(entry.sha, 'hard'),
    },
  ];

  return (
    <div className="git-reflog">
      <div className="git-reflog-toolbar">
        <div className="git-reflog-title">
          <Icon name="history" size={13} />
          <span>Reflog</span>
          <span className="lat-faint">every place HEAD has been</span>
        </div>
        <span className="grow" />
        {showSpinner && <span className="lat-spinner small" />}
        <button
          type="button"
          className="lat-btn"
          title="Reload the reflog"
          onClick={() => void useGit.getState().openReflog()}
        >
          <Icon name="refresh" size={12} /> Refresh
        </button>
      </div>

      <div className="git-reflog-hint">
        <Icon name="info" size={12} />
        <span>Restore lost commits by creating a branch at an older entry; nothing is rewritten.</span>
      </div>

      {entries && entries.length > 0 ? (
        <>
          <div className="git-reflog-head">
            <span className="col-selector">Entry</span>
            <span className="col-action">Action</span>
            <span className="col-subject">Description</span>
            <span className="col-sha">SHA</span>
            <span className="col-time">When</span>
          </div>
          <div className="git-reflog-scroll" {...list}>
            {entries.map((entry) => (
              <div
                key={`${entry.selector}:${entry.sha}`}
                data-row={entry.selector}
                tabIndex={entry === entries[0] ? 0 : -1}
                className="git-reflog-row"
                onDoubleClick={() => showInLog(entry)}
                onContextMenu={(event) => {
                  openMenu(event, rowEntries(entry));
                }}
                title={entry.subject}
              >
                <span className="col-selector mono">{entry.selector}</span>
                <span className={`col-action git-reflog-action ${actionTone(entry.action)}`}>
                  {/* `merge feat/x` and `commit (initial)` would not fit. */}
                  {entry.action.split(' ')[0]}
                </span>
                <span className="col-subject">{subjectOf(entry)}</span>
                <span className="col-sha mono">{shortSha(entry.sha)}</span>
                <span className="col-time" title={absoluteTime(entry.time / 1000)}>
                  {displayTime(entry.time / 1000)}
                </span>
                <span className="col-actions">
                  <button
                    type="button"
                    tabIndex={-1}
                    className="lat-iconbtn"
                    title="Create a branch here"
                    onClick={(event) => {
                      event.stopPropagation();
                      void useGit.getState().reflogCheckout(entry);
                    }}
                  >
                    <Icon name="branch-plus" size={12} />
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    className="lat-iconbtn"
                    title="More actions"
                    onClick={(event) => {
                      event.stopPropagation();
                      openMenu(event, rowEntries(entry));
                    }}
                  >
                    <Icon name="more" size={13} />
                  </button>
                </span>
              </div>
            ))}
          </div>
        </>
      ) : (
        !loading && (
          <EmptyState
            icon="history"
            title="No reflog entries"
            hint="Commits, checkouts and resets appear here."
          />
        )
      )}

      {menu}
    </div>
  );
}

function subjectOf(entry: GitReflogEntry): string {
  const index = entry.subject.indexOf(':');
  return index === -1 ? entry.subject : entry.subject.slice(index + 1).trim();
}

function actionTone(action: string): string {
  if (action === 'commit') return 'commit';
  if (action === 'reset' || action === 'rebase') return 'danger';
  if (action === 'checkout' || action === 'branch') return 'branch';
  if (action.startsWith('stash')) return 'stash';
  return 'neutral';
}
