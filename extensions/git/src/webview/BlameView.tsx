import { useMemo, useRef } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { GitBlameLine } from '@lattice/protocol';
import { EmptyState, Icon, IconButton, Loading, type MenuEntry } from '@lattice/ui/core';
import { useMenu } from './rowList';
import { useGit } from './store';
import { displayTime, fileName, shortSha } from './format';

export function BlameView() {
  // Subscribed so toggling relative dates repaints the rows, which format from the module.
  useGit((state) => state.config.ui.relativeDates);
  const blame = useGit((state) => state.blame);
  const loading = useGit((state) => state.blameLoading);
  const tabs = useGit((state) => state.tabs);
  const activeTab = useGit((state) => state.activeTab);
  const tab = tabs.find((item) => item.id === activeTab);
  const path = tab?.kind === 'blame' ? tab.path : '';
  const scrollRef = useRef<HTMLDivElement>(null);
  const { menu, openMenu } = useMenu();

  const lineEntries = (line: GitBlameLine): MenuEntry[] => [
    {
      label: 'Show in Commits',
      icon: 'git-commit',
      disabled: line.uncommitted,
      onSelect: () => void useGit.getState().handleOpenView({ kind: 'commit', sha: line.sha }),
    },
    {
      label: 'Open Revision (Read-Only)',
      icon: 'lock',
      disabled: line.uncommitted,
      onSelect: () => void useGit.getState().openInEditor(path, line.sha, true),
    },
    {
      label: 'Open File',
      icon: 'file',
      onSelect: () => void useGit.getState().openInEditor(path),
    },
    { separator: true },
    {
      label: 'Copy Commit Hash',
      icon: 'copy',
      disabled: line.uncommitted,
      onSelect: () => void useGit.getState().copy(line.sha),
    },
    {
      label: 'Copy Line',
      icon: 'copy',
      onSelect: () => void useGit.getState().copy(line.content),
    },
  ];

  const virtualizer = useVirtualizer({
    count: blame?.lines.length ?? 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 20,
    overscan: 30,
  });

  const colors = useMemo(() => {
    const map = new Map<string, string>();
    for (const line of blame?.lines ?? []) {
      if (map.has(line.sha)) continue;
      let hue = 0;
      for (let i = 0; i < Math.min(line.sha.length, 8); i++) {
        hue = (hue * 31 + line.sha.charCodeAt(i)) % 360;
      }
      map.set(line.sha, `hsla(${hue}, 55%, 52%, 0.1)`);
    }
    return map;
  }, [blame]);

  if (!blame) {
    return (
      <div className="git-blame">
        {loading ? (
          <Loading label="Loading blame…" />
        ) : (
          <EmptyState icon="user" title="No blame data" hint="Open a file and run Lattice Git: Blame File." />
        )}
      </div>
    );
  }

  return (
    <div className="git-blame">
      <div className="git-diff-head">
        <Icon name="user" size={13} />
        <span className="git-diff-path">{fileName(path)}</span>
        <span className="git-diff-scope">{blame.lines.length} lines</span>
        <span className="grow" />
        <IconButton icon="file" label="Open file" onClick={() => void useGit.getState().openInEditor(path)} />
      </div>
      <div className="git-blame-scroll" ref={scrollRef}>
        {loading && (
          <div className="git-blame-loading">
            <span className="lat-spinner small" />
          </div>
        )}
        <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const line = blame.lines[virtualRow.index]!;
            const previous = blame.lines[virtualRow.index - 1];
            const firstOfGroup = !previous || previous.sha !== line.sha;
            return (
              <div
                key={virtualRow.index}
                className={`git-blame-row ${firstOfGroup ? 'first' : ''}`}
                style={{ transform: `translateY(${virtualRow.start}px)` }}
              >
                <button
                  type="button"
                  className="git-blame-gutter"
                  style={{ background: firstOfGroup ? colors.get(line.sha) : undefined }}
                  title={`${line.author} — ${line.summary}`}
                  onClick={() =>
                    !line.uncommitted &&
                    void useGit.getState().handleOpenView({ kind: 'commit', sha: line.sha })
                  }
                  onContextMenu={(event) => {
                    openMenu(event, lineEntries(line));
                  }}
                >
                  {firstOfGroup ? (
                    <>
                      <span className="sha">{line.uncommitted ? 'uncommitted' : shortSha(line.sha)}</span>
                      <span className="author">{line.author}</span>
                      <span className="age">{displayTime(line.time)}</span>
                    </>
                  ) : (
                    <span className="sha faint">{shortSha(line.sha)}</span>
                  )}
                </button>
                <span className="git-blame-lineno">{line.line}</span>
                <span className="git-blame-code">{line.content || ' '}</span>
              </div>
            );
          })}
        </div>
      </div>
      {menu}
    </div>
  );
}
