import { isNumericType, type QueryColumn, type QueryResult } from '@lattice/protocol';
import { MAX_SERIES, type ChartSeries, type ChartType } from '@lattice/ui/core';

export type Aggregate = 'sum' | 'avg' | 'count' | 'min' | 'max';

/** What a result chart shows; columns are positions in the result. */
export interface ChartConfig {
  type: ChartType;
  x: number;
  y: number[];
  /** Column whose values become the series; takes a single `y`. */
  split: number | null;
  aggregate: Aggregate;
  stacked: boolean;
}

export interface ChartModel {
  labels: string[];
  series: ChartSeries[];
  /** Several rows share a label, so their values are combined. */
  combined: boolean;
  /** Labels that did not fit. */
  dropped: number;
}

type Rows = (string | null)[][];
type Source = Pick<QueryResult, 'columns' | 'rows'>;

const MAX_LABELS: Record<ChartType, number> = { bar: 80, line: 2000, area: 2000 };
const OTHER = 'Other';

export function isNumericColumn(column: QueryColumn, rows: Rows, index: number): boolean {
  if (isNumericType(column.dataType)) return true;
  // SQLite columns may have no type, or not the one their values have.
  if (column.dataType && !/^(?:any|blob|unknown)$/i.test(column.dataType)) return false;
  const values = rows.slice(0, 100).flatMap((row) => row[index] ?? []);
  return values.length > 0 && values.every((value) => value.trim() !== '' && Number.isFinite(Number(value)));
}

function isTime(column: QueryColumn): boolean {
  return /date|time/i.test(column.dataType);
}

function distinct(rows: Rows, index: number): number {
  return new Set(rows.map((row) => row[index])).size;
}

/** A first chart for a result, or null when nothing in it can be drawn. */
export function suggestChart({ columns, rows }: Source): ChartConfig | null {
  if (rows.length < 2) return null;
  const all = columns.map((_, index) => index);
  const numeric = all.filter((index) => isNumericColumn(columns[index]!, rows, index));
  // A key says which row it is, not how much.
  const measures = numeric.filter(
    (index) => !columns[index]!.primaryKey && !/(?:^|_)id$/i.test(columns[index]!.name),
  );
  const y = measures[0] ?? numeric[0];
  if (y === undefined) return null;
  const others = all.filter((index) => !numeric.includes(index));
  const time = others.find((index) => isTime(columns[index]!));
  const x = time ?? others[0] ?? numeric.find((index) => index !== y) ?? y;
  const split =
    distinct(rows, x) < rows.length
      ? (others.find((index) => index !== x && distinct(rows, index) <= MAX_SERIES) ?? null)
      : null;
  return {
    type: time === undefined ? 'bar' : 'line',
    x,
    y: split === null ? measures.slice(0, 3).filter((index) => index !== x || measures.length === 1) : [y],
    split,
    aggregate: 'sum',
    stacked: false,
  };
}

export function buildChart({ columns, rows }: Source, config: ChartConfig): ChartModel {
  const { x, y, split, aggregate } = config;
  const order = new Map<string, number>();
  for (const row of rows) {
    const label = row[x] ?? 'NULL';
    if (!order.has(label)) order.set(label, order.size);
  }
  let labels = [...order.keys()];
  const combined = labels.length < rows.length;
  if (isTime(columns[x]!)) labels.sort();
  const limit = MAX_LABELS[config.type];
  const dropped = Math.max(0, labels.length - limit);
  labels = labels.slice(0, limit);
  const position = new Map(labels.map((label, index) => [label, index]));

  const collect = (value: number, keep: (row: (string | null)[]) => boolean): (number | null)[] => {
    const groups: number[][] = labels.map(() => []);
    for (const row of rows) {
      const index = position.get(row[x] ?? 'NULL');
      const cell = row[value];
      if (index === undefined || cell === null || cell === undefined || !keep(row)) continue;
      const number = Number(cell);
      if (Number.isFinite(number)) groups[index]!.push(number);
    }
    return groups.map((values) => combine(values, aggregate));
  };

  if (split === null || y[0] === undefined) {
    const series = y.map((index) => ({ name: columns[index]!.name, values: collect(index, () => true) }));
    return { labels, series, combined, dropped };
  }

  // Series keep the order of their names, so a filter never gives one the colour of another.
  const names = [...new Set(rows.map((row) => row[split] ?? 'NULL'))].sort();
  const shown = names.length > MAX_SERIES ? names.slice(0, MAX_SERIES - 1) : names;
  const series = shown.map((name) => ({
    name,
    values: collect(y[0]!, (row) => (row[split] ?? 'NULL') === name),
  }));
  if (shown.length < names.length) {
    const rest = new Set(names.slice(shown.length));
    series.push({ name: OTHER, values: collect(y[0], (row) => rest.has(row[split] ?? 'NULL')) });
  }
  return { labels, series, combined, dropped };
}

function combine(values: number[], aggregate: Aggregate): number | null {
  if (aggregate === 'count') return values.length;
  if (values.length === 0) return null;
  if (aggregate === 'min') return values.reduce((a, b) => Math.min(a, b));
  if (aggregate === 'max') return values.reduce((a, b) => Math.max(a, b));
  // Cuts the noise of binary fractions, such as 0.1 + 0.2.
  const sum = Number(values.reduce((a, b) => a + b, 0).toPrecision(12));
  return aggregate === 'sum' ? sum : Number((sum / values.length).toPrecision(12));
}

export interface ColumnSummary {
  rows: number;
  nulls: number;
  distinct: number;
  /** For numbers; the sum of large values is rounded. */
  range?: { min: number; max: number; average: number; sum: number };
  /** Counts per interval for numbers, otherwise the most frequent values. */
  bins: { label: string; count: number }[];
}

/** Describes the loaded values of one column. */
export function summarizeColumn({ columns, rows }: Source, index: number): ColumnSummary {
  const values = rows.flatMap((row) => row[index] ?? []);
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const base = { rows: rows.length, nulls: rows.length - values.length, distinct: counts.size };
  const numeric = isNumericColumn(columns[index]!, rows, index);
  if (numeric && values.length > 0) {
    const numbers = values.map(Number).filter(Number.isFinite);
    const min = numbers.reduce((a, b) => Math.min(a, b), Infinity);
    const max = numbers.reduce((a, b) => Math.max(a, b), -Infinity);
    const sum = combine(numbers, 'sum') ?? 0;
    const range = { min, max, sum, average: combine(numbers, 'avg') ?? 0 };
    if (counts.size > 12) return { ...base, range, bins: histogram(numbers, min, max) };
    const sorted = [...counts].sort(([a], [b]) => Number(a) - Number(b));
    return { ...base, range, bins: sorted.map(([label, count]) => ({ label, count })) };
  }
  const top = [...counts].sort(([, a], [, b]) => b - a).slice(0, 10);
  return { ...base, bins: top.map(([label, count]) => ({ label, count })) };
}

const short = new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 3 });

function histogram(numbers: number[], min: number, max: number): ColumnSummary['bins'] {
  const size = 12;
  const width = (max - min) / size || 1;
  const counts = Array.from({ length: size }, () => 0);
  for (const value of numbers) counts[Math.min(size - 1, Math.floor((value - min) / width))]!++;
  return counts.map((count, index) => ({
    label: `${short.format(min + index * width)} – ${short.format(min + (index + 1) * width)}`,
    count,
  }));
}
