import { useEffect, useMemo, useState } from 'react';
import { DB_METHODS, isNumericType, type QueryColumn } from '@lattice/protocol';
import {
  Button,
  uiMetrics,
  useDelayedState,
  useEscapeKey,
  usePersistentState,
  useNarrowPanel,
  Checkbox,
  ContextMenu,
  EmptyState,
  Grid,
  Icon,
  IconButton,
  Loading,
  bridge,
  errorDetail,
  formatShortcut,
  type GridColumn,
  type MenuEntry,
} from '@lattice/ui/core';
import { useCatalog, useDb, type TableTab } from './store';
import { draftRowKey, loadedRowKey, pendingChanges, rowIdOf } from './store/rows';
import { isLocked } from './store/table';
import { CellEditor } from './CellEditor';
import { ColumnPanel } from './ColumnPanel';
import { cellTone, columnWidth } from './ResultsGrid';
import { INSPECT_DELAY, ValueInspector, type InspectedValue } from './ValueInspector';

/** The inline editor is `min(420px, 70vw)` wide in db.css; keep the two in step. */
const EDITOR_WIDTH = 420;
/** Room left between a flipped editor and the grid's right edge. */
const FLIP_MARGIN = 6;

interface RowItem {
  key: string;
  /** Values as they will be saved, pending changes included. */
  values: (string | null)[];
  state: 'loaded' | 'changed' | 'deleted' | 'draft';
}

interface EditingCell {
  row: string;
  column: string;
  value: string | null;
  /** Inline editor placed inside the grid, whatever the cell's position. */
  placement: EditorPlacement;
}

/** How the inline editor grows from its cell. */
interface EditorPlacement {
  /** Opens leftwards from the cell's right edge instead of rightwards. */
  flip: boolean;
  /** Pixels the flipped editor is pulled left so it stays inside the visible grid. */
  inset: number;
}

/** A result column together with its index in the unfiltered result set. */
interface VisibleColumn {
  column: QueryColumn;
  index: number;
}

