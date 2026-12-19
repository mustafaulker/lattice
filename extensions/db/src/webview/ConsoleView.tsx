import { useMemo, useRef, useState } from 'react';
import type { SQLNamespace } from '@codemirror/lang-sql';
import { format as formatSql } from 'sql-formatter';
import type { QueryResult } from '@lattice/protocol';
import { DB_METHODS, statementAtOffset } from '@lattice/protocol';
import {
  Button,
  CodeEditor,
  ContextMenu,
  EmptyState,
  Icon,
  IconButton,
  SplitPane,
  bridge,
  formatShortcut,
  usePersistentState,
  type CodeEditorHandle,
  type MenuEntry,
} from '@lattice/ui';
import type { ConsoleTab } from './store';
import { useDb } from './store';
import { ResultsGrid } from './ResultsGrid';

const RUN_KEYS = formatShortcut('Mod+Enter');
const EXPLAIN_KEYS = formatShortcut('Mod+Shift+Enter');

export function ConsoleView({ tab }: { tab: ConsoleTab }) {
  const catalog = useDb((state) => state.catalog);
  const connections = useDb((state) => state.connections);
  const activeId = useDb((state) => state.activeId);
  const editorRef = useRef<CodeEditorHandle>(null);
  const owner = connections.find((item) => item.profile.id === tab.connectionId)?.profile;
  // The toolbar pill names the active connection; this tab only needs its own
  // label when it was opened on another one.
  const foreignTab = owner && tab.connectionId !== activeId;

  const schema = useMemo<SQLNamespace>(() => {
    const result: Record<string, Record<string, string[]>> = {};
    for (const item of catalog?.schemas ?? []) {
      const tables: Record<string, string[]> = {};
      for (const table of item.tables) tables[table.name] = table.columns.map((column) => column.name);
      result[item.name] = tables;
    }
    return result;
  }, [catalog]);

  const defaultSchema =
    catalog?.schemas.find((item) => item.name === 'public')?.name ?? catalog?.schemas[0]?.name;

  const result = tab.results[tab.resultIndex];
  const [runMode, setRunMode] = usePersistentState<'statement' | 'all'>('lattice.db.runMode', 'statement');
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null);

  const currentSql = () => editorRef.current?.getValue() ?? tab.sql;

  // A selection wins. Otherwise the statement under the cursor is selected on
  // screen and only that one runs — never the whole console unless asked.
  const runAtCursor = (explain = false): void => {
    const editor = editorRef.current;
    if (!editor) return void useDb.getState().runConsole(tab.id, tab.sql || undefined, explain);
    const chosen = editor.getSelection();
    if (chosen.trim()) return void useDb.getState().runConsole(tab.id, chosen, explain);
    const statement = statementAtOffset(tab.sql, editor.getCursor());
    if (!statement) {
      // Empty console: let the store answer with its "write a statement" hint.
      return void useDb.getState().runConsole(tab.id, tab.sql || undefined, explain);
    }
    // Selecting is feedback for a mouse run; from the keyboard it would leave a
    // live selection that the next keypress overwrites.
    if (!editor.hasFocus()) editor.selectRange(statement.start, statement.terminatorEnd);
    void useDb.getState().runConsole(tab.id, statement.text, explain);
  };
  const runAll = (explain = false): void => {
    // A selection still wins here: running everything must not execute a
    // statement the user deliberately narrowed away from.
    const chosen = editorRef.current?.getSelection() ?? '';
    void useDb.getState().runConsole(tab.id, (chosen.trim() ? chosen : tab.sql) || undefined, explain);
  };
  const run = (): void => {
    if (runMode === 'all') runAll();
    else runAtCursor();
  };
  const explain = (): void => {
    if (runMode === 'all') runAll(true);
    else runAtCursor(true);
  };

  const doFormat = () => {
    const sql = currentSql();
    try {
      const formatted = formatSql(sql, { language: 'postgresql', keywordCase: 'upper' });
      editorRef.current?.replaceAll(formatted);
    } catch {
      useDb.getState().toast('warning', 'The formatter could not parse this SQL.');
    }
  };

  return (
    <div className="db-console">
      <div className="db-console-toolbar">
        <div className="db-run-split">
          <Button
            variant="primary"
            icon="play"
            title={
              runMode === 'all'
                ? `Run every statement in the console (${RUN_KEYS}); a selection overrides it`
                : `Run the statement under the cursor (${RUN_KEYS}); a selection overrides it`
            }
            onClick={() => run()}
            disabled={tab.running}
          >
            Run
          </Button>
          <button
            type="button"
            className="db-run-more"
            aria-label="Run options"
            title="Run options"
            onClick={(event) => {
              // The menu closes on pointerdown outside itself, so toggling here
              // has to account for that earlier event.
              if (menu) {
                setMenu(null);
                return;
              }
              const box = event.currentTarget.getBoundingClientRect();
              setMenu({
                x: box.left,
                y: box.bottom + 4,
                entries: [
                  {
                    label: 'Run statement at cursor',
                    icon: 'play',
                    shortcut: runMode === 'statement' ? RUN_KEYS : undefined,
                    disabled: tab.running,
                    onSelect: () => {
                      setRunMode('statement');
                      runAtCursor();
                    },
                  },
                  {
                    label: 'Run all statements',
                    icon: 'play',
                    shortcut: runMode === 'all' ? RUN_KEYS : undefined,
                    disabled: tab.running,
                    onSelect: () => {
                      setRunMode('all');
                      runAll();
                    },
                  },
                  { separator: true },
                  {
                    label: 'Explain at cursor',
                    icon: 'eye',
                    shortcut: runMode === 'statement' ? EXPLAIN_KEYS : undefined,
                    disabled: tab.running,
                    onSelect: () => runAtCursor(true),
                  },
                  {
                    label: 'Explain all',
                    icon: 'eye',
                    shortcut: runMode === 'all' ? EXPLAIN_KEYS : undefined,
                    disabled: tab.running,
                    onSelect: () => runAll(true),
                  },
                ],
              });
            }}
          >
            <Icon name="chevron-down" size={11} />
          </button>
        </div>
        <IconButton
          icon="stop"
          label="Cancel query"
          disabled={!tab.running}
          onClick={() => void useDb.getState().cancelConsole(tab.id)}
        />
        <IconButton
          icon="eye"
          label="Explain the current statement"
          disabled={tab.running}
          onClick={() => explain()}
        />
        <IconButton icon="code" label="Format SQL" onClick={doFormat} />
        <IconButton
          icon="save"
          label="Save query"
          onClick={() => void useDb.getState().saveQuery(currentSql(), tab.connectionId)}
        />
        <div className="divider" />
        <select
          className="lat-select db-tx-select"
          value={tab.mode}
          title="Transaction mode"
          onChange={(event) => useDb.getState().setMode(tab.id, event.target.value as 'auto' | 'manual')}
        >
          <option value="auto">Auto commit</option>
          <option value="manual">Manual</option>
        </select>
        {(tab.mode === 'manual' || tab.transactionOpen) && (
          <>
            <button
              type="button"
              className="lat-btn"
              title="Commit the open transaction"
              disabled={!tab.transactionOpen}
              onClick={() => void useDb.getState().commitConsole(tab.id)}
            >
              <Icon name="check" size={12} /> Commit
            </button>
            <button
              type="button"
              className="lat-btn"
              title="Roll back the open transaction"
              disabled={!tab.transactionOpen}
              onClick={() => void useDb.getState().rollbackConsole(tab.id)}
            >
              <Icon name="discard" size={12} /> Rollback
            </button>
          </>
        )}
        <span className="grow" />
        {tab.running && (
          <span className="db-running">
            <span className="lat-spinner small" /> Running…
          </span>
        )}
        {foreignTab && owner && (
          <span className="db-console-scope" title={`${owner.host}:${owner.port}/${owner.database ?? ''}`}>
            <Icon name={owner.kind === 'redis' ? 'layers' : 'database'} size={12} />
            <span className="db-console-name">{owner.name}</span>
            {owner.database && (
              <>
                <span className="db-console-dot">·</span>
                <span className="db-console-db">{owner.database}</span>
              </>
            )}
          </span>
        )}
        <span className="db-editor-hint">
          <kbd>{RUN_KEYS}</kbd> Run
          <span className="sep" />
          <kbd>{EXPLAIN_KEYS}</kbd> Explain
        </span>
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          entries={menu.entries}
          onClose={(reason) => {
            setMenu(null);
            // Escape came from the keyboard, so the editor should take it back.
            if (reason === 'escape' || reason === 'select') editorRef.current?.focus();
          }}
        />
      )}

      <SplitPane
        direction="vertical"
        initial={280}
        min={120}
        max={720}
        storageKey="lattice.db.consoleSplit"
        first={
          <div
            className="db-editor"
            onMouseDown={(event) => {
              // Clicking the empty gutter area of the console starts typing too.
              if (event.target === event.currentTarget) editorRef.current?.focus();
            }}
          >
            <CodeEditor
              ref={editorRef}
              value={tab.sql}
              onChange={(sql) => useDb.getState().setSql(tab.id, sql)}
              schema={schema}
              defaultSchema={defaultSchema}
              onRun={run}
              onExplain={() => explain()}
              placeholder={`Write SQL here, then press ${RUN_KEYS} to run it.`}
              ariaLabel="SQL console"
            />
          </div>
        }
        second={
          <div className="db-results">
            {tab.error && (
              <div className="db-error-banner">
                <Icon name="error" size={13} />
                <span>{tab.error}</span>
              </div>
            )}
            {tab.results.length > 1 && (
              <div className="db-result-tabs">
                {tab.results.map((item, index) => (
                  <button
                    key={index}
                    type="button"
                    className={`db-result-tab ${index === tab.resultIndex ? 'active' : ''}`}
                    onClick={() => useDb.getState().setResultIndex(tab.id, index)}
                  >
                    {item.columns.length > 0 ? `Result ${index + 1}` : 'Output'}
                    <span>{item.rowCount}</span>
                  </button>
                ))}
              </div>
            )}
            {result ? (
              result.columns.length > 0 ? (
                <ResultsGrid
                  result={result}
                  onFetchMore={result.resultId ? () => void useDb.getState().fetchMore(tab.id) : undefined}
                  onExport={(format) => void exportResult(result, format)}
                  onCopy={(text) => void useDb.getState().copy(text)}
                />
              ) : (
                <div className="db-output">
                  <Icon name="success" size={16} />
                  <span>
                    {result.command || 'Statement'} completed
                    {result.rowCount > 0 ? ` · ${result.rowCount} rows affected` : ''}
                  </span>
                  <span className="lat-faint">{result.durationMs} ms</span>
                </div>
              )
            ) : (
              !tab.error && (
                <EmptyState
                  icon="terminal"
                  title="No results yet"
                  hint="Run a statement to see rows here. Multiple statements open separate result tabs."
                />
              )
            )}
          </div>
        }
      />
    </div>
  );
}

async function exportResult(result: QueryResult, format: 'csv' | 'json' | 'sql'): Promise<void> {
  try {
    const response = await bridge.request<{ ok: boolean }>(DB_METHODS.exportData, {
      filename: `lattice-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${format}`,
      format,
      columns: result.columns,
      rows: result.rows,
    });
    if (!response.ok) return;
    useDb.getState().toast('success', 'Result exported.');
  } catch (error) {
    useDb
      .getState()
      .toast('error', 'Could not export the result.', error instanceof Error ? error.message : String(error));
  }
}
