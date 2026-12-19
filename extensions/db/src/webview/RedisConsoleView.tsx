import { useEffect, useRef } from 'react';
import { Icon } from '@lattice/ui/core';
import { useDb, type RedisConsoleTab } from './store';

export function RedisConsoleView({ tab }: { tab: RedisConsoleTab }) {
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [tab.entries.length, tab.running]);

  /** Position in the earlier commands, with the text that was typed before looking back. */
  const recalled = useRef<{ index: number; typed: string } | null>(null);
  const recall = (step: number) => {
    const commands = tab.entries.map((entry) => entry.command);
    const from = recalled.current ?? { index: commands.length, typed: tab.command };
    const index = Math.max(0, Math.min(commands.length, from.index + step));
    recalled.current = { ...from, index };
    useDb.getState().setRedisCommand(tab.id, commands[index] ?? from.typed);
  };

  return (
    <div className="db-redis-console">
      <div className="db-console-toolbar">
        <Icon name="terminal" size={13} />
        <span className="db-console-title">Redis command console</span>
        <span className="grow" />
        <button
          type="button"
          className="lat-btn"
          title="Clear the console history"
          onClick={() => useDb.getState().clearRedisConsole(tab.id)}
        >
          Clear
        </button>
      </div>
      <div className="db-redis-log">
        {tab.entries.length === 0 && (
          <div className="db-redis-hint">
            Type a command, for example <code>SCAN 0 MATCH user:* COUNT 10</code> or{' '}
            <code>HGETALL session:42</code>. Arguments are split like a shell; quote values with spaces.
          </div>
        )}
        {tab.entries.map((entry) => (
          <div className="db-redis-entry" key={entry.id}>
            <div className="db-redis-command">
              <span className="prompt">db{entry.db}&gt;</span> {entry.command}
            </div>
            {entry.error ? (
              <pre className="db-redis-error">{entry.error}</pre>
            ) : entry.result !== undefined ? (
              <pre className="db-redis-result">
                {JSON.stringify(entry.result, null, 2)}
                {entry.type && <span className="db-redis-result-type">{entry.type}</span>}
              </pre>
            ) : null}
            {entry.durationMs !== undefined && (
              <span className="db-redis-duration">{entry.durationMs} ms</span>
            )}
          </div>
        ))}
        {tab.running && (
          <div className="db-redis-command">
            <span className="lat-spinner small" />
          </div>
        )}
        <div ref={endRef} />
      </div>
      <div className="db-redis-input">
        <span className="prompt">db{tab.db}&gt;</span>
        <input
          value={tab.command}
          onChange={(event) => useDb.getState().setRedisCommand(tab.id, event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              recalled.current = null;
              void useDb.getState().redisCommand(tab.id);
            } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault();
              recall(event.key === 'ArrowUp' ? -1 : 1);
            }
          }}
          placeholder="SET key value EX 60"
          spellCheck={false}
          autoFocus
        />
        <button
          type="button"
          className="lat-btn primary"
          title="Run the command against this Redis database"
          disabled={tab.running || !tab.command.trim()}
          onClick={() => void useDb.getState().redisCommand(tab.id)}
        >
          Send
        </button>
      </div>
    </div>
  );
}
