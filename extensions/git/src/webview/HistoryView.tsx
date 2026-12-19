import { plural } from '@lattice/protocol';
import type { GitFileHistoryEntry } from '@lattice/protocol';
import { EmptyState, Icon, IconButton, Loading, type MenuEntry } from '@lattice/ui/core';
import { useMenu, useRowList } from './rowList';
import { useGit } from './store';
import { absoluteTime, displayTime, fileName, shortSha } from './format';

export function HistoryView() {
  // Subscribed so toggling relative dates repaints the rows, which format from the module.
  useGit((state) => state.config.ui.relativeDates);
  const history = useGit((state) => state.history);
  const loading = useGit((state) => state.historyLoading);
  const tabs = useGit((state) => state.tabs);
  const activeTab = useGit((state) => state.activeTab);
  const tab = tabs.find((item) => item.id === activeTab);
  const path = tab?.kind === 'history' ? tab.path : '';
  const { menu, openMenu } = useMenu();
  const list = useRowList();

  if (!history) {
    return (
      <div className="git-history">
        {loading ? (
          <Loading label="Loading history…" />
        ) : (
          <EmptyState
            icon="history"
            title="No history"
            hint="Open a file and run Lattice Git: File History."
          />
        )}
      </div>
    );
  }

  const rowEntries = (entry: GitFileHistoryEntry): MenuEntry[] => [
    {
      label: 'Show in Commits',
      icon: 'git-commit',
      onSelect: () => void useGit.getState().handleOpenView({ kind: 'commit', sha: entry.sha }),
    },
    {
      label: 'Open Diff in New Tab',
      icon: 'external',
      onSelect: () => void useGit.getState().openDiffTab({ path, scope: 'commit', sha: entry.sha }),
    },
    { separator: true },
    {
      label: 'Open File',
      icon: 'file',
      onSelect: () => void useGit.getState().openInEditor(path),
    },
    {
      label: 'Open Revision (Read-Only)',
      icon: 'lock',
      onSelect: () => void useGit.getState().openInEditor(path, entry.sha, true),
    },
    { separator: true },
    {
      label: 'Copy Commit Hash',
      icon: 'copy',
      onSelect: () => void useGit.getState().copy(entry.sha),
    },
    {
      label: 'Copy File Path',
      icon: 'copy',
      onSelect: () => void useGit.getState().copy(path),
    },
  ];

  return (
    <div className="git-history">
      <div className="git-diff-head">
        <Icon name="history" size={13} />
        <span className="git-diff-path">{fileName(path)}</span>
        <span className="git-diff-scope">{plural(history.length, 'commit')}</span>
        <span className="grow" />
        {path && (
          <>
            <IconButton
              icon="user"
              label="Blame file"
              onClick={() => void useGit.getState().openBlame(path)}
            />
            <IconButton
              icon="file"
              label="Open file"
              onClick={() => void useGit.getState().openInEditor(path)}
            />
          </>
        )}
      </div>
      <div className="git-history-list" {...list}>
        {history.map((entry) => (
          <div
            key={entry.sha}
            data-row={entry.sha}
            tabIndex={entry === history[0] ? 0 : -1}
            className="git-history-row"
            onClick={() => void useGit.getState().handleOpenView({ kind: 'commit', sha: entry.sha })}
            onContextMenu={(event) => {
              openMenu(event, rowEntries(entry));
            }}
          >
            <span className="sha">{shortSha(entry.sha)}</span>
            <span className="subject">{entry.subject}</span>
            <span className="author">{entry.author}</span>
            <span className="date" title={absoluteTime(entry.time)}>
              {displayTime(entry.time)}
            </span>
          </div>
        ))}
      </div>
      {menu}
    </div>
  );
}
