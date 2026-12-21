import { useEffect, useState } from 'react';
import { DB_METHODS, inlineParameters, type EditPreview, plural } from '@lattice/protocol';
import { bridge, Button, errorDetail, Icon, IconButton, Loading, useEscapeKey } from '@lattice/ui/core';
import { useDb, type TableTab } from './store';
import { draftRowKey, editRequest, pendingChanges } from './store/rows';

const MAX_ROWS = 200;

/** Shows old and new values side by side before they reach the database. */
export function ReviewDialog() {
  const tab = useDb((state) =>
    state.tabs.find((item): item is TableTab => item.kind === 'table' && item.id === state.reviewing),
  );
  return tab ? <Review key={tab.id} tab={tab} /> : null;
}

function Review({ tab }: { tab: TableTab }) {
  const [view, setView] = useState<'changes' | 'sql'>('changes');
  const { closeReview, submitEdits } = useDb.getState();
  useEscapeKey(!tab.saving, closeReview);
  const count = pendingChanges(tab);

  return (
    <div className="db-modal-backdrop">
      <div className="db-modal db-review" role="dialog" aria-modal="true" aria-label="Review the changes">
        <div className="db-modal-head">
          <Icon name="check-all" size={15} />
          <span>
            {plural(count, 'row change')} in {tab.table}
          </span>
          <span className="grow" />
          <div className="lat-segmented" role="group" aria-label="Show as">
            <button
              type="button"
              className={view === 'changes' ? 'on' : ''}
              onClick={() => setView('changes')}
            >
              Values
            </button>
            <button type="button" className={view === 'sql' ? 'on' : ''} onClick={() => setView('sql')}>
              SQL
            </button>
          </div>
          <IconButton icon="close" label="Close" size={12} onClick={closeReview} />
        </div>
        <div className="db-modal-body">
          {view === 'changes' ? <Changes tab={tab} /> : <Statements tab={tab} />}
        </div>
        <div className="db-modal-footer">
          <span className="grow" />
          <Button onClick={closeReview} disabled={tab.saving}>
            Back
          </Button>
          <Button
            variant="primary"
            icon="check"
            autoFocus
            disabled={tab.saving}
            onClick={() => void submitEdits(tab.id, true)}
          >
            {tab.saving ? 'Saving…' : 'Submit'}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Changes({ tab }: { tab: TableTab }) {
  const { data, deletes } = tab;
  if (!data) return null;
  const names = data.columns.map((column) => column.name);
  const rowOf = (rowId: string) => {
    const row = deletes[rowId];
    return row ? names.map((name) => row[name] ?? null) : (data.rows[data.rowIds.indexOf(rowId)] ?? []);
  };
  // A table without a key is named by its first column.
  const key = data.pkColumns.length > 0 ? data.pkColumns : names.slice(0, 1);
  const keyOf = (rowId: string) => {
    const row = rowOf(rowId);
    return key.map((column) => `${column} ${row[names.indexOf(column)] ?? 'NULL'}`).join(', ');
  };
  const updates = Object.entries(tab.edits).filter(([rowId]) => !deletes[rowId]);

  return (
    <>
      {Object.keys(deletes)
        .slice(0, MAX_ROWS)
        .map((rowId) => (
          <div key={rowId} className="db-change deleted">
            <header>
              <span className="kind">Delete</span> {keyOf(rowId)}
            </header>
            <div className="gone">
              {rowOf(rowId)
                .map((value) => value ?? 'NULL')
                .join(' · ')}
            </div>
          </div>
        ))}
      {updates.slice(0, MAX_ROWS).map(([rowId, cells]) => (
        <div key={rowId} className="db-change changed">
          <header>
            <span className="kind">Change</span> {keyOf(rowId)}
          </header>
          {Object.entries(cells).map(([column, cell]) => (
            <div key={column} className="cell">
              <span className="column">{column}</span>
              <Value text={cell.original} className="old" />
              <Icon name="chevron-right" size={10} />
              <Value text={cell.value} className="new" />
            </div>
          ))}
        </div>
      ))}
      {tab.inserts.slice(0, MAX_ROWS).map((row) => (
        <div key={draftRowKey(row)} className="db-change added">
          <header>
            <span className="kind">Add</span>
          </header>
          {Object.entries(row.values).map(([column, value]) => (
            <div key={column} className="cell">
              <span className="column">{column}</span>
              <Value text={value} className="new" />
            </div>
          ))}
          {Object.keys(row.values).length === 0 && <div className="gone">Default values only</div>}
        </div>
      ))}
    </>
  );
}

function Value({ text, className }: { text: string | null; className: string }) {
  if (text === null) return <span className={`${className} null`}>NULL</span>;
  return <span className={className}>{text === '' ? <i>empty</i> : text}</span>;
}

/** The statements with their values in place, as the database will see them. */
/** The statements last built; switching between Values and SQL shows them again without asking. */
let built: { key: string; sql: string } | null = null;

function Statements({ tab }: { tab: TableTab }) {
  // The changes alone decide the statements; the tab also changes while it saves.
  const key = JSON.stringify(editRequest(tab));
  const [sql, setSql] = useState<string | null>(built?.key === key ? built.sql : null);
  useEffect(() => {
    if (built?.key === key) {
      setSql(built.sql);
      return;
    }
    let current = true;
    bridge
      .request<EditPreview>(DB_METHODS.previewEdits, JSON.parse(key))
      .then(({ statements }) => {
        const text = statements.map((item) => `${inlineParameters(item.sql, item.params)};`).join('\n\n');
        built = { key, sql: text };
        return text;
      })
      .catch((error: unknown) => `-- ${errorDetail(error)}`)
      .then((text) => current && setSql(text));
    return () => {
      current = false;
    };
  }, [key]);
  return sql === null ? <Loading label="Building the statements…" /> : <pre className="db-sql">{sql}</pre>;
}
