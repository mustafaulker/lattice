import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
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
  formatShortcut,
  type GridColumn,
  type MenuEntry,
} from '@lattice/ui/core';
import type { TableTab } from './store';
import { useDb } from './store';
import { columnWidth } from './ResultsGrid';
import { INSPECT_DELAY, ValueInspector, type InspectedValue } from './ValueInspector';
import { dataIndex } from './rows';

/** The inline editor is `min(420px, 70vw)` wide in db.css; keep the two in step. */
const EDITOR_WIDTH = 420;
/** Room left between a flipped editor and the grid's right edge. */
const FLIP_MARGIN = 6;

type RowItem =
  | { kind: 'existing'; index: number; values: (string | null)[] }
  | { kind: 'insert'; index: number; values: (string | null)[] };

interface EditingCell {
  row: number;
  column: string;
  initial: string;
  value: string;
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
  useEscapeKey(true, closeInspect);
  const { ref: bodyRef, narrow } = useNarrowPanel();
  const catalog = useDb((state) => state.catalog);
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

  const rows = useMemo<RowItem[]>(() => {
    if (!data) return [];
    const items: RowItem[] = [];
    data.rows.forEach((values, index) => {
      const rowId = data.rowIds[index];
      if (rowId && tab.deletes.includes(rowId)) return;
      items.push({ kind: 'existing', index, values });
    });
    tab.inserts.forEach((values, index) => {
      items.push({
        kind: 'insert',
        index,
        values: data.columns.map((column) => values[column.name] ?? null),
      });
    });
    return items;
  }, [data, tab.deletes, tab.inserts]);

