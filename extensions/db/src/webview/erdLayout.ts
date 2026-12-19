import type { DbSchema, DbTable } from '@lattice/protocol';

export const NODE_WIDTH = 232;
export const ROW_HEIGHT = 20;
export const HEADER_HEIGHT = 34;
const GAP_X = 110;
const GAP_Y = 30;
/** Wide tables show their keys and the first columns; the rest would hide the links. */
const MAX_COLUMNS = 14;

export interface ErdNode {
  table: DbTable;
  columns: DbTable['columns'];
  hidden: number;
  x: number;
  y: number;
  height: number;
  /** Colour of the group of tables that are linked with each other. */
  hue: number;
}

export interface ErdEdge {
  id: string;
  from: string;
  to: string;
  column: string;
  target: string;
}

export interface ErdGraph {
  nodes: Map<string, ErdNode>;
  edges: ErdEdge[];
}

/**
 * Places tables in columns so that links run from right to left: a table stands to the right of the
 * ones it refers to. Linked tables stay together, and tables without links go to the end.
 */
export function layoutSchema(schema: DbSchema): ErdGraph {
  const tables = new Map(schema.tables.map((table) => [table.name, table]));
  const edges = schema.tables.flatMap((table) =>
    table.columns.flatMap(({ name, references }) =>
      references && references.schema === schema.name && tables.has(references.table)
        ? {
            id: `${table.name}.${name}`,
            from: table.name,
            to: references.table,
            column: name,
            target: references.column,
          }
        : [],
    ),
  );

  const neighbours = new Map<string, Set<string>>([...tables.keys()].map((name) => [name, new Set()]));
  for (const { from, to } of edges) {
    neighbours.get(from)!.add(to);
    neighbours.get(to)!.add(from);
  }
  const groups: string[][] = [];
  const seen = new Set<string>();
  for (const name of tables.keys()) {
    if (seen.has(name)) continue;
    const group = [name];
    seen.add(name);
    for (const member of group) {
      for (const next of neighbours.get(member)!) {
        if (seen.has(next)) continue;
        seen.add(next);
        group.push(next);
      }
    }
    groups.push(group);
  }
  groups.sort((a, b) => b.length - a.length);

  const nodes = new Map<string, ErdNode>();
  let top = 0;
  let hue = 0;
  const single = groups.filter((group) => group.length === 1).flat();
  for (const group of groups.filter((item) => item.length > 1)) {
    const members = new Set(group);
    const level = levels(
      group,
      edges.filter((edge) => members.has(edge.from)),
    );
    const columns: string[][] = [];
    for (const name of group) (columns[level.get(name)!] ??= []).push(name);
    const heights = columns.map((names) => stackHeight(names, tables));
    const tallest = Math.max(...heights);
    columns.forEach((names, index) => {
      let y = top + (tallest - heights[index]!) / 2;
      for (const name of sortByNeighbours(names, edges, nodes)) {
        const node = createNode(tables.get(name)!, index * (NODE_WIDTH + GAP_X), y, hue);
        nodes.set(name, node);
        y += node.height + GAP_Y;
      }
    });
    top += tallest + GAP_Y * 2;
    hue++;
  }
  // The rest fills rows below.
  const perRow = Math.max(3, Math.ceil(Math.sqrt(single.length)));
  for (let start = 0; start < single.length; start += perRow) {
    const row = single.slice(start, start + perRow);
    const created = row.map((name, index) =>
      createNode(tables.get(name)!, index * (NODE_WIDTH + GAP_Y), top, -1),
    );
    created.forEach((node) => nodes.set(node.table.name, node));
    top += Math.max(...created.map((node) => node.height)) + GAP_Y;
  }
  return { nodes, edges };
}

/** The longest chain of references below each table; a cycle ends the chain. */
function levels(names: string[], edges: ErdEdge[]): Map<string, number> {
  const result = new Map<string, number>();
  const visit = (name: string, path: Set<string>): number => {
    const known = result.get(name);
    if (known !== undefined) return known;
    path.add(name);
    const targets = edges.filter((edge) => edge.from === name && !path.has(edge.to));
    const level = Math.max(-1, ...targets.map((edge) => visit(edge.to, path))) + 1;
    path.delete(name);
    result.set(name, level);
    return level;
  };
  for (const name of names) visit(name, new Set());
  return result;
}

/** Keeps tables near the ones they refer to, which have their place already. */
function sortByNeighbours(names: string[], edges: ErdEdge[], nodes: Map<string, ErdNode>): string[] {
  const weight = (name: string): number => {
    const places = edges.flatMap((edge) => (edge.from === name ? (nodes.get(edge.to)?.y ?? []) : []));
    return places.length > 0 ? places.reduce((a, b) => a + b, 0) / places.length : Infinity;
  };
  const weights = new Map(names.map((name) => [name, weight(name)]));
  return [...names].sort((a, b) => weights.get(a)! - weights.get(b)! || a.localeCompare(b));
}

function visibleColumns(table: DbTable): DbTable['columns'] {
  if (table.columns.length <= MAX_COLUMNS) return table.columns;
  const keys = table.columns.filter((column) => column.isPrimaryKey || column.references);
  const rest = table.columns.filter((column) => !keys.includes(column));
  return [...keys, ...rest.slice(0, Math.max(0, MAX_COLUMNS - keys.length))];
}

function nodeHeight(table: DbTable): number {
  const visible = visibleColumns(table).length;
  return HEADER_HEIGHT + (visible + (visible < table.columns.length ? 1 : 0)) * ROW_HEIGHT + 6;
}

function stackHeight(names: string[], tables: Map<string, DbTable>): number {
  return names.reduce((sum, name) => sum + nodeHeight(tables.get(name)!) + GAP_Y, -GAP_Y);
}

function createNode(table: DbTable, x: number, y: number, hue: number): ErdNode {
  const columns = visibleColumns(table);
  return {
    table,
    columns,
    hidden: table.columns.length - columns.length,
    x,
    y,
    height: nodeHeight(table),
    hue,
  };
}

/** Vertical middle of a column row, or of the header when the row is not shown. */
export function columnY(node: ErdNode, column: string): number {
  const index = node.columns.findIndex((item) => item.name === column);
  return index < 0 ? node.y + HEADER_HEIGHT / 2 : node.y + HEADER_HEIGHT + (index + 0.5) * ROW_HEIGHT;
}
