import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { EmptyState, Icon, IconButton, Loading, SearchInput } from '@lattice/ui/core';
import {
  columnY,
  HEADER_HEIGHT,
  layoutSchema,
  NODE_WIDTH,
  ROW_HEIGHT,
  type ErdEdge,
  type ErdNode,
} from './erdLayout';
import { useCatalog, useDb, type ErdTab } from './store';

const MIN_ZOOM = 0.15;
const MAX_ZOOM = 2;
const MARGIN = 32;

interface View {
  x: number;
  y: number;
  zoom: number;
}

type Drag = { x: number; y: number; moved: boolean } & (
  { kind: 'canvas'; from: View } | { kind: 'table'; name: string; from: { x: number; y: number } }
);

/** Tables of a schema with their foreign keys. Pointing at a table brings out what it is linked to. */
export function ErdView({ tab }: { tab: ErdTab }) {
  const catalog = useCatalog(tab.connectionId);
  const schema = catalog?.schemas.find((item) => item.name === tab.schema);
  const graph = useMemo(() => (schema ? layoutSchema(schema) : null), [schema]);
  const canvas = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [view, setView] = useState<View>({ x: MARGIN, y: MARGIN, zoom: 1 });
  const [moved, setMoved] = useState<Record<string, { x: number; y: number }>>({});
  const [focus, setFocus] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const nodes = useMemo(() => {
    const placed = new Map<string, ErdNode>();
    for (const [name, node] of graph?.nodes ?? []) placed.set(name, { ...node, ...moved[name] });
    return placed;
  }, [graph, moved]);

  const fit = () => {
    const box = canvas.current?.getBoundingClientRect();
    if (!box?.width || nodes.size === 0) return;
    const all = [...nodes.values()];
    const left = Math.min(...all.map((node) => node.x));
    const top = Math.min(...all.map((node) => node.y));
    const width = Math.max(...all.map((node) => node.x + NODE_WIDTH)) - left;
    const height = Math.max(...all.map((node) => node.y + node.height)) - top;
    const zoom = Math.max(
      MIN_ZOOM,
      Math.min(1, (box.width - MARGIN * 2) / width, (box.height - MARGIN * 2) / height),
    );
    setView({
      zoom,
      x: (box.width - width * zoom) / 2 - left * zoom,
      y: Math.max(MARGIN, (box.height - height * zoom) / 2) - top * zoom,
    });
  };
  const latestFit = useRef(fit);
  latestFit.current = fit;
  useLayoutEffect(() => latestFit.current(), [graph]);

  /** Zooms around a point, which stays where it is on screen. */
  const zoomAt = (x: number, y: number, factor: number) =>
    setView((current) => {
      const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, current.zoom * factor));
      const ratio = zoom / current.zoom;
      return { zoom, x: x - (x - current.x) * ratio, y: y - (y - current.y) * ratio };
    });
  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    // React listens passively, so the page would scroll along.
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = node.getBoundingClientRect();
      zoomAt(event.clientX - box.left, event.clientY - box.top, Math.exp(-event.deltaY * 0.0015));
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [graph]);

  const zoomCentre = (factor: number) => {
    const box = canvas.current?.getBoundingClientRect();
    if (box) zoomAt(box.width / 2, box.height / 2, factor);
  };

  if (!catalog) return <Loading label="Loading the catalog…" />;
  if (!graph || graph.nodes.size === 0) {
    return <EmptyState icon="schema" title="No tables" hint={`The schema ${tab.schema} is empty.`} />;
  }

  const needle = search.trim().toLowerCase();
  const related = new Set<string>();
  if (focus) {
    related.add(focus);
    for (const { from, to } of graph.edges) {
      if (from === focus) related.add(to);
      if (to === focus) related.add(from);
    }
  }
  const isDim = (name: string) =>
    needle ? !name.toLowerCase().includes(needle) : focus !== null && !related.has(name);

  const onPointerDown = (event: PointerEvent, name?: string) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const start = { x: event.clientX, y: event.clientY, moved: false };
    const node = name === undefined ? undefined : nodes.get(name);
    drag.current = node
      ? { ...start, kind: 'table', name: name!, from: { x: node.x, y: node.y } }
      : { ...start, kind: 'canvas', from: view };
    canvas.current?.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent) => {
    const current = drag.current;
    if (!current) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.moved && Math.hypot(dx, dy) < 4) return;
    current.moved = true;
    if (current.kind === 'canvas') setView({ ...view, x: current.from.x + dx, y: current.from.y + dy });
    else {
      const place = { x: current.from.x + dx / view.zoom, y: current.from.y + dy / view.zoom };
      setMoved((all) => ({ ...all, [current.name]: place }));
    }
  };
  const onPointerUp = () => {
    const current = drag.current;
    drag.current = null;
    if (current?.kind === 'table' && !current.moved) {
      useDb.getState().openTable(tab.connectionId, tab.schema, current.name);
    }
  };

  return (
    <div
      className="db-erd"
      ref={canvas}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => (drag.current = null)}
    >
      <svg width="100%" height="100%" role="img" aria-label={`Diagram of the schema ${tab.schema}`}>
        <g transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}>
          {graph.edges.map((edge) => {
            const on = focus !== null && (edge.from === focus || edge.to === focus);
            const dim = focus ? !on : needle !== '';
            return <Edge key={edge.id} edge={edge} nodes={nodes} className={on ? 'on' : dim ? 'dim' : ''} />;
          })}
          {[...nodes.entries()].map(([name, node]) => (
            <Table
              key={name}
              node={node}
              dim={isDim(name)}
              onPointerDown={(event) => onPointerDown(event, name)}
              onFocus={(on) => {
                if (!drag.current) setFocus(on ? name : null);
              }}
              onOpen={() => useDb.getState().openTable(tab.connectionId, tab.schema, name)}
            />
          ))}
        </g>
      </svg>
      <div className="db-erd-tools" onPointerDown={(event) => event.stopPropagation()}>
        <SearchInput value={search} onChange={setSearch} placeholder="Find a table" />
        <IconButton icon="minus" label="Zoom out" onClick={() => zoomCentre(1 / 1.25)} />
        <span className="zoom">{Math.round(view.zoom * 100)}%</span>
        <IconButton icon="plus" label="Zoom in" onClick={() => zoomCentre(1.25)} />
        <button
          type="button"
          className="lat-btn"
          onClick={() => {
            setMoved({});
            // The tables move back first.
            requestAnimationFrame(() => latestFit.current());
          }}
        >
          <Icon name="external" size={12} /> Fit
        </button>
      </div>
    </div>
  );
}

