import { plural } from '@lattice/protocol';
import type { QueryHistoryEntry } from '@lattice/protocol';
import { EmptyState, Icon, IconButton, Loading } from '@lattice/ui/core';
import { useDb, type HistoryTab } from './store';

export function HistoryView({ tab }: { tab: HistoryTab }) {
  const open = (entry: QueryHistoryEntry) => useDb.getState().openConsole(entry.sql, entry.connectionId);

  return (
    <div className="db-history">
      <div className="db-table-toolbar">
        <Icon name="history" size={13} />
        <span className="db-console-title">Query history</span>
        <span className="db-key-count">{tab.entries.length} entries</span>
        <span className="grow" />
        <IconButton
          icon="refresh"
          label="Reload history"
          onClick={() => void useDb.getState().loadHistory(tab.id)}
        />
        <IconButton
          icon="trash"
          label="Clear history"
          onClick={() => void useDb.getState().clearHistory(tab.id)}
        />
      </div>
      {tab.entries.length === 0 ? (
        tab.loading ? (
          <Loading label="Loading history…" />
        ) : (
          <EmptyState
            icon="history"
            title="No queries yet"
            hint="Queries you run in a console are stored locally."
          />
        )
      ) : (
        <div className="db-history-list">
          {tab.entries.map((entry) => (
            <div
              key={entry.id}
              className={`db-history-row ${entry.error ? 'error' : ''}`}
              onDoubleClick={() => open(entry)}
              title="Double-click to open in a new console"
            >
              <span className="time">{formatTime(entry.startedAt)}</span>
              <span className="sql" title={entry.sql}>
                {entry.sql.replace(/\s+/g, ' ').trim()}
              </span>
              <span className="meta">
                {plural(entry.rowCount, 'row')} · {entry.durationMs} ms
              </span>
              {entry.error ? (
                <StatusBadge kind="error" text={entry.error} />
              ) : (
                <StatusBadge kind="ok" text="ok" />
              )}
              <span className="db-history-actions">
                <button
                  type="button"
                  className="lat-iconbtn"
                  title="Open in console"
                  onClick={() => open(entry)}
                >
                  <Icon name="terminal" size={12} />
                </button>
                <button
                  type="button"
                  className="lat-iconbtn"
                  title="Copy SQL"
                  onClick={() => void useDb.getState().copy(entry.sql)}
                >
                  <Icon name="copy" size={12} />
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function StatusBadge({ kind, text }: { kind: 'ok' | 'error'; text: string }) {
  return (
    <span className={`db-history-status ${kind}`} title={text}>
      {kind === 'ok' ? 'ok' : 'error'}
    </span>
  );
}

/** Fixed 24-hour clock: a fixed-width stamp never clips in its column. */
function formatTime(value: number): string {
  return new Date(value).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}
