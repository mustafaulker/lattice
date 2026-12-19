import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { uiMetrics } from '../config';
import { Icon, type IconName } from './Icon';

const COLUMN_WIDTH = 160;
const MIN_COLUMN_WIDTH = 60;
const ROW_NUMBER_WIDTH = 44;

/**
 * Rendered width per column.
 *
 * `fitWidth` is the width the content needs. A column narrower than that grows
 * while the grid has unused space, in column order, and keeps the width the
 * user picked once the space runs out. A column the user drags is pinned: the
 * handle must move the column it belongs to, not feed a width the grid hides.
 */
function fitColumns(
  columns: GridColumn[],
  viewport: number,
  gutter: number,
  pinned: readonly string[],
): number[] {
  const widths = columns.map((column) => column.width ?? COLUMN_WIDTH);
  let spare = Math.floor(viewport) - gutter - widths.reduce((total, width) => total + width, 0);
  if (spare <= 0) return widths;
  return widths.map((width, index) => {
    const column = columns[index];
    if (!column || pinned.includes(column.key)) return width;
    const needed = (column.fitWidth ?? width) - width;
    if (needed <= 0 || spare <= 0) return width;
    const grow = Math.min(needed, spare);
    spare -= grow;
    return width + grow;
  });
}

export interface GridColumn {
  key: string;
  label: ReactNode;
  subLabel?: ReactNode;
  width?: number;
  align?: 'left' | 'right';
  icon?: IconName;
  className?: string;
  sorted?: 'asc' | 'desc';
  /** Width the content needs; the column grows towards it while the grid has room. */
  fitWidth?: number;
}

