import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

export type ChartType = 'bar' | 'line' | 'area';

export interface ChartSeries {
  name: string;
  /** One value per label; null leaves a gap. */
  values: (number | null)[];
}

/** Series colours come in a fixed, colour-blind safe order; more series than this do not fit. */
export const MAX_SERIES = 8;

const HEIGHT = 260;
const TOP = 12;
const BOTTOM = 26;
const RIGHT = 14;
const MAX_BAR = 24;
const LABEL_WIDTH = 7;

/** Width of an element, kept up to date. */
export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => entry && setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

const exact = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

export function formatNumber(value: number): string {
  return exact.format(value);
}

/** Round steps from below the smallest to above the largest value, always with zero. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  const low = Math.min(0, min);
  const high = Math.max(0, max);
  const span = high - low || 1;
  const rough = span / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((value) => value >= rough)!;
  const ticks: number[] = [];
  for (let tick = Math.floor(low / step); tick * step < high + step * 0.999; tick++) ticks.push(tick * step);
  return ticks.length > 1 ? ticks : [0, step];
}

/**
 * Bars, lines or areas over one shared axis. The pointer and the arrow keys move a crosshair, whose
 * tooltip lists every series.
 */
export function Chart({
  type,
  labels,
  series,
  stacked = false,
  height = HEIGHT,
  label,
}: {
  type: ChartType;
  labels: string[];
  series: ChartSeries[];
  /** Adds the series up; for bars and areas only. */
  stacked?: boolean;
  height?: number;
  /** Describes the chart to a screen reader. */
  label: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hovered, setHovered] = useState<number | null>(null);
  const clip = useId();
  const pile = stacked && type !== 'line';

  const scale = useMemo(() => {
    let min = 0;
    let max = 0;
    labels.forEach((_, index) => {
      const values = series.map((item) => item.values[index] ?? 0);
      const positive = values.reduce(
        (sum, value) => (pile ? sum + Math.max(0, value) : Math.max(sum, value)),
        0,
      );
      const negative = values.reduce(
        (sum, value) => (pile ? sum + Math.min(0, value) : Math.min(sum, value)),
        0,
      );
      max = Math.max(max, positive);
      min = Math.min(min, negative);
    });
    const ticks = niceTicks(min, max);
    return { ticks, low: ticks[0]!, high: ticks.at(-1)! };
  }, [labels, series, pile]);

  const useCompact = scale.high >= 10_000 || scale.low <= -10_000;
  const tickText = scale.ticks.map((tick) => (useCompact ? compact : exact).format(tick));
  const left = Math.max(...tickText.map((text) => text.length)) * LABEL_WIDTH + 14;
  const plotWidth = Math.max(0, width - left - RIGHT);
  const plotHeight = height - TOP - BOTTOM;
  const band = plotWidth / Math.max(1, labels.length);
  const x = (index: number) =>
    type === 'bar' || labels.length < 2
      ? left + band * (index + 0.5)
      : left + (plotWidth * index) / (labels.length - 1);
  const y = (value: number) => TOP + plotHeight * (1 - (value - scale.low) / (scale.high - scale.low));

  const longest = Math.max(1, ...labels.slice(0, 200).map((text) => Math.min(text.length, 16)));
  const every = Math.max(
    1,
    Math.ceil((labels.length * (longest * LABEL_WIDTH + 18)) / Math.max(1, plotWidth)),
  );

  const point = (event: PointerEvent) => {
    const box = event.currentTarget.getBoundingClientRect();
    const position = event.clientX - box.left - left;
    const index =
      type === 'bar' ? Math.floor(position / band) : Math.round((position / plotWidth) * (labels.length - 1));
    setHovered(labels.length === 0 ? null : Math.max(0, Math.min(labels.length - 1, index)));
  };
  const step = (event: KeyboardEvent) => {
    const delta = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!delta) return;
    event.preventDefault();
    setHovered((index) =>
      index === null
        ? delta > 0
          ? 0
          : labels.length - 1
        : Math.max(0, Math.min(labels.length - 1, index + delta)),
    );
  };

  return (
    <div className="lat-chart" ref={ref}>
      {series.length > 1 && <ChartLegend names={series.map((item) => item.name)} shape={type} />}
      {width > 0 && (
        <div className="lat-chart-plot">
          <svg
            width={width}
            height={height}
            role="img"
            aria-label={label}
            tabIndex={0}
            onPointerMove={point}
            onPointerLeave={() => setHovered(null)}
            onKeyDown={step}
            onBlur={() => setHovered(null)}
          >
            {scale.ticks.map((tick, index) => (
              <g key={tick}>
                <line
                  className={tick === 0 ? 'axis' : 'grid'}
                  x1={left}
                  x2={width - RIGHT}
                  y1={Math.round(y(tick)) + 0.5}
                  y2={Math.round(y(tick)) + 0.5}
                />
                <text className="tick" x={left - 8} y={y(tick) + 3.5} textAnchor="end">
                  {tickText[index]}
                </text>
              </g>
            ))}
            {labels.map((text, index) =>
              index % every === 0 ? (
                <text
                  key={index}
                  className="tick"
                  x={x(index)}
                  y={height - 8}
                  textAnchor={type !== 'bar' && index === 0 && labels.length > 1 ? 'start' : 'middle'}
                >
                  {text.length > 16 ? `${text.slice(0, 15)}…` : text}
                </text>
              ) : null,
            )}
            {hovered !== null &&
              (type === 'bar' ? (
                <rect className="band" x={x(hovered) - band / 2} y={TOP} width={band} height={plotHeight} />
              ) : (
                <line className="crosshair" x1={x(hovered)} x2={x(hovered)} y1={TOP} y2={TOP + plotHeight} />
              ))}
            <clipPath id={clip}>
              <rect className="lat-chart-reveal" x={left - 6} y={0} width={plotWidth + 12} height={height} />
            </clipPath>
            <g clipPath={`url(#${clip})`}>
              {type === 'bar' ? (
                <Bars {...{ labels, series, pile, band, x, y }} />
              ) : (
                <Lines {...{ series, pile, x, y, filled: type === 'area', hovered }} />
              )}
            </g>
          </svg>
          {hovered !== null && (
            <ChartTooltip
              title={labels[hovered]!}
              rows={series.map((item, index) => ({
                name: item.name,
                value: item.values[hovered] ?? null,
                index,
              }))}
              total={pile && series.length > 1}
              left={x(hovered)}
              width={width}
            />
          )}
        </div>
      )}
    </div>
  );
}

