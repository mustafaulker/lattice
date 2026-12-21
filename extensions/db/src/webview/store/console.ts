import type { QueryResponse, QueryResult, SqlDialect, TransactionResult } from '@lattice/protocol';
import { DB_METHODS, returnsRows, splitSqlStatements, stripLeadingComments } from '@lattice/protocol';
import { bridge, errorDetail } from '@lattice/ui/core';
import { dialectOf, findTab, newId, openTab, patchTab, type Slice } from './core';

type Keys =
  | 'openConsole'
  | 'setSql'
  | 'setMode'
  | 'runConsole'
  | 'cancelConsole'
  | 'commitConsole'
  | 'rollbackConsole'
  | 'setResultIndex'
  | 'setChart'
  | 'fetchMore';

export const consoleSlice: Slice<Keys> = (set, get) => {
  const session = (id: string) => {
    const tab = findTab(get, id, 'console');
    return tab && { connectionId: tab.connectionId, sessionId: tab.sessionId };
  };

  const endTransaction = async (id: string, method: string): Promise<TransactionResult> => {
    let result: TransactionResult;
    try {
      result = await bridge.request<TransactionResult>(method, session(id));
    } catch (error) {
      result = { transactionOpen: true, error: errorDetail(error) ?? '' };
    }
    patchTab(set, id, 'console', { transactionOpen: result.transactionOpen });
    return result;
  };

  return {
    openConsole(sql = '', connectionId) {
      const id = connectionId ?? get().activeId;
      if (!id) return;
      const titles = new Set(get().tabs.map((tab) => tab.title));
      let number = 1;
      while (titles.has(`Query ${number}`)) number++;
      openTab(set, get, {
        kind: 'console',
        id: `console:${newId()}`,
        title: `Query ${number}`,
        connectionId: id,
        sessionId: newId(),
        sql,
        mode: 'auto',
        results: [],
        resultIndex: 0,
        runId: 0,
        chart: null,
        running: false,
      });
    },

    setSql(id, sql) {
      patchTab(set, id, 'console', { sql });
    },

    setMode(id, mode) {
      patchTab(set, id, 'console', { mode });
    },

    async runConsole(id, sql, explain) {
      const tab = findTab(get, id, 'console');
      if (!tab || tab.running) return;
      const text = (sql ?? tab.sql).trim();
      if (!text) {
        get().toast('warning', 'Write a statement first.');
        return;
      }
      patchTab(set, id, 'console', { running: true, error: undefined });
      try {
        if (!(await get().connect(tab.connectionId))) return;
        const response = await bridge.request<QueryResponse>(DB_METHODS.execute, {
          ...session(id),
          sql: explain ? explainScript(text, dialectOf(get, tab.connectionId)) : text,
          mode: findTab(get, id, 'console')?.mode ?? tab.mode,
          maxRows: get().config.maxRows,
        });
        patchTab(set, id, 'console', (current) => ({
          results: response.results,
          resultIndex: 0,
          runId: current.runId + 1,
          chart: sameColumns(current.results[0], response.results[0]) ? current.chart : null,
          error: response.error,
          transactionOpen: response.transactionOpen,
        }));
        if (response.error && get().activeTabId !== id) {
          get().toast('error', `${tab.title} failed.`, response.error);
        }
      } catch (error) {
        patchTab(set, id, 'console', { error: errorDetail(error) });
      } finally {
        patchTab(set, id, 'console', { running: false });
      }
    },

    async cancelConsole(id) {
      const tab = findTab(get, id, 'console');
      // Still connecting: nothing has run yet, so the attempt itself stops.
      if (tab && !get().states[tab.connectionId]?.connected) return get().cancelConnect(tab.connectionId);
      try {
        await bridge.request(DB_METHODS.cancel, session(id));
      } catch (error) {
        get().toast('error', 'Could not cancel the query.', errorDetail(error));
      }
    },

    async commitConsole(id) {
      const result = await endTransaction(id, DB_METHODS.commit);
      if (result.error !== undefined) get().toast('error', 'The commit did not complete.', result.error);
      else get().toast('success', 'Transaction committed.');
    },

    async rollbackConsole(id) {
      const { transactionOpen, error } = await endTransaction(id, DB_METHODS.rollback);
      if (error === undefined) get().toast('success', 'Transaction rolled back.');
      else if (transactionOpen) get().toast('error', 'Could not roll back.', error);
      else get().toast('info', 'The transaction had ended already.', error);
    },

    setResultIndex(id, index) {
      patchTab(set, id, 'console', { resultIndex: index, chart: null });
    },

    setChart(id, chart) {
      patchTab(set, id, 'console', { chart });
    },

    async fetchMore(id) {
      const tab = findTab(get, id, 'console');
      const resultId = tab?.results[tab.resultIndex]?.resultId;
      // The server reads on from one cursor, so a second request would take the rows of the first.
      if (!tab || !resultId || tab.fetching) return;
      patchTab(set, id, 'console', { fetching: true });
      try {
        const more = await bridge.request<QueryResult>(DB_METHODS.fetchMore, {
          connectionId: tab.connectionId,
          resultId,
          rows: get().config.maxRows,
        });
        patchTab(set, id, 'console', (current) => ({
          results: current.results.map((result) =>
            result.resultId === resultId
              ? {
                  ...result,
                  rows: [...result.rows, ...more.rows],
                  rowCount: Math.max(result.rowCount, result.rows.length + more.rows.length),
                  truncated: more.truncated,
                  resultId: more.resultId,
                }
              : result,
          ),
        }));
      } catch (error) {
        get().toast('error', 'Could not fetch more rows.', errorDetail(error));
      } finally {
        patchTab(set, id, 'console', { fetching: false });
      }
    },
  };
};

function sameColumns(a?: QueryResult, b?: QueryResult): boolean {
  const names = (result?: QueryResult) => JSON.stringify(result?.columns.map((column) => column.name));
  return names(a) === names(b);
}

/** Puts EXPLAIN in front of every statement; one that has it already stays as it is. */
export function explainScript(sql: string, dialect: SqlDialect): string {
  return (
    splitSqlStatements(sql, dialect)
      .map(({ text }) => {
        if (/^explain\b/i.test(stripLeadingComments(text, dialect))) return text;
        if (dialect === 'sqlite') return `explain query plan\n${text}`;
        // ANALYZE executes the statement, so only queries get it.
        return `explain (${returnsRows(text) ? 'analyze, buffers, ' : ''}format text)\n${text}`;
      })
      // On a line of its own, or a trailing `--` comment would swallow the semicolon.
      .join('\n;\n')
  );
}