export function TableDataView({ tab }: { tab: TableTab }) {
  const data = tab.data;
  const [editing, setEditing] = useState<EditingCell | null>(null);
  // Subscribed so a density change repaints the grid at the new row height.
  useDb((state) => state.config.ui.density);
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null);
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [hidden, setHidden] = useState<string[]>([]);
  const [order, setOrder] = useState<string[] | null>(null);
  const [transpose, setTranspose] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [filterOpen, setFilterOpen] = usePersistentState('lattice.db.tableFilters', false);
  const [lookup, setLookup] = useState<{ column: string; values: string[] } | null>(null);
  const widthsKey = `lattice.db.widths.${tab.connectionId}.${tab.schema}.${tab.table}`;
  const [widths, setWidths] = usePersistentState<Record<string, number>>(widthsKey, {});
  // Columns sized by hand keep that width; the grid stops growing them to fit.
  const [pinned, setPinned] = usePersistentState<string[]>(`${widthsKey}.pinned`, []);
  const unpin = (key: string) => setPinned((keys) => keys.filter((item) => item !== key));

  useEffect(() => {
    if (!columnsOpen) return;
    const dismiss = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest('.db-columns-popover, [data-columns-toggle]')) return;
      setColumnsOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setColumnsOpen(false);
    };
    window.addEventListener('pointerdown', dismiss, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', dismiss, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [columnsOpen]);

  // The panel opens a beat after the click. Opening it eagerly puts the panel
  // under the pointer, where it swallows the second half of a double click and
  // the cell can no longer be edited.
  const {
    value: inspected,
    schedule: scheduleInspect,
    clear: closeInspect,
  } = useDelayedState<InspectedValue>(INSPECT_DELAY);

  // Escape dismisses the value panel, as it would a tooltip or a dialog, and
  // cancels a click that is still waiting to open it.
  const [summary, setSummary] = useState<number | null>(null);
  useEscapeKey(inspected !== null || summary !== null, () => {
    closeInspect();
    setSummary(null);
  });
  const { ref: bodyRef, narrow } = useNarrowPanel();
  const catalog = useCatalog(tab.connectionId);
  const references = useMemo(() => {
    const table = catalog?.schemas
      .find((item) => item.name === tab.schema)
      ?.tables.find((item) => item.name === tab.table);
    const map = new Map<string, { schema: string; table: string; column: string }>();
    for (const column of table?.columns ?? []) if (column.references) map.set(column.name, column.references);
    return map;
  }, [catalog, tab.schema, tab.table]);
  const children = useMemo(() => {
    const table = catalog?.schemas
      .find((item) => item.name === tab.schema)
      ?.tables.find((item) => item.name === tab.table);
    const pk = table?.columns.find((column) => column.isPrimaryKey);
    if (!pk) return [] as Array<{ label: string; schema: string; table: string; column: string }>;
    const found: Array<{ label: string; schema: string; table: string; column: string }> = [];
    for (const schema of catalog?.schemas ?? []) {
      for (const child of schema.tables) {
        for (const column of child.columns) {
          if (
            column.references &&
            column.references.schema === tab.schema &&
            column.references.table === tab.table &&
            column.references.column === pk.name
          ) {
            found.push({
              label: `${child.schema}.${child.name} · ${column.name}`,
              schema: child.schema,
              table: child.name,
              column: column.name,
            });
          }
        }
      }
    }
    return found;
  }, [catalog, tab.schema, tab.table]);

  const { edits, inserts, deletes } = tab;
  const rows = useMemo<RowItem[]>(() => {
    if (!data) return [];
    const names = data.columns.map((column) => column.name);
    const removed = new Set(deletes);
    const loaded = data.rows.map((values, index): RowItem => {
      const rowId = data.rowIds[index];
      const key = loadedRowKey(rowId, index);
      const changes = rowId ? edits[rowId] : undefined;
      if (rowId && removed.has(rowId)) return { key, values, state: 'deleted' };
      if (!changes) return { key, values, state: 'loaded' };
      const merged = values.map((value, column) => {
        const change = changes[names[column]!];
        return change ? change.value : value;
      });
      return { key, values: merged, state: 'changed' };
    });
    const drafts = inserts.map((row): RowItem => ({
      key: draftRowKey(row),
      values: names.map((name) => row.values[name] ?? null),
      state: 'draft',
    }));
    return [...loaded, ...drafts];
  }, [data, edits, inserts, deletes]);

  const filtered = useMemo(() => {
    const active = Object.entries(filters)
      .filter(([, value]) => value.trim())
      .map(([key, value]) => [indexFromKey(key), value.trim().toLowerCase()] as const);
    if (active.length === 0) return rows;
    return rows.filter(
      (row) =>
        // A new row stays in view until it is saved, or it would seem to be lost.
        row.state === 'draft' ||
        active.every(([index, needle]) => (row.values[index] ?? '').toLowerCase().includes(needle)),
    );
  }, [rows, filters]);
  const selectedIndex = filtered.findIndex((row) => row.key === tab.selectedRow);
  const selected = filtered[selectedIndex];

  const visibleColumns = useMemo<VisibleColumn[]>(() => {
    if (!data) return [];
    const base = data.columns.map((column, index) => ({ column, index }));
    const ordered = order
      ? [...base].sort((a, b) => {
          const left = order.indexOf(a.column.name);
          const right = order.indexOf(b.column.name);
          return (left === -1 ? order.length : left) - (right === -1 ? order.length : right);
        })
      : base;
    return ordered.filter(({ column }) => !hidden.includes(column.name));
  }, [data, order, hidden]);

  /** Widths an untouched column would get from its content; overrides in `widths` win. */
  const autoWidths = useMemo(() => {
    if (!data) return new Map<string, number>();
    const values = rows.map((row) => row.values);
    return new Map(
      visibleColumns.map(({ column, index }) => [
        columnKey(index, column.name),
        columnWidth(column.name, values, index),
      ]),
    );
  }, [data, rows, visibleColumns]);

  const columns = useMemo<GridColumn[]>(() => {
    if (!data) return [];
    return visibleColumns.map(({ column, index }) => {
      const key = columnKey(index, column.name);
      return {
        key,
        label: column.name,
        subLabel: column.dataType,
        icon: column.primaryKey ? 'key' : undefined,
        width: widths[key] ?? autoWidths.get(key),
        // A remembered width may be narrower than the values; the grid grows it
        // back while it has room, so a timestamp is never shown as "2025".
        fitWidth: autoWidths.get(key),
        align: isNumericType(column.dataType) ? 'right' : 'left',
        sorted: tab.orderBy?.[0]?.column === column.name ? tab.orderBy[0].direction : undefined,
      };
    });
  }, [data, tab.orderBy, visibleColumns, widths, autoWidths]);

  const transposed = useMemo(() => {
    if (!data) return null;
    const rowCount = Math.min(data.rows.length, 30);
    const gridColumns: GridColumn[] = [
      { key: 'field', label: 'Field', width: 220 },
      ...Array.from({ length: rowCount }, (_, index) => ({
        key: `r${index}`,
        label: `#${data.offset + index + 1}`,
        width: 160,
      })),
    ];
    const gridRows = visibleColumns.map(({ column, index }) => ({
      name: column.name,
      type: column.dataType,
      values: data.rows.slice(0, rowCount).map((row) => row[index] ?? null),
    }));
    return { columns: gridColumns, rows: gridRows };
  }, [data, visibleColumns]);

  if (!data) {
    return (
      <div className="db-table">
        {tab.loading ? (
          <Loading label="Loading table…" />
        ) : tab.error ? (
          <EmptyState
            icon="error"
            title="Could not load the table"
            hint={tab.error}
            action={
              <Button
                variant="secondary"
                icon="refresh"
                onClick={() => void useDb.getState().reloadTable(tab.id)}
              >
                Try again
              </Button>
            }
          />
        ) : null}
      </div>
    );
  }

  const pending = pendingChanges(tab);
  const locked = isLocked(tab);
  const canEdit = data.editable && !locked;
  const startRow = data.offset + 1;
  const endRow = data.offset + data.rowCount;

  const indexOf = (name: string): number => data.columns.findIndex((item) => item.name === name);
  const valueFor = (row: RowItem, name: string): string | null => row.values[indexOf(name)] ?? null;
  const dataTypeOf = (name: string): string | undefined => data.columns[indexOf(name)]?.dataType;

  const isEdited = (row: RowItem, name: string): boolean => {
    if (row.state === 'draft') {
      const draft = inserts.find((item) => draftRowKey(item) === row.key);
      return !!draft && Object.hasOwn(draft.values, name);
    }
    const rowId = rowIdOf(row.key);
    return rowId !== null && !!edits[rowId] && Object.hasOwn(edits[rowId], name);
  };

  const moveColumn = (name: string, delta: number) => {
    const names = visibleColumns.map(({ column }) => column.name);
    const position = names.indexOf(name);
    const target = position + delta;
    if (position < 0 || target < 0 || target >= names.length) return;
    [names[position], names[target]] = [names[target]!, names[position]!];
    setOrder(names);
  };

  const beginEdit = (row: RowItem, column: string, cell: Element | null) => {
    if (!canEdit || row.state === 'deleted') return;
    closeInspect();
    setEditing({ row: row.key, column, value: valueFor(row, column), placement: editorPlacement(cell) });
    const reference = references.get(column);
    setLookup(null);
    if (!reference) return;
    void useDb
      .getState()
      .lookupValues(tab.id, reference)
      .then((values) => setLookup({ column, values }));
  };

  const setCell = (row: RowItem, column: string, value: string | null) =>
    useDb.getState().setCell(tab.id, row.key, column, value);

  const openCellMenu = (event: React.MouseEvent, row: RowItem, column: string) => {
    event.preventDefault();
    const cell = cellOf(event.target);
    const store = useDb.getState();
    store.selectRow(tab.id, row.key);
    const editable = canEdit && row.state !== 'deleted';
    setMenu({
      x: event.clientX,
      y: event.clientY,
      entries: [
        {
          label: 'Edit Cell',
          icon: 'edit',
          disabled: !editable,
          onSelect: () => beginEdit(row, column, cell),
        },
        {
          label: 'Set NULL',
          icon: 'minus',
          disabled: !editable,
          onSelect: () => setCell(row, column, null),
        },
        {
          label: 'Set Empty String',
          icon: 'code',
          disabled: !editable,
          onSelect: () => setCell(row, column, ''),
        },
        { separator: true },
        {
          label: 'Copy Value',
          icon: 'copy',
          onSelect: () => void store.copy(valueFor(row, column) ?? 'NULL'),
        },
        {
          label: 'Copy Row as JSON',
          icon: 'copy',
          onSelect: () =>
            void store.copy(
              JSON.stringify(
                Object.fromEntries(data.columns.map((item, index) => [item.name, row.values[index] ?? null])),
                null,
                2,
              ),
            ),
        },
        { separator: true },
        row.state === 'changed' || row.state === 'deleted'
          ? {
              label: row.state === 'deleted' ? 'Keep Row' : 'Revert Row',
              icon: 'discard',
              disabled: !canEdit,
              onSelect: () => store.revertRow(tab.id, row.key),
            }
          : {
              label: 'Delete Row',
              icon: 'trash',
              danger: true,
              disabled: !canEdit,
              onSelect: () => store.deleteRow(tab.id, row.key),
            },
      ],
    });
  };

  const columnMenu = (column: GridColumn): MenuEntry[] => {
    const name = nameFromKey(column.key);
    const index = indexFromKey(column.key);
    const sortBy = (direction: 'asc' | 'desc') =>
      void useDb.getState().changeTable(tab.id, { orderBy: [{ column: name, direction }], offset: 0 });
    return [
      { label: 'Sort Ascending', icon: 'arrow-up', disabled: locked, onSelect: () => sortBy('asc') },
      { label: 'Sort Descending', icon: 'arrow-down', disabled: locked, onSelect: () => sortBy('desc') },
      {
        label: 'Original Order',
        icon: 'discard',
        disabled: locked || !tab.orderBy,
        onSelect: () => void useDb.getState().changeTable(tab.id, { orderBy: undefined, offset: 0 }),
      },
      { separator: true },
      {
        label: 'Column Summary',
        icon: 'summary',
        onSelect: () => {
          closeInspect();
          setSummary(index);
        },
      },
      { label: 'Copy Name', icon: 'copy', onSelect: () => void useDb.getState().copy(name) },
      { label: 'Hide Column', icon: 'eye', onSelect: () => setHidden((all) => [...all, name]) },
    ];
  };

  const exportPage = async (format: 'csv' | 'json' | 'sql') => {
    try {
      const result = await bridge.request<{ ok: boolean }>(DB_METHODS.exportData, {
        filename: `${tab.schema}.${tab.table}-${Date.now()}.${format}`,
        format,
        table: `${tab.schema}.${tab.table}`,
        columns: data.columns,
        // Only what is in the database: a change that is not submitted may never get there.
        rows: data.rows,
      });
      if (result.ok) useDb.getState().toast('success', 'Table page exported.');
    } catch (error) {
      useDb.getState().toast('error', 'Could not export the table.', errorDetail(error));
    }
  };

  return (
    <div className="db-table">
      <div className="db-table-toolbar">
        <span className="db-table-name">
          <Icon name="table" size={13} />
          {tab.schema}.{tab.table}
          {data.pkColumns.length > 0 ? (
            <span className="db-pk" title={`Primary key: ${data.pkColumns.join(', ')}`}>
              <Icon name="key" size={10} /> {data.pkColumns.join(', ')}
            </span>
          ) : (
            <span className="db-no-pk">no primary key</span>
          )}
        </span>
        {tab.filters?.map((filter) => (
          <button
            type="button"
            key={filter.column}
            className="db-filter-chip"
            title="Clear this filter"
            onClick={() =>
              void useDb.getState().changeTable(tab.id, {
                filters: tab.filters?.filter((item) => item !== filter),
                offset: 0,
              })
            }
          >
            <span>
              {filter.column} = {filter.value}
            </span>
            <Icon name="close" size={10} />
          </button>
        ))}
        <span className="grow" />
        <Button
          icon="plus"
          title="Add a draft row"
          onClick={() => useDb.getState().addRow(tab.id)}
          disabled={!canEdit}
        >
          Add Row
        </Button>
        <Button
          icon="trash"
          title="Delete the selected row"
          onClick={() => selected && useDb.getState().deleteRow(tab.id, selected.key)}
          disabled={!canEdit || !selected || selected.state === 'deleted'}
        >
          Delete
        </Button>
        <Button
          icon="discard"
          title="Discard every pending edit"
          onClick={() => useDb.getState().revertEdits(tab.id)}
          disabled={pending === 0 || locked}
        >
          Revert
        </Button>
        <Button
          variant="primary"
          icon="check"
          title="Apply pending inserts, updates and deletes"
          onClick={() => void useDb.getState().submitEdits(tab.id)}
          disabled={!canEdit || pending === 0}
        >
          {tab.saving ? 'Saving…' : `Submit${pending > 0 ? ` (${pending})` : ''}`}
        </Button>
        <div className="divider" />
        <div className="db-table-actions">
          <IconButton
            icon="filter"
            label="Filter rows"
            active={filterOpen}
            onClick={() => {
              setFilterOpen((open) => !open);
              if (filterOpen) setFilters({});
            }}
          />
          <IconButton
            icon="refresh"
            label="Reload table"
            onClick={() => void useDb.getState().reloadTable(tab.id)}
          />
          <IconButton
            icon="eye"
            label="Choose visible columns"
            active={columnsOpen}
            data-columns-toggle="true"
            onClick={() => setColumnsOpen((open) => !open)}
          />
          <IconButton
            icon="layers"
            label={transpose ? 'Show rows' : 'Transpose view'}
            active={transpose}
            onClick={() => setTranspose((value) => !value)}
          />
          <IconButton
            icon="code"
            label="Show the table DDL"
            onClick={() => void useDb.getState().openDdl(tab.connectionId, tab.schema, tab.table)}
          />
          <IconButton
            icon="cloud-download"
            label="Export this page as CSV"
            onClick={() => void exportPage('csv')}
          />
          <IconButton
            icon="copy"
            label="Export this page as SQL inserts"
            onClick={() => void exportPage('sql')}
          />
        </div>
        {!data.editable && <span className="db-readonly">read only</span>}
      </div>

      {columnsOpen && (
        <div className="db-columns-popover">
          <div className="db-columns-actions">
            <button
              type="button"
              className="lat-btn"
              title="Reset every column to the width its content needs"
              onClick={() => {
                setPinned([]);
                setWidths({});
              }}
            >
              Reset widths
            </button>
          </div>
          {data.columns.map((column) => {
            const hiddenColumn = hidden.includes(column.name);
            return (
              <div className="db-columns-row" key={column.name}>
                <Checkbox
                  checked={!hiddenColumn}
                  label={column.name}
                  onChange={(checked) =>
                    setHidden((all) =>
                      checked ? all.filter((name) => name !== column.name) : [...all, column.name],
                    )
                  }
                />
                <span className="name">{column.name}</span>
                <span className="type">{column.dataType}</span>
                <span className="grow" />
                <button
                  type="button"
                  className="lat-iconbtn"
                  title="Move left"
                  disabled={visibleColumns[0]?.column.name === column.name}
                  onClick={() => moveColumn(column.name, -1)}
                >
                  <Icon name="chevron-left" size={11} />
                </button>
                <button
                  type="button"
                  className="lat-iconbtn"
                  title="Move right"
                  disabled={visibleColumns[visibleColumns.length - 1]?.column.name === column.name}
                  onClick={() => moveColumn(column.name, 1)}
                >
                  <Icon name="chevron-right" size={11} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {tab.error && (
        <div className="db-error-banner">
          <Icon name="error" size={13} />
          <span>{tab.error}</span>
        </div>
      )}
      <div className={`db-table-body ${narrow ? 'narrow' : ''}`} ref={bodyRef}>
        {transpose && transposed ? (
          <Grid
            rows={transposed.rows}
            columns={transposed.columns}
            rowHeight={uiMetrics().row}
            rowKey={(row) => row.name}
            renderCell={(row, column) => {
              if (column.key === 'field') return <span title={row.type}>{row.name}</span>;
              const value = row.values[Number(column.key.slice(1))];
              return <span className={value === null ? 'db-null' : ''}>{value ?? 'NULL'}</span>;
            }}
          />
        ) : (
          <Grid
            rows={filtered}
            columns={columns}
            rowHeight={uiMetrics().row}
            resizable
            onColumnResize={(key, width) => setWidths((all) => ({ ...all, [key]: width }))}
            onColumnReset={(key) => {
              unpin(key);
              setWidths((all) => {
                const next = { ...all };
                delete next[key];
                return next;
              });
            }}
            pinned={pinned}
            onPinColumn={(key) => setPinned((keys) => (keys.includes(key) ? keys : [...keys, key]))}
            cellClassName={(row, _index, column) =>
              editing && editing.row === row.key && editing.column === nameFromKey(column.key)
                ? 'editing'
                : undefined
            }
            filters={
              filterOpen
                ? {
                    values: filters,
                    onChange: (key, value) => setFilters((all) => ({ ...all, [key]: value })),
                  }
                : undefined
            }
            rowKey={(row) => row.key}
            selectedIndex={selectedIndex}
            onSelect={(index) => useDb.getState().selectRow(tab.id, filtered[index]?.key ?? null)}
            onSort={(column) => void useDb.getState().sortTable(tab.id, nameFromKey(column.key))}
            onColumnMenu={(column, position) => setMenu({ ...position, entries: columnMenu(column) })}
            onCellDoubleClick={(row, _index, column, event) =>
              beginEdit(row, nameFromKey(column.key), cellOf(event.target))
            }
            onCellClick={(row, _index, column, event) => {
              setSummary(null);
              const name = nameFromKey(column.key);
              const type = dataTypeOf(name);
              const reference = references.get(name);
              const current = valueFor(row, name);
              if ((event.metaKey || event.ctrlKey) && reference && current !== null) {
                useDb
                  .getState()
                  .openTable(tab.connectionId, reference.schema, reference.table, [
                    { column: reference.column, op: 'eq', value: current },
                  ]);
                return;
              }
              const pk = data.pkColumns[0];
              const relations =
                pk && name === pk
                  ? children.map((child) => ({
                      label: child.label,
                      onClick: () =>
                        useDb
                          .getState()
                          .openTable(tab.connectionId, child.schema, child.table, [
                            { column: child.column, op: 'eq', value: current ?? '' },
                          ]),
                    }))
                  : [];
              scheduleInspect({ field: name, type, value: current, relations });
            }}
            rowClassName={(row) => ROW_CLASSES[row.state]}
            renderCell={(row, column) => {
              const columnName = nameFromKey(column.key);
              const display = row.values[indexFromKey(column.key)] ?? null;
              if (editing && editing.row === row.key && editing.column === columnName) {
                const { flip, inset } = editing.placement;
                return (
                  <span
                    className={`db-cell-edit ${flip ? 'flip' : ''}`}
                    style={flip ? { right: `${inset - 1}px` } : undefined}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <CellEditor
                      value={editing.value}
                      type={dataTypeOf(columnName) ?? 'text'}
                      hasChoices={references.has(columnName)}
                      choices={lookup?.column === columnName ? lookup.values : undefined}
                      onCommit={(value) => {
                        setCell(row, columnName, value);
                        setEditing(null);
                      }}
                      onCancel={() => setEditing(null)}
                    />
                  </span>
                );
              }
              const reference = references.get(columnName);
              return (
                <span
                  className={`${display === null ? 'db-null' : cellTone(dataTypeOf(columnName), display)} ${isEdited(row, columnName) ? 'db-cell-edited' : ''} ${
                    reference ? 'db-fk' : ''
                  }`}
                  title={
                    reference
                      ? `${display ?? 'NULL'} · ${formatShortcut('Mod')}-click to open ${reference.schema}.${reference.table}.${reference.column}`
                      : (display ?? 'NULL')
                  }
                  onContextMenu={(event) => openCellMenu(event, row, columnName)}
                >
                  {display === null ? (row.state === 'draft' ? 'default' : 'NULL') : display}
                </span>
              );
            }}
            empty={<div className="lat-empty">This table has no rows on this page.</div>}
          />
        )}
        {inspected && (
          <ValueInspector
            field={inspected.field}
            type={inspected.type}
            value={inspected.value}
            relations={inspected.relations}
            onClose={closeInspect}
            onCopy={(text) => void useDb.getState().copy(text)}
            placement={narrow ? 'bottom' : 'side'}
          />
        )}
        {summary !== null && !inspected && (
          <ColumnPanel
            result={data}
            index={summary}
            onClose={() => setSummary(null)}
            placement={narrow ? 'bottom' : 'side'}
          />
        )}
      </div>
      <div className="lat-statusline">
        <span>{data.rowCount === 0 ? 'No rows' : `Rows ${startRow}–${endRow}`}</span>
        {data.truncated && <span className="lat-faint">more rows available</span>}
        {tab.loading && <span className="lat-spinner small" />}
        {pending > 0 && <span className="db-pending-status">{pending} not submitted</span>}
        {data.editable && <span className="lat-faint db-table-hint">Double-click a cell to edit</span>}
        <span className="grow" />
        <button
          type="button"
          className="lat-btn"
          disabled={data.offset === 0 || locked}
          onClick={() =>
            void useDb.getState().changeTable(tab.id, { offset: Math.max(0, data.offset - data.limit) })
          }
        >
          <Icon name="chevron-left" size={12} /> Previous
        </button>
        <button
          type="button"
          className="lat-btn"
          disabled={!data.truncated || locked}
          onClick={() => void useDb.getState().changeTable(tab.id, { offset: data.offset + data.limit })}
        >
          Next <Icon name="chevron-right" size={12} />
        </button>
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} entries={menu.entries} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** Grid and filter key for a result column. */
function columnKey(index: number, name: string): string {
  return `${index}:${name}`;
}

/** Row cell that contains an event target. */
function cellOf(target: EventTarget | null): Element | null {
  return target instanceof Element ? target.closest('.cell') : null;
}

/** Opens the inline editor leftwards, pulled inside the visible grid, when it would overflow. */
function editorPlacement(cell: Element | null): EditorPlacement {
  const wrap = cell?.closest('.lat-grid-wrap');
  if (!cell || !wrap) return { flip: false, inset: 0 };
  const box = cell.getBoundingClientRect();
  const view = wrap.getBoundingClientRect();
  const flip = box.right + Math.min(EDITOR_WIDTH, window.innerWidth * 0.7) > view.right;
  return { flip, inset: flip ? Math.max(0, box.right - (view.right - FLIP_MARGIN)) : 0 };
}

/** Column name encoded in a grid or filter key of the form `${index}:${name}`. */
function nameFromKey(key: string): string {
  return key.split(':').slice(1).join(':');
}

/** Column index encoded in a grid or filter key. */
function indexFromKey(key: string): number {
  return Number(key.slice(0, key.indexOf(':')));
}

const ROW_CLASSES: Record<RowItem['state'], string> = {
  loaded: '',
  changed: 'db-row-pending',
  deleted: 'db-row-delete',
  draft: 'db-row-insert',
};