type Scale = (value: number) => number;

function Bars({
  labels,
  series,
  pile,
  band,
  x,
  y,
}: {
  labels: string[];
  series: ChartSeries[];
  pile: boolean;
  band: number;
  x: Scale;
  y: Scale;
}) {
  const columns = pile ? 1 : series.length;
  const gap = band > 6 ? 2 : 0;
  const thickness = Math.max(1, Math.min(MAX_BAR, (band * 0.76) / columns - gap));
  const group = columns * (thickness + gap) - gap;
  return labels.map((_, index) => {
    let up = 0;
    let down = 0;
    return series.map((item, position) => {
      const value = item.values[index];
      if (!value) return null;
      const from = pile ? (value > 0 ? up : down) : 0;
      const to = from + value;
      if (value > 0) up = to;
      else down = to;
      const start = x(index) - group / 2 + (pile ? 0 : position * (thickness + gap));
      const last = !pile || !series.slice(position + 1).some((next) => (next.values[index] ?? 0) * value > 0);
      return (
        <path
          key={`${index}:${position}`}
          className={`bar s${position + 1}`}
          d={barPath(start, thickness, y(from), y(to), last, pile && from !== 0 ? gap : 0)}
        />
      );
    });
  });
}

/** A bar with a rounded data end and a square foot; `gap` keeps it off the segment below. */
function barPath(left: number, width: number, from: number, to: number, round: boolean, gap: number): string {
  const direction = to < from ? -1 : 1;
  const foot = from + direction * gap;
  const size = Math.max(0.5, Math.abs(to - foot));
  const radius = round ? Math.min(4, width / 2, size) : 0;
  const tip = foot + direction * size;
  return [
    `M${left} ${foot}`,
    `V${tip - direction * radius}`,
    `Q${left} ${tip} ${left + radius} ${tip}`,
    `H${left + width - radius}`,
    `Q${left + width} ${tip} ${left + width} ${tip - direction * radius}`,
    `V${foot}Z`,
  ].join(' ');
}

