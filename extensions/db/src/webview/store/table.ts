import type { EditResult, TableDataResult } from '@lattice/protocol';
import { DB_METHODS, plural } from '@lattice/protocol';
import { bridge, errorDetail } from '@lattice/ui/core';
import { findTab, Latest, newId, openTab, patchTab, type Slice } from './core';
import { sameTarget } from './connections';
import {
  draftIdOf,
  editRequest,
  loadedCell,
  loadedRow,
  loadedRowKey,
  NO_CHANGES,
  pendingChanges,
  rowIdOf,
  withCell,
} from './rows';
import type { TableTab } from './types';

type Keys =
  | 'openTable'
  | 'reloadTable'
  | 'changeTable'
  | 'sortTable'
  | 'selectRow'
  | 'setCell'
  | 'addRow'
  | 'deleteRow'
  | 'revertRow'
  | 'revertEdits'
  | 'submitEdits'
  | 'reviewing'
  | 'closeReview'
  | 'lookupValues';

/** Rows that are being saved or replaced cannot take changes. */
export function isLocked(tab: Pick<TableTab, 'loading' | 'saving'>): boolean {
  return tab.loading || !!tab.saving;
}

export const tableSlice: Slice<Keys> = (set, get) => {
  const loads = new Latest();
  /** Values offered for a foreign key; reloading a table or saving changes reads them again. */
  const lookups = new Map<string, Promise<string[]>>();

  /**
   * Reads the rows and resolves to false after a failure. Pending changes are dropped together with
   * the rows they belong to, or not at all.
   */
  const load = async (id: string, dropChanges = false, fresh = false): Promise<boolean> => {
    const tab = findTab(get, id, 'table');
    if (!tab) return false;
    const isNewest = loads.start(id);
    const isSameTarget = sameTarget(get, tab.connectionId);
    const isLatest = () => isNewest() && isSameTarget();
    patchTab(set, id, 'table', { loading: true, error: undefined });
    try {
      if (!(await get().connect(tab.connectionId))) {
        throw new Error('Not connected. Reload to try again.');
      }
      const data = await bridge.request<TableDataResult>(DB_METHODS.tableData, {
        connectionId: tab.connectionId,
        schema: tab.schema,
        table: tab.table,
        limit: get().config.maxRows,
        offset: tab.offset,
        filters: tab.filters,
        orderBy: tab.orderBy,
        fresh: fresh || undefined,
      });
      if (!isLatest()) return true;
      patchTab(set, id, 'table', (current) => {
        const keys = new Set(data.rows.map((_, index) => loadedRowKey(data.rowIds[index], index)));
        const keep = current.selectedRow !== null && keys.has(current.selectedRow);
        return {
          loading: false,
          data,
          selectedRow: keep ? current.selectedRow : null,
          ...(dropChanges && NO_CHANGES),
        };
      });
      return true;
    } catch (error) {
      if (!isLatest()) return true;
      patchTab(set, id, 'table', { loading: false, error: errorDetail(error) });
      return false;
    }
  };

  const mayDiscard = async (id: string): Promise<boolean> => {
    const tab = findTab(get, id, 'table');
    const count = tab ? pendingChanges(tab) : 0;
    if (count === 0) return true;
    return get().confirm(
      `Discard ${plural(count, 'row change')}?`,
      'Loading other rows drops the changes you have not submitted.',
      'Discard',
    );
  };

  return {
    reviewing: null,

    openTable(connectionId, schema, table, filters) {
      const suffix = filters?.map(({ column, value }) => `${column}=${value}`).join(', ');
      openTab(set, get, {
        kind: 'table',
        // JSON keeps names with dots and colons apart.
        id: `table:${JSON.stringify([connectionId, schema, table, filters ?? []])}`,
        title: suffix ? `${table} · ${suffix.length > 24 ? `${suffix.slice(0, 24)}…` : suffix}` : table,
        connectionId,
        schema,
        table,
        data: null,
        offset: 0,
        loading: false,
        selectedRow: null,
        ...NO_CHANGES,
        filters,
      });
    },

    async reloadTable(id) {
      const tab = findTab(get, id, 'table');
      if (!tab || tab.saving) return;
      lookups.clear();
      // A restored tab brings its changes along and has no rows yet, so nothing is dropped.
      if (tab.data && !(await mayDiscard(id))) return;
      await load(id, Boolean(tab.data), true);
    },

    async changeTable(id, change) {
      const before = findTab(get, id, 'table');
      if (!before || before.saving || !(await mayDiscard(id))) return;
      patchTab(set, id, 'table', change);
      if (await load(id, true)) return;
      // The old rows are still on screen, so the toolbar must describe them.
      const { offset, orderBy, filters } = before;
      patchTab(set, id, 'table', { offset, orderBy, filters });
    },

    async sortTable(id, column) {
      const current = findTab(get, id, 'table')?.orderBy?.[0];
      const direction = current?.column === column && current.direction === 'asc' ? 'desc' : 'asc';
      await get().changeTable(id, { orderBy: [{ column, direction }], offset: 0 });
    },

    selectRow(id, key) {
      patchTab(set, id, 'table', { selectedRow: key });
    },

    setCell(id, key, column, value) {
      patchTab(set, id, 'table', (tab) => {
        if (isLocked(tab)) return {};
        const draftId = draftIdOf(key);
        if (draftId) {
          return {
            inserts: tab.inserts.map((row) =>
              row.id === draftId ? { ...row, values: { ...row.values, [column]: value } } : row,
            ),
          };
        }
        const rowId = rowIdOf(key);
        const loaded = rowId === null ? undefined : loadedCell(tab, rowId, column);
        if (rowId === null || loaded === undefined) return {};
        return { edits: withCell(tab.edits, rowId, column, value, loaded) };
      });
    },

    addRow(id) {
      const row = { id: newId(), values: {} };
      patchTab(set, id, 'table', (tab) =>
        isLocked(tab) ? {} : { inserts: [...tab.inserts, row], selectedRow: `draft:${row.id}` },
      );
    },

    deleteRow(id, key) {
      patchTab(set, id, 'table', (tab) => {
        if (isLocked(tab)) return {};
        const draftId = draftIdOf(key);
        if (draftId) return { inserts: tab.inserts.filter((row) => row.id !== draftId), selectedRow: null };
        const rowId = rowIdOf(key);
        const row = rowId === null ? undefined : loadedRow(tab, rowId);
        return rowId === null || !row ? {} : { deletes: { ...tab.deletes, [rowId]: row } };
      });
    },

    revertRow(id, key) {
      const rowId = rowIdOf(key);
      if (rowId === null) return;
      patchTab(set, id, 'table', (tab) => {
        if (isLocked(tab)) return {};
        // A deleted row comes back with its edits first.
        const { [rowId]: deleted, ...deletes } = tab.deletes;
        if (deleted) return { deletes };
        const { [rowId]: _dropped, ...edits } = tab.edits;
        return { edits };
      });
    },

    revertEdits(id) {
      const tab = findTab(get, id, 'table');
      if (!tab || isLocked(tab)) return;
      const { edits, inserts, deletes, data } = tab;
      patchTab(set, id, 'table', NO_CHANGES);
      get().toast('info', `Reverted ${plural(pendingChanges(tab), 'row change')}.`, undefined, {
        label: 'Undo',
        run: () => {
          const now = findTab(get, id, 'table');
          // Newer changes, or rows that were loaded since, must not be mixed with the old ones.
          if (now && now.data === data && !isLocked(now) && pendingChanges(now) === 0) {
            patchTab(set, id, 'table', { edits, inserts, deletes });
          } else get().toast('warning', 'The table has changed since, so nothing was undone.');
        },
      });
    },

    closeReview() {
      set({ reviewing: null });
    },

    async submitEdits(id, reviewed = false) {
      const tab = findTab(get, id, 'table');
      const request = tab && editRequest(tab);
      if (!tab || !request || tab.saving) return;
      lookups.clear();
      if (request.edits.length === 0) {
        get().toast('warning', 'There are no changes to submit.');
        return;
      }
      if (get().config.confirmWrites && !reviewed) {
        set({ reviewing: id });
        return;
      }
      patchTab(set, id, 'table', { saving: true });
      try {
        const result = await bridge.request<EditResult>(DB_METHODS.submitEdits, request);
        patchTab(set, id, 'table', NO_CHANGES);
        set({ reviewing: null });
        const { inserted, updated, deleted } = result;
        get().toast(
          'success',
          `Saved: ${[
            inserted && `${inserted} added`,
            updated && `${updated} changed`,
            deleted && `${deleted} deleted`,
          ]
            .filter(Boolean)
            .join(', ')}.`,
        );
        // Without fresh rows the old values would look as if nothing had been saved.
        if (!(await load(id))) patchTab(set, id, 'table', { data: null });
      } catch (error) {
        get().toast('error', 'Could not submit the changes.', errorDetail(error));
      } finally {
        patchTab(set, id, 'table', { saving: false });
      }
    },

    async lookupValues(id, ref) {
      const tab = findTab(get, id, 'table');
      if (!tab) return [];
      const key = JSON.stringify([tab.connectionId, ref.schema, ref.table, ref.column]);
      let values = lookups.get(key);
      if (!values) {
        values = bridge.request<string[]>(DB_METHODS.lookupValues, {
          connectionId: tab.connectionId,
          ...ref,
          limit: 200,
        });
        lookups.set(key, values);
        // A failed read is not kept, so the next edit asks again.
        values.catch(() => lookups.delete(key));
      }
      return values.catch(() => []);
    },
  };
};