  const filtered = useMemo(() => {
    if (!data) return [];
    const active = Object.entries(filters).filter(([, value]) => value.trim());
    if (active.length === 0) return rows;
    const indexOf = new Map(data.columns.map((column, index) => [column.name, index]));
    return rows.filter((row) =>
      active.every(([key, needle]) => {
        const name = nameFromKey(key);
        return (cellValue(row, name, data, tab, indexOf) ?? '')
          .toLowerCase()
          .includes(needle.trim().toLowerCase());
      }),
    );
    // oxlint-disable-next-line react/exhaustive-deps -- cellValue reads only these parts of the tab
  }, [data, rows, filters, tab.inserts, tab.edits]);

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
          <EmptyState icon="error" title="Could not load the table" hint={tab.error} />
        ) : (
          <EmptyState
            icon="table"
            title="No rows"
            hint="This table is empty, or the current filters hide every row."
          />
        )}
      </div>
    );
  }

  const pending = Object.keys(tab.edits).length + tab.inserts.length + tab.deletes.length;
  const startRow = data.offset + 1;
  const endRow = data.offset + data.rowCount;
  const columnIndex = new Map(data.columns.map((column, index) => [column.name, index]));

  const valueFor = (row: RowItem, columnName: string): string | null =>
    cellValue(row, columnName, data, tab, columnIndex);

  const dataTypeOf = (name: string): string | undefined =>
    data.columns.find((item) => item.name === name)?.dataType;

  const isEdited = (row: RowItem, columnName: string): boolean => {
    if (row.kind === 'insert')
      return Object.prototype.hasOwnProperty.call(tab.inserts[row.index] ?? {}, columnName);
    const rowId = data.rowIds[row.index];
    return (
      !!rowId && !!tab.edits[rowId] && Object.prototype.hasOwnProperty.call(tab.edits[rowId]!, columnName)
    );
  };

  const moveColumn = (name: string, delta: number) => {
    const names = visibleColumns.map(({ column }) => column.name);
    const position = names.indexOf(name);
    const target = position + delta;
    if (position < 0 || target < 0 || target >= names.length) return;
    [names[position], names[target]] = [names[target]!, names[position]!];
    setOrder(names);
  };

  const beginEdit = (row: number, columnName: string, cell: Element | null) => {
    if (!data.editable) return;
    closeInspect();
    // Row numbers come from the grid, which renders the filtered list.
    const item = filtered[row];
    if (!item) return;
    const current = valueFor(item, columnName);
    setEditing({
      row,
      column: columnName,
      initial: current ?? '',
      value: current ?? '',
      placement: editorPlacement(cell),
    });
    const reference = references.get(columnName);
    if (reference) {
      setLookup(null);
      void useDb
        .getState()
        .lookupValues(tab.id, reference)
        .then((values) => setLookup({ column: columnName, values }));
    }
  };

  const finishEdit = (commit: boolean) => {
    if (!editing) return;
    const item = filtered[editing.row];
    if (commit && item && editing.value !== editing.initial) {
      useDb.getState().setCell(tab.id, dataIndex(item, data.rows.length), editing.column, editing.value);
    }
    setEditing(null);
  };

  const openCellMenu = (event: React.MouseEvent, row: RowItem, columnName: string) => {
    event.preventDefault();
    setMenu({
      x: event.clientX,
      y: event.clientY,
      entries: [
        {
          label: 'Edit Cell',
          icon: 'edit',
          onSelect: () => beginEdit(filtered.indexOf(row), columnName, cellOf(event.target)),
        },
        {
          label: 'Set NULL',
          icon: 'minus',
          onSelect: () =>
            useDb.getState().setCell(tab.id, dataIndex(row, data.rows.length), columnName, null),
        },
        {
          label: 'Set Empty String',
          icon: 'code',
          onSelect: () => useDb.getState().setCell(tab.id, dataIndex(row, data.rows.length), columnName, ''),
        },
        { separator: true },
        {
          label: 'Copy Value',
          icon: 'copy',
          onSelect: () => void useDb.getState().copy(valueFor(row, columnName) ?? 'NULL'),
        },
      ],
    });
  };

  const exportPage = async (format: 'csv' | 'json' | 'sql') => {
    try {
      await bridge.request(DB_METHODS.exportData, {
        filename: `${tab.schema}.${tab.table}-${Date.now()}.${format}`,
        format,
        table: `${tab.schema}.${tab.table}`,
        columns: data.columns,
        rows: rows.map((row) => data.columns.map((column) => valueFor(row, column.name))),
      });
      useDb.getState().toast('success', 'Table page exported.');
    } catch (error) {
      useDb
        .getState()
        .toast(
          'error',
          'Could not export the table.',
          error instanceof Error ? error.message : String(error),
        );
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
            onClick={() => void useDb.getState().clearTableFilter(tab.id, filter.column)}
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
          disabled={!data.editable}
        >
          Add Row
        </Button>
        <Button
          icon="trash"
          title="Delete the selected row"
          onClick={() => {
            const item = filtered[tab.selectedRow];
            if (item) useDb.getState().deleteRow(tab.id, dataIndex(item, data.rows.length));
          }}
          disabled={!data.editable || tab.selectedRow < 0}
        >
          Delete
        </Button>
        <Button
          icon="discard"
          title="Discard every pending edit"
          onClick={() => useDb.getState().revertEdits(tab.id)}
          disabled={pending === 0}
        >
          Revert
        </Button>
        <Button
          variant="primary"
          icon="check"
          title="Apply pending inserts, updates and deletes"
          onClick={() => void useDb.getState().submitEdits(tab.id)}
          disabled={!data.editable || pending === 0}
        >
          Submit{pending > 0 ? ` (${pending})` : ''}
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
            onClick={() => void useDb.getState().loadTable(tab.id, data.offset)}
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
            onClick={() => void useDb.getState().openDdl(tab.schema, tab.table)}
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
            cellClassName={(_row, index, column) =>
              editing && editing.row === index && editing.column === nameFromKey(column.key)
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
            rowKey={(row) => (row.kind === 'existing' ? `r${row.index}` : `i${row.index}`)}
            selectedIndex={tab.selectedRow}
            onSelect={(index) => useDb.getState().updateTab(tab.id, { selectedRow: index } as never)}
            onSort={(column) => void useDb.getState().setTableOrder(tab.id, nameFromKey(column.key))}
            onCellDoubleClick={(_row, index, column, event) =>
              beginEdit(index, nameFromKey(column.key), cellOf(event.target))
            }
            onCellClick={(row, _index, column, event) => {
              if (editing) finishEdit(true);
              const name = nameFromKey(column.key);
              const type = dataTypeOf(name);
              const reference = references.get(name);
              const current = valueFor(row, name);
              if ((event.metaKey || event.ctrlKey) && reference && current !== null) {
                void useDb.getState().openTable(reference.schema, reference.table, {
                  column: reference.column,
                  value: current,
                });
                return;
              }
              const pk = data.pkColumns[0];
              const relations =
                pk && name === pk
                  ? children.map((child) => ({
                      label: child.label,
                      onClick: () =>
                        void useDb.getState().openTable(child.schema, child.table, {
                          column: child.column,
                          value: current ?? '',
                        }),
                    }))
                  : [];
              scheduleInspect({ field: name, type, value: current, relations });
            }}
            rowClassName={(row) => {
              if (row.kind === 'insert') return 'db-row-insert';
              const rowId = data.rowIds[row.index];
              const pending = rowId ? tab.edits[rowId] : undefined;
              return pending && Object.keys(pending).length > 0 ? 'db-row-pending' : '';
            }}
            renderCell={(row, column, rowIndexFromPosition) => {
              const columnName = nameFromKey(column.key);
              const display = valueFor(row, columnName);
              const rowIndex = rowIndexFromPosition;
              const cellEditing = editing && editing.row === rowIndex && editing.column === columnName;
              if (cellEditing) {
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
                      datalist={lookup?.column === columnName ? lookup.values : undefined}
                      onChange={(value) => setEditing({ ...editing, value })}
                      onCommit={() => finishEdit(true)}
                      onCancel={() => finishEdit(false)}
                      onNull={() => {
                        useDb.getState().setCell(tab.id, dataIndex(row, data.rows.length), columnName, null);
                        setEditing(null);
                      }}
                    />
                  </span>
                );
              }
              const reference = references.get(columnName);
              return (
                <span
                  className={`${display === null ? 'db-null' : ''} ${isEdited(row, columnName) ? 'db-cell-edited' : ''} ${
                    reference ? 'db-fk' : ''
                  }`}
                  title={
                    reference
                      ? `${display ?? 'NULL'} · ${formatShortcut('Mod')}-click to open ${reference.schema}.${reference.table}.${reference.column}`
                      : (display ?? 'NULL')
                  }
                  onContextMenu={(event) => openCellMenu(event, row, columnName)}
                >
                  {display === null ? (row.kind === 'insert' ? '' : 'NULL') : display}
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
      </div>
      <div className="lat-statusline">
        <span>
          {startRow}–{Math.max(startRow, endRow)} of {data.rowCount}
        </span>
        {data.truncated && <span className="lat-faint">more rows available</span>}
        {pending > 0 && <span className="db-pending-status">{pending} pending changes</span>}
        {data.editable && <span className="lat-faint db-table-hint">Double-click a cell to edit</span>}
        <span className="grow" />
        <button
          type="button"
          className="lat-btn"
          disabled={data.offset === 0}
          onClick={() => void useDb.getState().loadTable(tab.id, Math.max(0, data.offset - data.limit))}
        >
          <Icon name="chevron-left" size={12} /> Previous
        </button>
        <button
          type="button"
          className="lat-btn"
          disabled={!data.truncated}
          onClick={() => void useDb.getState().loadTable(tab.id, data.offset + data.limit)}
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

/** Current cell text, preferring pending edits and insert drafts over the loaded row. */
function cellValue(
  row: RowItem,
  name: string,
  data: NonNullable<TableTab['data']>,
  tab: TableTab,
  indexOf: Map<string, number>,
): string | null {
  if (row.kind === 'insert') {
    const insert = tab.inserts[row.index];
    return insert && Object.prototype.hasOwnProperty.call(insert, name) ? (insert[name] ?? null) : null;
  }
  const column = indexOf.get(name) ?? -1;
  const rowId = data.rowIds[row.index];
  const pendingRow = rowId ? tab.edits[rowId] : undefined;
  if (pendingRow && Object.prototype.hasOwnProperty.call(pendingRow, name)) return pendingRow[name] ?? null;
  return row.values[column] ?? null;
}

function toLocalInput(value: string): string {
  return value ? value.replace(' ', 'T').slice(0, 19) : '';
}

function fromLocalInput(value: string): string {
  if (!value) return '';
  return value.length === 16 ? `${value.replace('T', ' ')}:00` : value.replace('T', ' ');
}

/** Boolean select choice; PostgreSQL sends 't'/'f' and clients may send 'true'/'false'. */
const BOOLEAN_CHOICES: Record<string, string> = { t: 'true', true: 'true', f: 'false', false: 'false' };

function CellEditor({
  value,
  type,
  datalist,
  onChange,
  onCommit,
  onCancel,
  onNull,
}: {
  value: string;
  type: string;
  datalist?: string[];
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  onNull: () => void;
}) {
  const timezone = useRef(value.match(/([+-]\d{2}(?::?\d{2})?|Z)$/)?.[0] ?? '');
  const shared = {
    className: 'db-cell-input',
    autoFocus: true,
    onBlur: onCommit,
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Enter') onCommit();
      else if (event.key === 'Escape') onCancel();
    },
  } as const;

  const isBoolean = /^bool/i.test(type);
  const isDate = /^date$/i.test(type);
  const isTimestamp = /timestamp|time with/i.test(type);
  const isNumeric = isNumericType(type);

  return (
    <>
      {isBoolean ? (
        <select
          {...shared}
          value={BOOLEAN_CHOICES[value] ?? ''}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">NULL</option>
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      ) : isDate ? (
        <input
          {...shared}
          type="date"
          value={value.slice(0, 10)}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : isTimestamp ? (
        <input
          {...shared}
          type="datetime-local"
          step={1}
          value={toLocalInput(value)}
          onChange={(event) => onChange(`${fromLocalInput(event.target.value)}${timezone.current}`)}
        />
      ) : (
        <input
          {...shared}
          type={isNumeric ? 'number' : 'text'}
          step={isNumeric ? 'any' : undefined}
          list={datalist ? 'db-fk-values' : undefined}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      <button
        type="button"
        className="db-cell-null"
        title="Set NULL"
        onMouseDown={(event) => event.preventDefault()}
        onClick={onNull}
      >
        NULL
      </button>
      {datalist && (
        <datalist id="db-fk-values">
          {datalist.map((item) => (
            <option key={item} value={item} aria-label={item} />
          ))}
        </datalist>
      )}
    </>
  );
}
