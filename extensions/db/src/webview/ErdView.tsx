import { useMemo, useRef, useState, type WheelEvent } from 'react';
import type { DbTable } from '@lattice/protocol';
import { EmptyState } from '@lattice/ui/core';
import { useCatalog, useDb, type ErdTab } from './store';

interface ErdNode {
  table: DbTable;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ErdEdge {
  from: ErdNode;
  to: ErdNode;
  label: string;
}

const NODE_WIDTH = 236;
const ROW_HEIGHT = 16;
const HEADER_HEIGHT = 30;
const GAP_X = 96;
const GAP_Y = 28;
const MAX_VISIBLE_COLUMNS = 14;

/** Stable map key for a table across the catalog. */
function tableKey(schema: string, name: string): string {
  return `${schema}.${name}`;
}

export function ErdView({ tab }: { tab: ErdTab }) {
  const catalog = useCatalog(tab.connectionId);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 24, y: 24 });
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  const graph = useMemo(() => {
    const schema = catalog?.schemas.find((item) => item.name === tab.schema);
    if (!schema) return null;
    const tables = schema.tables;
    const byName = new Map(tables.map((table) => [tableKey(table.schema, table.name), table]));

    const levelOf = (table: DbTable, seen = new Set<string>()): number => {
      const key = tableKey(table.schema, table.name);
      if (seen.has(key)) return 0;
      seen.add(key);
      const parents = table.columns
        .map((column) => column.references)
        .filter((reference) => reference !== undefined)
        .map((reference) => byName.get(tableKey(reference.schema, reference.table)))
        .filter((parent): parent is DbTable => parent !== undefined && parent.name !== table.name);
      if (parents.length === 0) return 0;
      return 1 + Math.max(...parents.map((parent) => levelOf(parent, seen)));
    };

    const columns = new Map<number, ErdNode[]>();
    for (const table of tables) {
      const level = levelOf(table);
      const node: ErdNode = {
        table,
        x: 0,
        y: 0,
        width: NODE_WIDTH,
        height: HEADER_HEIGHT + table.columns.length * ROW_HEIGHT + 12,
      };
      const bucket = columns.get(level) ?? [];
      bucket.push(node);
      columns.set(level, bucket);
    }

    const levels = [...columns.keys()].sort((a, b) => a - b);
    let maxBottom = 0;
    for (const level of levels) {
      let y = 0;
      for (const node of columns.get(level)!) {
        node.x = level * (NODE_WIDTH + GAP_X);
        node.y = y;
        y += node.height + GAP_Y;
      }
      maxBottom = Math.max(maxBottom, y);
    }

    const nodes = [...columns.values()].flat();
    const nodeByName = new Map(nodes.map((node) => [tableKey(node.table.schema, node.table.name), node]));
    const edges: ErdEdge[] = [];
    for (const node of nodes) {
      for (const column of node.table.columns) {
        const reference = column.references;
        if (!reference) continue;
        const parent = nodeByName.get(tableKey(reference.schema, reference.table));
        if (!parent) continue;
        edges.push({ from: node, to: parent, label: `${column.name} → ${reference.column}` });
      }
    }

    return {
      nodes,
      edges,
      width: Math.max(320, ...nodes.map((node) => node.x + node.width)) + 48,
      height: Math.max(240, maxBottom) + 24,
    };
  }, [catalog, tab.schema]);

  if (!graph) {
    return (
      <EmptyState
        icon="layers"
        title="No catalog"
        hint="Connect to a PostgreSQL database to draw its tables."
      />
    );
  }
  if (graph.nodes.length === 0) {
    return (
      <EmptyState icon="layers" title="No tables" hint={`The ${tab.schema} schema has no tables to draw.`} />
    );
  }

  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    setZoom((value) => Math.min(1.8, Math.max(0.4, value - event.deltaY * 0.0015)));
  };

  return (
    <div
      className="db-erd"
      onWheel={onWheel}
      onPointerDown={(event) => {
        if ((event.target as Element).closest('.erd-node')) return;
        drag.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y };
        (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        setOffset({
          x: drag.current.ox + event.clientX - drag.current.x,
          y: drag.current.oy + event.clientY - drag.current.y,
        });
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
    >
      <svg width="100%" height="100%">
        <g transform={`translate(${offset.x} ${offset.y}) scale(${zoom})`}>
          {graph.edges.map((edge, index) => {
            const x1 = edge.from.x + edge.from.width;
            const y1 = edge.from.y + HEADER_HEIGHT / 2;
            const x2 = edge.to.x;
            const y2 = edge.to.y + HEADER_HEIGHT / 2;
            const mid = (x1 + x2) / 2;
            return (
              <g key={index} className="erd-edge">
                <path d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`} />
                <title>{edge.label}</title>
              </g>
            );
          })}
          {graph.nodes.map((node) => (
            <g
              key={tableKey(node.table.schema, node.table.name)}
              className="erd-node"
              transform={`translate(${node.x} ${node.y})`}
              onClick={() => useDb.getState().openTable(tab.connectionId, node.table.schema, node.table.name)}
            >
              <rect className="erd-node-box" width={node.width} height={node.height} rx={8} />
              <text className="erd-node-title" x={12} y={20}>
                {node.table.name}
              </text>
              {node.table.columns.slice(0, MAX_VISIBLE_COLUMNS).map((column, index) => (
                <g key={column.name} transform={`translate(0 ${HEADER_HEIGHT + index * ROW_HEIGHT})`}>
                  <text
                    className={`erd-column ${column.isPrimaryKey ? 'pk' : column.references ? 'fk' : ''}`}
                    x={12}
                    y={11}
                  >
                    {column.isPrimaryKey ? '◈ ' : column.references ? '↗ ' : ''}
                    {column.name}
                  </text>
                  <text className="erd-column-type" x={node.width - 12} y={11} textAnchor="end">
                    {column.dataType}
                  </text>
                </g>
              ))}
              {node.table.columns.length > MAX_VISIBLE_COLUMNS && (
                <text
                  className="erd-column-more"
                  x={12}
                  y={HEADER_HEIGHT + MAX_VISIBLE_COLUMNS * ROW_HEIGHT + 10}
                >
                  +{node.table.columns.length - MAX_VISIBLE_COLUMNS} more
                </text>
              )}
            </g>
          ))}
        </g>
      </svg>
      <div className="erd-hint">Wheel to zoom · drag to pan · {Math.round(zoom * 100)}%</div>
    </div>
  );
}
