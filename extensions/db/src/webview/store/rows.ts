import type { EditRequest, PendingEdit } from '@lattice/protocol';
import type { DraftRow, TableTab } from './types';

export const NO_CHANGES = { edits: {}, inserts: [], deletes: {} };

/**
 * Stable key of a grid row. Rows move when the user filters, sorts or deletes, so a selection or an
 * edit must never refer to a position.
 */
export function loadedRowKey(rowId: string | null | undefined, index: number): string {
  return rowId ? `row:${rowId}` : `index:${index}`;
}

export function draftRowKey(row: DraftRow): string {
  return `draft:${row.id}`;
}

/** The primary key in a row key, or null for a draft and for a table without one. */
export function rowIdOf(key: string): string | null {
  return key.startsWith('row:') ? key.slice(4) : null;
}

export function draftIdOf(key: string): string | null {
  return key.startsWith('draft:') ? key.slice(6) : null;
}

/** Number of rows with changes that are not in the database yet. */
export function pendingChanges(tab: Pick<TableTab, 'edits' | 'inserts' | 'deletes'>): number {
  const changed = Object.keys(tab.edits).filter((rowId) => !tab.deletes[rowId]);
  return changed.length + tab.inserts.length + Object.keys(tab.deletes).length;
}

/** The loaded values of a row by column, or undefined when it is not on this page. */
export function loadedRow(tab: TableTab, rowId: string): Record<string, string | null> | undefined {
  const row = tab.data?.rows[tab.data.rowIds.indexOf(rowId)];
  return row && Object.fromEntries(tab.data!.columns.map(({ name }, index) => [name, row[index] ?? null]));
}

/** The loaded value of a cell, or undefined when the row is not on this page. */
export function loadedCell(tab: TableTab, rowId: string, column: string): string | null | undefined {
  const row = tab.data?.rows[tab.data.rowIds.indexOf(rowId)];
  return row?.[tab.data!.columns.findIndex((item) => item.name === column)];
}

/** Changes one cell; going back to the loaded value removes the change. */
export function withCell(
  edits: TableTab['edits'],
  rowId: string,
  column: string,
  value: string | null,
  loaded: string | null,
): TableTab['edits'] {
  const row = { ...edits[rowId] };
  const original = row[column]?.original ?? loaded;
  if (value === original) delete row[column];
  else row[column] = { value, original };
  const { [rowId]: _previous, ...rest } = edits;
  return Object.keys(row).length > 0 ? { ...rest, [rowId]: row } : rest;
}

export function editRequest(tab: TableTab): EditRequest | null {
  if (!tab.data) return null;
  const updates = Object.entries(tab.edits)
    .filter(([rowId]) => !tab.deletes[rowId])
    .map(([rowId, cells]): PendingEdit => {
      const columns = Object.entries(cells);
      return {
        kind: 'update',
        rowId,
        changes: Object.fromEntries(columns.map(([column, cell]) => [column, cell.value])),
        original: Object.fromEntries(columns.map(([column, cell]) => [column, cell.original])),
      };
    });
  const deletes = Object.entries(tab.deletes).map(([rowId, original]): PendingEdit => ({
    kind: 'delete',
    rowId,
    original,
  }));
  const inserts = tab.inserts.map(({ values }): PendingEdit => ({ kind: 'insert', values }));
  return {
    connectionId: tab.connectionId,
    schema: tab.schema,
    table: tab.table,
    pkColumns: tab.data.pkColumns,
    // Deletes first, so a new row can take over a key or a unique value.
    edits: [...deletes, ...updates, ...inserts],
  };
}
