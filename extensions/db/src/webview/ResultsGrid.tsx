import { useMemo, useState } from 'react';
import type { QueryResult } from '@lattice/protocol';
import { isNumericType } from '@lattice/protocol';
import {
  Grid,
  Icon,
  SearchInput,
  uiMetrics,
  useDelayedState,
  useEscapeKey,
  useNarrowPanel,
  type GridColumn,
} from '@lattice/ui/core';
import { useDb } from './store';
import { INSPECT_DELAY, ValueInspector, type InspectedValue } from './ValueInspector';

export function ResultsGrid({
  result,
  fetching,
  onFetchMore,
  onExport,
  onCopy,
}: {
  result: QueryResult;
  fetching?: boolean;
  onFetchMore?: () => void;
  onExport?: (format: 'csv' | 'json' | 'sql') => void;
  onCopy?: (text: string) => void;
}) {
  // The row itself, because its position changes with the filter and the sorting.
  const [selected, setSelected] = useState<(string | null)[] | null>(null);
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<{ key: string; direction: 'asc' | 'desc' } | null>(null);
  // The panel opens a beat after the click, so the first half of a double click
  // cannot put the panel under the pointer and swallow the copy.
  const {
    value: inspected,
    schedule: scheduleInspect,
    cancel: cancelInspect,
    clear: closeInspect,
  } = useDelayedState<InspectedValue>(INSPECT_DELAY);
  const { ref: bodyRef, narrow } = useNarrowPanel();

  // Escape dismisses the value panel, as it would a tooltip or a dialog, and
  // cancels a click that is still waiting to open it.
  useEscapeKey(inspected !== null, closeInspect);
  // Subscribed so a density change repaints the grid at the new row height.
  useDb((state) => state.config.ui.density);
  const rows = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const visible = needle
      ? result.rows.filter((row) => row.some((cell) => cell !== null && cell.toLowerCase().includes(needle)))
      : result.rows;
    if (!sort) return visible;
    const index = Number(sort.key.split(':')[0]);
    const numeric = isNumericType(result.columns[index]?.dataType);
    return [...visible].sort((a, b) =>
      compareCells(a[index] ?? null, b[index] ?? null, numeric, sort.direction === 'desc'),
    );
  }, [result.rows, result.columns, filter, sort]);
  const columns = useMemo<GridColumn[]>(() => {
    return result.columns.map((column, index) => ({
      key: `${index}:${column.name}`,
      label: column.name,
      subLabel: column.dataType,
      icon: column.primaryKey ? 'key' : undefined,
      width: columnWidth(column.name, result.rows, index),
      fitWidth: columnWidth(column.name, result.rows, index),
      align: isNumericType(column.dataType) ? 'right' : 'left',
      sorted: sort?.key === `${index}:${column.name}` ? sort.direction : undefined,
    }));
  }, [result, sort]);

  return (
    <div className="db-result">
      <div className="db-result-toolbar">
        <SearchInput
          className="db-result-filter"
          value={filter}
          onChange={setFilter}
          placeholder="Filter rows"
        />
        <span className="db-rowcount">
          {filter.trim() && `${rows.length} of `}
          {result.truncated && 'first '}
          {result.rows.length} {result.rows.length === 1 ? 'row' : 'rows'}
        </span>
        <span className="db-duration">{result.durationMs} ms</span>
        {result.command && <span className="db-command">{result.command}</span>}
        <span className="grow" />
        {result.truncated && onFetchMore && (
          <button
            type="button"
            className="lat-btn"
            title="Fetch the next page of rows"
            disabled={fetching}
            onClick={onFetchMore}
          >
            <Icon name="arrow-down" size={12} /> {fetching ? 'Fetching…' : 'Fetch next'}
          </button>
        )}
        {onExport && (
          <span className="db-export">
            <button type="button" className="lat-btn" onClick={() => onExport('csv')} title="Export CSV">
              <Icon name="cloud-download" size={12} /> CSV
            </button>
            <button type="button" className="lat-btn" onClick={() => onExport('json')} title="Export JSON">
              <Icon name="copy" size={12} /> JSON
            </button>
            <button
              type="button"
              className="lat-btn"
              onClick={() => onExport('sql')}
              title="Export SQL inserts"
            >
              <Icon name="code" size={12} /> SQL
            </button>
          </span>
        )}
      </div>
      <div className={`db-result-body ${narrow ? 'narrow' : ''}`} ref={bodyRef}>
        <Grid
          rows={rows}
          rowHeight={uiMetrics().row}
          columns={columns}
          rowKey={(_, index) => String(index)}
          selectedIndex={selected ? rows.indexOf(selected) : -1}
          onSelect={(index) => setSelected(rows[index] ?? null)}
          onSort={(column) =>
            setSort((current) =>
              current?.key === column.key
                ? { key: column.key, direction: current.direction === 'asc' ? 'desc' : 'asc' }
                : { key: column.key, direction: 'asc' },
            )
          }
          onCellClick={(row, _index, column) => {
            const index = Number(column.key.split(':')[0]);
            scheduleInspect({
              field: column.key.split(':').slice(1).join(':'),
              type: result.columns[index]?.dataType,
              value: row[index] ?? null,
            });
          }}
          onCellDoubleClick={
            onCopy
              ? (row, _index, column) => {
                  cancelInspect();
                  const index = Number(column.key.split(':')[0]);
                  if (Number.isInteger(index)) onCopy(row[index] ?? 'NULL');
                }
              : undefined
          }
          renderCell={(row, column) => {
            const index = Number(column.key.split(':')[0]);
            const value = row[index] ?? null;
            if (value === null) return <span className="db-null">NULL</span>;
            return <span title={value}>{value}</span>;
          }}
          empty={<div className="lat-empty">Query returned no rows.</div>}
        />
        {inspected && (
          <ValueInspector
            field={inspected.field}
            type={inspected.type}
            value={inspected.value}
            onClose={closeInspect}
            onCopy={(text) => void useDb.getState().copy(text)}
            placement={narrow ? 'bottom' : 'side'}
          />
        )}
      </div>
    </div>
  );
}

/** Orders two cells; NULL comes last in both directions. */
export function compareCells(
  a: string | null,
  b: string | null,
  numeric: boolean,
  descending: boolean,
): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  const order = numeric ? compareNumbers(a, b) : a.localeCompare(b);
  return descending ? -order : order;
}

function compareNumbers(a: string, b: string): number {
  // Above 2^53 a number would call two different keys equal.
  if (/^-?\d+$/.test(a) && /^-?\d+$/.test(b)) {
    const difference = BigInt(a) - BigInt(b);
    return difference < 0n ? -1 : difference > 0n ? 1 : 0;
  }
  const difference = Number(a) - Number(b);
  return Number.isNaN(difference) ? a.localeCompare(b) : difference;
}

export function columnWidth(name: string, rows: (string | null)[][], index: number): number {
  let longest = name.length;
  const limit = Math.min(rows.length, 40);
  for (let row = 0; row < limit; row++) {
    const value = rows[row]?.[index];
    if (value && value.length > longest) longest = value.length;
  }
  return Math.max(90, Math.min(320, longest * 7 + 28));
}