function Lines({
  series,
  pile,
  x,
  y,
  filled,
  hovered,
}: {
  series: ChartSeries[];
  pile: boolean;
  x: Scale;
  y: Scale;
  filled: boolean;
  hovered: number | null;
}) {
  const floor: number[] = [];
  const layers = series.map((item) =>
    item.values.map((value, index) => {
      const base = pile ? (floor[index] ?? 0) : 0;
      if (value === null) return null;
      if (pile) floor[index] = base + value;
      return { x: x(index), y: y(base + value), base: y(base) };
    }),
  );
  return layers.map((points, position) => (
    <g key={position} className={`s${position + 1}`}>
      {runs(points).map((run, index) => (
        <g key={index}>
          {filled && (
            <path
              className={pile ? 'area piled' : 'area'}
              d={`M${run.map((point) => `${point.x} ${point.y}`).join('L')}L${[...run]
                .reverse()
                .map((point) => `${point.x} ${point.base}`)
                .join('L')}Z`}
            />
          )}
          {run.length === 1 ? (
            <circle className="dot" cx={run[0]!.x} cy={run[0]!.y} r={3} />
          ) : (
            <path className="line" d={`M${run.map((point) => `${point.x} ${point.y}`).join('L')}`} />
          )}
        </g>
      ))}
      {hovered !== null && points[hovered] && (
        <circle className="dot" cx={points[hovered].x} cy={points[hovered].y} r={4.5} />
      )}
    </g>
  ));
}

interface Point {
  x: number;
  y: number;
  base: number;
}

/** Unbroken stretches of a line; a missing value is a gap, not a zero. */
function runs(points: (Point | null)[]): Point[][] {
  const result: Point[][] = [];
  let open = false;
  for (const point of points) {
    if (point && open) result.at(-1)!.push(point);
    else if (point) result.push([point]);
    open = point !== null;
  }
  return result;
}

function ChartTooltip({
  title,
  rows,
  total,
  left,
  width,
}: {
  title: string;
  rows: { name: string; value: number | null; index: number }[];
  total: boolean;
  left: number;
  width: number;
}) {
  const known = rows.filter((row) => row.value !== null);
  return (
    <div className={`lat-chart-tip ${left > width * 0.6 ? 'before' : ''}`} style={{ left }} role="status">
      <div className="title">{title || '(empty)'}</div>
      {known.map((row) => (
        <div className="row" key={row.index}>
          <span className={`key s${row.index + 1}`} />
          <strong>{formatNumber(row.value!)}</strong>
          <span className="name">{row.name}</span>
        </div>
      ))}
      {total && (
        <div className="row total">
          <span className="key" />
          <strong>{formatNumber(known.reduce((sum, row) => sum + row.value!, 0))}</strong>
          <span className="name">Total</span>
        </div>
      )}
      {known.length === 0 && <div className="name">No value</div>}
    </div>
  );
}

export function ChartLegend({ names, shape }: { names: string[]; shape: ChartType }) {
  return (
    <div className="lat-chart-legend">
      {names.map((name, index) => (
        <span key={index}>
          <span className={`key s${index + 1} ${shape === 'line' ? 'line' : ''}`} />
          {name || '(empty)'}
        </span>
      ))}
    </div>
  );
}