function Edge({ edge, nodes, className }: { edge: ErdEdge; nodes: Map<string, ErdNode>; className: string }) {
  const from = nodes.get(edge.from);
  const to = nodes.get(edge.to);
  if (!from || !to) return null;
  const y1 = columnY(from, edge.column);
  const y2 = columnY(to, edge.target);
  // Leaves on the side that faces the other table.
  const leftwards = from.x > to.x;
  const x1 = leftwards ? from.x : from.x + NODE_WIDTH;
  const x2 = leftwards || from === to ? to.x + NODE_WIDTH : to.x;
  const bend = Math.max(36, Math.abs(x1 - x2) / 2);
  const c1 = leftwards ? x1 - bend : x1 + bend;
  const c2 = leftwards || from === to ? x2 + bend : x2 - bend;
  const foot = leftwards ? -9 : 9;
  return (
    <g className={`erd-edge ${className}`} data-hue={from.hue % 8}>
      <title>{`${edge.from}.${edge.column} → ${edge.to}.${edge.target}`}</title>
      <path className="hit" d={`M${x1} ${y1}C${c1} ${y1} ${c2} ${y2} ${x2} ${y2}`} />
      <path d={`M${x1} ${y1}C${c1} ${y1} ${c2} ${y2} ${x2} ${y2}`} />
      {/* Many rows on this side: the crow's foot. */}
      <path d={`M${x1} ${y1 - 5}L${x1 + foot} ${y1}L${x1} ${y1 + 5}`} />
      <circle cx={x2} cy={y2} r={3} />
    </g>
  );
}

function Table({
  node,
  dim,
  onPointerDown,
  onFocus,
  onOpen,
}: {
  node: ErdNode;
  dim: boolean;
  onPointerDown: (event: PointerEvent) => void;
  onFocus: (on: boolean) => void;
  onOpen: () => void;
}) {
  const { table, columns, hidden, height } = node;
  const isView = table.kind === 'view' || table.kind === 'materialized-view';
  return (
    <g
      className={`erd-node ${dim ? 'dim' : ''} ${isView ? 'view' : ''}`}
      data-hue={node.hue < 0 ? undefined : node.hue % 8}
      transform={`translate(${node.x} ${node.y})`}
      role="button"
      tabIndex={0}
      aria-label={`Open ${table.name}`}
      onPointerDown={onPointerDown}
      onPointerEnter={() => onFocus(true)}
      onPointerLeave={() => onFocus(false)}
      onFocus={() => onFocus(true)}
      onBlur={() => onFocus(false)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onOpen();
      }}
    >
      <rect className="box" width={NODE_WIDTH} height={height} rx={8} />
      <path
        className="head"
        d={`M0 8a8 8 0 0 1 8-8h${NODE_WIDTH - 16}a8 8 0 0 1 8 8v${HEADER_HEIGHT - 8}h-${NODE_WIDTH}z`}
      />
      <text className="title" x={12} y={22}>
        {clip(table.name, 24)}
      </text>
      <text className="count" x={NODE_WIDTH - 12} y={21.5} textAnchor="end">
        {isView ? 'view' : table.rowEstimate ? compact.format(table.rowEstimate) : ''}
      </text>
      {columns.map((column, index) => (
        <g key={column.name} transform={`translate(0 ${HEADER_HEIGHT + index * ROW_HEIGHT})`}>
          <circle
            className={column.isPrimaryKey ? 'key' : column.references ? 'link' : 'plain'}
            cx={14}
            cy={ROW_HEIGHT / 2}
            r={3}
          />
          <text className={`column ${column.isPrimaryKey ? 'key' : ''}`} x={26} y={14}>
            {clip(column.name, 20)}
          </text>
          <text className="type" x={NODE_WIDTH - 12} y={14} textAnchor="end">
            {clip(shortType(column.dataType), 12)}
          </text>
        </g>
      ))}
      {hidden > 0 && (
        <text className="type" x={26} y={HEADER_HEIGHT + columns.length * ROW_HEIGHT + 14}>
          {hidden} more columns
        </text>
      )}
    </g>
  );
}

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

function clip(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

function shortType(type: string): string {
  return type
    .replace('timestamp with time zone', 'timestamptz')
    .replace('timestamp without time zone', 'timestamp')
    .replace('time without time zone', 'time')
    .replace('character varying', 'varchar')
    .replace('double precision', 'float8');
}
