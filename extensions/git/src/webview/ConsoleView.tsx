import { useEffect, useRef } from 'react';
import { Button, EmptyState, Icon, IconButton, Loading } from '@lattice/ui/core';
import { useGit } from './store';
import { displayTime } from './format';

/** Every Git mutation the tool window ran, plus a prompt to run a command by hand. */
export function ConsoleView() {
  // Subscribed so toggling relative dates repaints the timestamps.
  useGit((state) => state.config.ui.relativeDates);
  const entries = useGit((state) => state.consoleEntries);
  const loading = useGit((state) => state.consoleLoading);
  const command = useGit((state) => state.consoleInput);
  const scrollRef = useRef<HTMLDivElement>(null);

  // The tab is opened and re-activated through store helpers that already
  // request the console log, so mounting must not send a second request.
  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [entries.length]);

  const run = () => {
    const line = command.trim();
    if (!line || loading) return;
    void useGit.getState().runConsole(line);
  };

  return (
    <div className="git-console">
      <div className="git-console-toolbar">
        <Icon name="terminal" size={13} />
        <span className="git-console-title">Git Console</span>
        <span className="lat-faint">Commands run against this repository</span>
        <span className="grow" />
        <IconButton
          icon="refresh"
          label="Reload the console"
          onClick={() => void useGit.getState().loadConsole()}
        />
        <IconButton
          icon="trash"
          label="Clear the console"
          onClick={() => void useGit.getState().clearConsole()}
        />
      </div>
      <div className="git-console-entries" ref={scrollRef}>
        {loading && entries.length === 0 ? (
          <Loading label="Loading command history…" />
        ) : entries.length === 0 ? (
          <EmptyState
            icon="terminal"
            title="No commands yet"
            hint="Git commands run by Lattice Git appear here with their output."
          />
        ) : (
          entries.map((entry) => (
            <div key={entry.id} className="git-console-entry">
              <div className="git-console-entry-head">
                <span className={`code ${entry.code === 0 ? 'ok' : 'fail'}`}>
                  {entry.code === 0 ? '✓' : '✕'}
                </span>
                <span className="cmd">$ {entry.command}</span>
                <span className="grow" />
                <span className="meta">{entry.durationMs} ms</span>
                <span className="meta">{displayTime(entry.time)}</span>
              </div>
              {entry.output && <pre className="git-console-output">{entry.output}</pre>}
            </div>
          ))
        )}
      </div>
      <div className="git-console-prompt">
        <span className="prompt">git</span>
        <input
          className="lat-input"
          value={command}
          placeholder="status"
          spellCheck={false}
          onChange={(event) => useGit.getState().setText('consoleInput', event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              run();
            }
          }}
        />
        <Button variant="primary" icon="play" disabled={!command.trim() || !!loading} onClick={run}>
          Run
        </Button>
      </div>
    </div>
  );
}