export function Grid<T>({
  rows,
  columns,
  rowKey,
  rowHeight,
  selectedIndex,
  onSelect,
  onRowDoubleClick,
  onCellClick,
  onCellDoubleClick,
  onSort,
  onColumnMenu,
  resizable,
  onColumnResize,
  onColumnReset,
  pinned,
  onPinColumn,
  cellClassName,
  renderCell,
  showRowNumbers = true,
  empty,
  className,
  rowClassName,
  filters,
}: {
  rows: T[];
  columns: GridColumn[];
  rowKey: (row: T, index: number) => string;
  rowHeight?: number;
  selectedIndex?: number;
  onSelect?: (index: number) => void;
  onRowDoubleClick?: (row: T, index: number) => void;
  onCellClick?: (row: T, index: number, column: GridColumn, event: MouseEvent) => void;
  onSort?: (column: GridColumn) => void;
  /** Opens a menu for a column, from its header button or a right click. */
  onColumnMenu?: (column: GridColumn, position: { x: number; y: number }) => void;
  resizable?: boolean;
  onColumnResize?: (key: string, width: number) => void;
  /** Double click on a resizer; falls back to a fixed default width. */
  onColumnReset?: (key: string) => void;
  /** Columns the user sized by hand; they are not fitted to their content. */
  pinned?: readonly string[];
  onPinColumn?: (key: string) => void;
  cellClassName?: (row: T, index: number, column: GridColumn) => string | undefined;
  onCellDoubleClick?: (row: T, index: number, column: GridColumn, event: MouseEvent) => void;
  renderCell?: (row: T, column: GridColumn, rowIndex: number) => ReactNode;
  showRowNumbers?: boolean;
  empty?: ReactNode;
  className?: string;
  rowClassName?: (row: T, index: number) => string;
  filters?: { values: Record<string, string>; onChange: (key: string, value: string) => void };
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState(0);
  const size = rowHeight ?? uiMetrics().row;
  /** Leading track that holds the row numbers, or nothing when they are off. */
  const gutter = showRowNumbers ? ROW_NUMBER_WIDTH : 0;
  const widths = useMemo(
    () => fitColumns(columns, viewport, gutter, pinned ?? []),
    [columns, viewport, gutter, pinned],
  );
  const template = `${gutter > 0 ? `${gutter}px ` : ''}${widths.map((width) => `${width}px`).join(' ')}`;
  // The grid box must cover every column: rows are positioned inside it, so a
  // box limited to the viewport clips them and sideways scrolling shows header
  // cells over empty rows.
  const totalWidth = gutter + widths.reduce((total, width) => total + width, 0);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => size,
    overscan: 16,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [size, virtualizer]);

  const moveSelection = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || !onSelect || rows.length === 0) return;
    const current = selectedIndex ?? -1;
    const page = Math.max(1, Math.floor(event.currentTarget.clientHeight / size) - 2);
    const target = {
      ArrowDown: current + 1,
      ArrowUp: current - 1,
      PageDown: current + page,
      PageUp: current - page,
      Home: 0,
      End: rows.length - 1,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const index = Math.max(0, Math.min(rows.length - 1, target));
    onSelect(index);
    virtualizer.scrollToIndex(index);
  };

  // The grid widens a column the user had narrowed whenever the content needs
  // more room and the grid still has space left, so a value is never cut short
  // for no reason.
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => entry && setViewport(entry.contentRect.width));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      className={`lat-grid-wrap ${className ?? ''}`}
      ref={scrollRef}
      tabIndex={onSelect ? 0 : undefined}
      onKeyDown={moveSelection}
    >
      <div className="lat-grid" style={{ width: totalWidth, minWidth: '100%' }}>
        <div className="lat-grid-head" style={{ gridTemplateColumns: template, display: 'grid' }}>
          {showRowNumbers && <div className="rownum" />}
          {columns.map((column, index) => (
            <div
              key={column.key}
              className={`cell ${column.align === 'right' ? 'right' : ''} ${onSort ? 'sortable' : ''}`}
              title={
                typeof column.label === 'string'
                  ? [column.label, column.subLabel].filter((part) => typeof part === 'string').join(' · ')
                  : undefined
              }
              role={onSort ? 'button' : undefined}
              tabIndex={onSort ? 0 : undefined}
              aria-sort={
                column.sorted
                  ? column.sorted === 'asc'
                    ? 'ascending'
                    : 'descending'
                  : onSort
                    ? 'none'
                    : undefined
              }
              onClick={onSort ? () => onSort(column) : undefined}
              onContextMenu={
                onColumnMenu
                  ? (event) => {
                      event.preventDefault();
                      onColumnMenu(column, { x: event.clientX, y: event.clientY });
                    }
                  : undefined
              }
              onKeyDown={
                onSort
                  ? (event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        onSort(column);
                      }
                    }
                  : undefined
              }
            >
              <span className="name">
                {column.icon && <Icon name={column.icon} size={11} />}
                {column.label}
                {column.sorted && (
                  <Icon name={column.sorted === 'asc' ? 'chevron-up' : 'chevron-down'} size={10} />
                )}
              </span>
              {column.subLabel && <span className="sub">{column.subLabel}</span>}
              {onColumnMenu && (
                <button
                  type="button"
                  className="menu"
                  aria-label="Column menu"
                  onClick={(event) => {
                    event.stopPropagation();
                    const box = event.currentTarget.getBoundingClientRect();
                    onColumnMenu(column, { x: box.left, y: box.bottom + 4 });
                  }}
                  onKeyDown={(event) => event.stopPropagation()}
                >
                  <Icon name="chevron-down" size={10} />
                </button>
              )}
              {resizable && onColumnResize && (
                <ColumnResizer
                  startWidth={widths[index] ?? column.width ?? COLUMN_WIDTH}
                  onResize={(width) => {
                    onPinColumn?.(column.key);
                    onColumnResize(column.key, width);
                  }}
                  onReset={onColumnReset ? () => onColumnReset(column.key) : undefined}
                />
              )}
            </div>
          ))}
        </div>
        {filters && (
          <div className="lat-grid-filters" style={{ gridTemplateColumns: template, display: 'grid' }}>
            {showRowNumbers && <div className="rownum" />}
            {columns.map((column) => (
              <div key={column.key} className={`cell ${column.align === 'right' ? 'right' : ''}`}>
                <input
                  value={filters.values[column.key] ?? ''}
                  onChange={(event) => filters.onChange(column.key, event.target.value)}
                  placeholder="Filter…"
                  aria-label="Filter column"
                  spellCheck={false}
                />
              </div>
            ))}
          </div>
        )}
        {rows.length === 0 ? (
          (empty ?? <div className="lat-empty">No rows</div>)
        ) : (
          <div className="lat-grid-body" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const row = rows[virtualRow.index]!;
              return (
                <div
                  key={rowKey(row, virtualRow.index)}
                  className={`lat-grid-row ${selectedIndex === virtualRow.index ? 'selected' : ''} ${
                    rowClassName?.(row, virtualRow.index) || (virtualRow.index % 2 === 1 ? 'zebra' : '')
                  }`}
                  style={{
                    height: size,
                    transform: `translateY(${virtualRow.start}px)`,
                    gridTemplateColumns: template,
                    display: 'grid',
                  }}
                  onClick={() => onSelect?.(virtualRow.index)}
                  onDoubleClick={() => onRowDoubleClick?.(row, virtualRow.index)}
                >
                  {showRowNumbers && <div className="rownum">{virtualRow.index + 1}</div>}
                  {columns.map((column) => (
                    <div
                      key={column.key}
                      className={`cell ${column.align === 'right' ? 'right' : ''} ${column.className ?? ''} ${
                        cellClassName?.(row, virtualRow.index, column) ?? ''
                      }`}
                      onClick={(event) => onCellClick?.(row, virtualRow.index, column, event)}
                      onDoubleClick={(event) => onCellDoubleClick?.(row, virtualRow.index, column, event)}
                    >
                      {renderCell
                        ? renderCell(row, column, virtualRow.index)
                        : String((row as Record<string, unknown>)[column.key] ?? '')}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/** Drag handle that reports the column width while the pointer moves. */
function ColumnResizer({
  startWidth,
  onResize,
  onReset,
}: {
  startWidth: number;
  onResize: (width: number) => void;
  /** Double click returns the column to its content width. */
  onReset?: () => void;
}) {
  return (
    <span
      className="lat-col-resizer"
      role="separator"
      aria-orientation="vertical"
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const startX = event.clientX;
        const move = (moveEvent: PointerEvent) => {
          onResize(Math.max(MIN_COLUMN_WIDTH, startWidth + moveEvent.clientX - startX));
        };
        const end = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', end);
          window.removeEventListener('pointercancel', end);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', end, { once: true });
        window.addEventListener('pointercancel', end, { once: true });
      }}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => {
        event.stopPropagation();
        if (onReset) onReset();
        else onResize(COLUMN_WIDTH);
      }}
    />
  );
}