/** The shape of a short history, without axes. */
export function Sparkline({
  values,
  label,
  height = 32,
}: {
  values: number[];
  label: string;
  height?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const max = Math.max(1, ...values);
  const points = values.map(
    (value, index) =>
      `${values.length > 1 ? (index / (values.length - 1)) * width : width} ${height - 2 - (value / max) * (height - 6)}`,
  );
  return (
    <div className="lat-spark" ref={ref} style={{ height }}>
      {width > 0 && values.length > 1 && (
        <svg width={width} height={height} role="img" aria-label={label}>
          <path className="area" d={`M${points.join('L')}L${width} ${height}L0 ${height}Z`} />
          <path className="line" d={`M${points.join('L')}`} />
        </svg>
      )}
    </div>
  );
}

export interface Segment {
  name: string;
  value: number;
  /** CSS colour; falls back to the series order. */
  color?: string;
}

/** One whole split into parts, as a thin bar with its legend. */
export function SegmentBar({
  segments,
  onSelect,
  selected,
}: {
  segments: Segment[];
  /** Makes the legend entries buttons, for example to filter by a part. */
  onSelect?: (name: string) => void;
  selected?: string;
}) {
  const total = segments.reduce((sum, item) => sum + item.value, 0);
  const visible = segments.filter((item) => item.value > 0);
  if (total === 0) return null;
  const style = (item: Segment) => (item.color ? { background: item.color } : undefined);
  const describe = (item: Segment) =>
    `${item.name}: ${formatNumber(item.value)} (${Math.round((item.value / total) * 100)}%)`;
  return (
    <div className="lat-segments">
      <div className="bar" role="img" aria-label={visible.map(describe).join(', ')}>
        {visible.map((item, index) => (
          <span
            key={item.name}
            className={item.color ? '' : `s${index + 1}`}
            title={describe(item)}
            style={{ ...style(item), flexGrow: item.value }}
          />
        ))}
      </div>
      <div className="legend">
        {visible.map((item, index) => (
          <button
            type="button"
            key={item.name}
            className={selected === item.name ? 'on' : ''}
            disabled={!onSelect}
            aria-pressed={onSelect ? selected === item.name : undefined}
            onClick={() => onSelect?.(item.name)}
          >
            <span className={`key ${item.color ? '' : `s${index + 1}`}`} style={style(item)} />
            {item.name}
            <span className="count">{formatNumber(item.value)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** One figure with its name; the optional history shows where it comes from. */
export function StatTile({
  label,
  value,
  hint,
  tone,
  history,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: 'warning' | 'critical';
  history?: number[];
}) {
  return (
    <div className={`lat-stat ${tone ?? ''}`}>
      <span className="label">{label}</span>
      <span className="value">{value}</span>
      {hint && <span className="hint">{hint}</span>}
      {history && history.length > 1 && (
        <Sparkline values={history} label={`${label} over time`} height={26} />
      )}
    </div>
  );
}

const DAY_NAMES = ['Mon', '', 'Wed', '', 'Fri', '', ''];

/** One cell per day, one column per week, darker for more. `counts` starts on a Monday. */
export function Heatmap({
  start,
  counts,
  unit,
  label,
}: {
  start: Date;
  counts: number[];
  /** Names what is counted: one, and several. */
  unit: [one: string, many: string];
  label: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const left = 30;
  const top = 16;
  const weeks = Math.ceil(counts.length / 7);
  const step = Math.max(8, Math.min(17, (width - left) / weeks));
  const shown = Math.min(weeks, Math.floor((width - left) / step));
  const first = weeks - shown;
  // Four steps by rank, so one extreme day does not turn all others pale.
  const sorted = counts.filter(Boolean).sort((a, b) => a - b);
  const limits = [0.25, 0.5, 0.75].map((share) => sorted[Math.floor(sorted.length * share)] ?? 0);
  const level = (count: number) => (count === 0 ? 0 : 1 + limits.filter((limit) => count > limit).length);
  const dateOf = (index: number) => {
    const date = new Date(start);
    date.setDate(date.getDate() + index);
    return date;
  };

  return (
    <div className="lat-heatmap" ref={ref}>
      {width > 0 && (
        <svg width={width} height={top + step * 7} role="img" aria-label={label}>
          {DAY_NAMES.map((name, day) => (
            <text key={day} x={0} y={top + step * (day + 0.5) + 3.5}>
              {name}
            </text>
          ))}
          {Array.from({ length: shown }, (_, column) => {
            const week = first + column;
            const monday = dateOf(week * 7);
            const isNewMonth = monday.getDate() <= 7;
            return (
              <g key={week} transform={`translate(${left + column * step} ${top})`}>
                {isNewMonth && column < shown - 1 && (
                  <text x={0} y={-6}>
                    {monday.toLocaleDateString(undefined, { month: 'short' })}
                  </text>
                )}
                {counts.slice(week * 7, week * 7 + 7).map((count, day) => (
                  <rect
                    key={day}
                    className={`l${level(count)}`}
                    y={day * step}
                    width={step - 2.5}
                    height={step - 2.5}
                    rx={2.5}
                  >
                    <title>
                      {`${count} ${count === 1 ? unit[0] : unit[1]}, ${dateOf(week * 7 + day).toLocaleDateString(undefined, { dateStyle: 'medium' })}`}
                    </title>
                  </rect>
                ))}
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}

/** A ranking: names with bars that share one scale. */
export function Ranking({
  items,
  onSelect,
}: {
  items: { name: string; title?: string; value: number }[];
  onSelect?: (index: number) => void;
}) {
  const largest = Math.max(1, ...items.map((item) => item.value));
  return (
    <div className="lat-ranking">
      {items.map((item, index) => (
        <button
          type="button"
          key={index}
          disabled={!onSelect}
          title={item.title ?? item.name}
          onClick={() => onSelect?.(index)}
        >
          <span className="name">{item.name}</span>
          <span className="count">{formatNumber(item.value)}</span>
          <span className="track">
            <span style={{ width: `${(item.value / largest) * 100}%` }} />
          </span>
        </button>
      ))}
    </div>
  );
}
