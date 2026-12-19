import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import type {
  DbCatalog,
  DbColumn,
  DbSchema,
  DbSearchHit,
  DdlResult,
  EditPreview,
  EditRequest,
  EditResult,
  PendingEdit,
  TableDataParams,
  TableDataResult,
  ValueLookupParams,
} from '@lattice/protocol';
import { qualifiedName, quoteIdent } from '@lattice/protocol';
import { MESSAGES } from './services';
import type { Database } from './sqliteDatabase';
import {
  convertsValues,
  exactColumns,
  isSameValue,
  parseBlob,
  parseNumber,
  RawText,
  showCell,
  toCell,
  typeName,
  type Cell,
  type ColumnType,
} from './sqliteValues';

interface Column extends ColumnType {
  name: string;
  nullable: boolean;
  defaultValue?: string;
  /** Position in the primary key, from 1; 0 outside of it. */
  key: number;
}

interface Table {
  name: string;
  /** Quoted name with its schema. */
  source: string;
  kind: 'table' | 'view' | 'virtual' | 'shadow';
  columns: Column[];
  /** Columns of the primary key in its order. */
  key: string[];
  /** A name for the rowid that no column hides; unset in a table without one. */
  rowid?: string;
  editable: boolean;
}

interface Row {
  cells: Cell[];
  rowId: string | null;
}

export interface SearchTable {
  schema: string;
  table: string;
  columns: string[];
}

const OPERATORS: Record<string, string> = { lt: '<', lte: '<=', gt: '>', gte: '>=' };
const NO_IDENTITY = 'The row identity is missing or damaged. Reload the table and try again.';
/** Longest matched value a search sends to the window. */
const MAX_MATCH = 10_000;

const ident = (name: string) => quoteIdent(name, 'sqlite');

export function readCatalog(db: Database, file: string): DbCatalog {
  const schemas = new Map<string, DbSchema>();
  for (const { name } of db.all(
    "select name from pragma_database_list where name <> 'temp' order by seq",
  ) as {
    name: string;
  }[]) {
    schemas.set(name, { name, tables: [], functions: [] });
  }
  const estimates = new Map([...schemas.keys()].map((schema) => [schema, rowEstimates(db, schema)]));
  const tables = db.all(`select schema, name, type from pragma_table_list
    where name not like 'sqlite\\_%' escape '\\' order by name collate nocase`) as {
    schema: string;
    name: string;
    type: Table['kind'];
  }[];
  for (const { schema, name, type } of tables) {
    schemas.get(schema)?.tables.push({
      schema,
      name,
      kind: type === 'view' ? 'view' : 'table',
      columns: catalogColumns(db, schema, name),
      rowEstimate: estimates.get(schema)?.get(name),
      comment: { virtual: 'Virtual table', shadow: 'Internal data of a virtual table' }[type as string],
    });
  }
  return {
    database: basename(file),
    serverVersion: version(db),
    currentUser: '',
    databases: [],
    schemas: [...schemas.values()],
  };
}

export function version(db: Database): string {
  const [row] = db.all('select sqlite_version() as version') as { version: string }[];
  return `SQLite ${row!.version}`;
}

/** Row counts of the last `analyze`; counting would read every table. */
function rowEstimates(db: Database, schema: string): Map<string, number> {
  try {
    const rows = db.all(
      `select tbl, max(cast(stat as integer)) as count from ${ident(schema)}.sqlite_stat1 group by tbl`,
    ) as { tbl: string; count: bigint }[];
    return new Map(rows.map((row) => [row.tbl, Number(row.count)]));
  } catch {
    return new Map();
  }
}

function catalogColumns(db: Database, schema: string, table: string): DbColumn[] {
  let columns: Column[];
  try {
    columns = readColumns(db, schema, table, false).filter((column) => !column.hidden);
  } catch {
    // A view of a dropped table, or a virtual table whose module this editor does not have.
    return [];
  }
  const keys = db.all(
    `select id, "from" as name, "table" as target, "to" as reference, count(*) over (partition by id) as size
       from pragma_foreign_key_list(?, ?)`,
    table,
    schema,
  ) as { name: string; target: string; reference: string | null; size: bigint }[];
  return columns.map((column, index) => {
    const key = keys.find((item) => item.name === column.name);
    const single = key && keys.find((item) => item.name === column.name && item.size === 1n);
    return {
      name: column.name,
      dataType: column.dataType,
      nullable: column.nullable,
      defaultValue: column.defaultValue,
      isPrimaryKey: column.key > 0,
      isForeignKey: !!key,
      references: single && reference(db, schema, single.target, single.reference),
      ordinal: index + 1,
    };
  });
}

/** A foreign key without a column refers to the primary key of its table. */
function reference(db: Database, schema: string, table: string, column: string | null) {
  const [row] = column
    ? [{ name: column }]
    : (db.all('select name from pragma_table_info(?, ?) where pk = 1', table, schema) as { name: string }[]);
  return row && { schema, table, column: row.name };
}

function readColumns(db: Database, schema: string, table: string, strict: boolean) {
  const rows = db.all(
    'select name, type, "notnull" as required, dflt_value, pk, hidden from pragma_table_xinfo(?, ?) order by cid',
    table,
    schema,
  ) as {
    name: string;
    type: string;
    required: bigint;
    dflt_value: string | null;
    pk: bigint;
    hidden: bigint;
  }[];
  return rows.map((row) => ({
    name: row.name,
    dataType: row.type,
    converts: convertsValues(row.type, strict),
    nullable: row.required === 0n,
    defaultValue: row.dflt_value ?? undefined,
    key: Number(row.pk),
    // Generated columns have 2 and 3 here, and are shown.
    hidden: row.hidden === 1n,
  }));
}

function readTable(db: Database, schema: string, name: string): Table {
  const [info] = db.all(
    'select type, wr as keyed, strict from pragma_table_list(?) where schema = ?',
    name,
    schema,
  ) as { type: Table['kind']; keyed: bigint; strict: bigint }[];
  if (!info) throw new Error(`Table ${schema}.${name} was not found.`);
  const all = readColumns(db, schema, name, info.strict === 1n);
  const key = all
    .filter((column) => column.key > 0)
    .sort((a, b) => a.key - b.key)
    .map((column) => column.name);
  const rowid =
    info.type === 'table' && info.keyed === 0n
      ? ['rowid', '_rowid_', 'oid'].find((alias) => !all.some((item) => item.name.toLowerCase() === alias))
      : undefined;
  return {
    name,
    source: qualifiedName(schema, name, 'sqlite'),
    kind: info.type,
    columns: all.filter((column) => !column.hidden),
    key,
    rowid,
    editable: info.type === 'table' && (info.keyed === 1n || rowid !== undefined) && !/^sqlite_/i.test(name),
  };
}

/** Reads whole rows with their identity; `rest` starts at `where`, `order by` or `limit`. */
function readRows(db: Database, table: Table, rest: string, params: Cell[]): Row[] {
  const names = table.columns.map((column) => column.name);
  const id = table.rowid ? `${table.rowid} as lattice_id, ` : '';
  return db.all(`select ${id}${exactColumns(names)} from ${table.source} ${rest}`, ...params).map((row) => {
    const { lattice_id: rowid, ...values } = row as { lattice_id?: bigint };
    const cells = db.decode(values);
    return { cells, rowId: table.editable ? identify(table, cells, rowid) : null };
  });
}

/**
 * Names one row by its rowid and its primary key, with their types: `1` and `'1'` are two keys.
 * Without a key only the rowid is left, which `vacuum` and a later row may change or reuse, so a digest
 * of the whole row has to match too.
 */
function identify(table: Table, cells: Cell[], rowid?: bigint): string {
  const key = table.key.map((name) => cells[table.columns.findIndex((column) => column.name === name)]!);
  const parts = (rowid === undefined ? key : [rowid, ...key]).map(tagged);
  if (table.key.length === 0) {
    parts.push(
      createHash('sha256')
        .update(JSON.stringify(cells.map(tagged)))
        .digest('base64'),
    );
  }
  return JSON.stringify(parts);
}

function tagged(cell: Cell): string {
  return `${cell instanceof RawText ? 'raw' : typeName(cell)}:${showCell(cell) ?? ''}`;
}

/** Finds a row for an edit, unless it is gone or another one by now. */
function findRow(db: Database, table: Table, rowId: string | undefined): Row & Locator {
  const locator = locate(table, rowId);
  const rows = readRows(db, table, `where ${locator.where}`, locator.params);
  if (rows.length > 1) throw new Error(MESSAGES.severalRows);
  if (rows[0]?.rowId !== rowId) throw new Error(MESSAGES.rowChanged);
  return { ...rows[0]!, ...locator };
}

interface Locator {
  where: string;
  params: Cell[];
}

function locate(table: Table, rowId: string | undefined): Locator {
  let parts: unknown;
  try {
    parts = JSON.parse(rowId ?? '');
  } catch {
    throw new Error(NO_IDENTITY);
  }
  const names = table.rowid ? [table.rowid] : table.key.map(ident);
  if (!Array.isArray(parts) || parts.length < names.length) throw new Error(NO_IDENTITY);
  const cells = names.map((_, index) => untagged(String((parts as unknown[])[index])));
  return {
    where: names
      .map((name, index) => `${name} = ${cells[index] instanceof RawText ? 'cast(? as text)' : '?'}`)
      .join(' and '),
    params: cells,
  };
}

function untagged(part: string): Cell {
  const split = part.indexOf(':');
  const text = part.slice(split + 1);
  switch (part.slice(0, split)) {
    case 'integer':
      return BigInt(text);
    case 'real':
      return text.endsWith('Inf') ? Number(`${text}inity`) : Number(text);
    case 'text':
      return text;
    case 'blob':
      return parseBlob(text)!;
    case 'raw':
      return new RawText(parseBlob(text.slice('cast('.length, -' as text)'.length))!);
    default:
      throw new Error(NO_IDENTITY);
  }
}

export function readTableData(db: Database, params: TableDataParams, readOnly: boolean): TableDataResult {
  const started = Date.now();
  const table = readTable(db, params.schema, params.table);
  const limit = Math.max(1, Math.min(params.limit ?? 200, 5000));
  const offset = Math.max(0, params.offset ?? 0);
  const find = (name: string) => table.columns.find((column) => column.name === name);
  const args: Cell[] = [];
  const filters: string[] = [];
  for (const filter of params.filters ?? []) {
    const column = find(filter.column);
    if (!column) continue;
    const name = ident(filter.column);
    const values = valuesShownAs(filter.value ?? '', column);
    if (filter.op === 'isnull') filters.push(`${name} is null`);
    else if (filter.op === 'notnull') filters.push(`${name} is not null`);
    else if (filter.op === 'eq' || filter.op === 'neq') {
      filters.push(`${name} ${filter.op === 'eq' ? 'in' : 'not in'} (${values.map(() => '?').join(', ')})`);
      args.push(...values);
    } else if (filter.op === 'like' || filter.op === 'ilike') {
      filters.push(`${name} like ?`);
      args.push(filter.value ?? '');
    } else {
      filters.push(`${name} ${OPERATORS[filter.op]} ?`);
      args.push(values.at(-1)!);
    }
  }
  // The key breaks ties; without an order, rows could repeat or go missing between pages.
  const sorted = (params.orderBy ?? []).filter((item) => find(item.column));
  const order = [
    ...sorted.map((item) => `${ident(item.column)} ${item.direction === 'desc' ? 'desc' : 'asc'}`),
    ...(table.rowid ? [table.rowid] : table.key.map(ident)),
  ];
  const rest = [
    filters.length ? `where ${filters.join(' and ')}` : '',
    order.length ? `order by ${order.join(', ')}` : '',
    `limit ${limit + 1} offset ${offset}`,
  ]
    .filter(Boolean)
    .join(' ');
  const rows = readRows(db, table, rest, args);
  const truncated = rows.length > limit;
  const page = rows.slice(0, limit);
  return {
    statement: `select * from ${table.source} ${rest}`,
    columns: table.columns.map((column, index) => ({
      name: column.name,
      dataType:
        column.dataType || typeName(page.find((row) => row.cells[index] !== null)?.cells[index] ?? null),
      nullable: column.nullable,
      schema: params.schema,
      table: params.table,
      primaryKey: column.key > 0,
    })),
    rows: page.map((row) => row.cells.map(showCell)),
    rowCount: page.length,
    command: 'SELECT',
    durationMs: Date.now() - started,
    notices: [],
    truncated,
    schema: params.schema,
    table: params.table,
    rowIds: page.map((row) => row.rowId),
    pkColumns: table.key,
    editable: table.editable && !readOnly,
    limit,
    offset,
  };
}

/** Every value that shows as this text. A column that converts its values compares the text alone. */
function valuesShownAs(text: string, column: Column): Cell[] {
  const others = [parseBlob(text), column.converts ? undefined : parseNumber(text)];
  return [text, ...others.filter((value) => value !== undefined)];
}

export function previewEdits(db: Database, params: EditRequest): EditPreview {
  const table = editableTable(db, params);
  const statements = params.edits
    .map((edit) => buildEdit(table, edit, (_, text) => text))
    .filter((statement) => statement !== undefined)
    .map((statement) => ({ sql: statement.sql, params: statement.params.map(showCell) }));
  return { statements };
}

export function submitEdits(db: Database, params: EditRequest): EditResult {
  const started = Date.now();
  const counts = { update: 0, insert: 0, delete: 0 };
  // Takes the write lock at once, so nobody changes a row between the checks and the save.
  db.exec('begin immediate');
  try {
    const table = editableTable(db, params);
    for (const edit of params.edits) {
      if (applyEdit(db, table, edit)) counts[edit.kind]++;
    }
    db.exec('commit');
  } catch (error) {
    // Some errors have ended the transaction already.
    if (db.inTransaction) db.exec('rollback');
    throw error;
  }
  return {
    updated: counts.update,
    inserted: counts.insert,
    deleted: counts.delete,
    durationMs: Date.now() - started,
  };
}

function editableTable(db: Database, params: EditRequest): Table {
  const table = readTable(db, params.schema, params.table);
  if (!table.editable) throw new Error('This object is not editable.');
  return table;
}

function applyEdit(db: Database, table: Table, edit: PendingEdit): boolean {
  const row = edit.kind === 'insert' ? undefined : findRow(db, table, edit.rowId);
  const current = (column: Column) => row?.cells[table.columns.indexOf(column)] ?? null;
  for (const [name, text] of Object.entries(edit.original ?? {})) {
    const cell = current(columnOf(table, name));
    if (showCell(cell) !== text) throw new Error(MESSAGES.rowChanged);
    if (cell instanceof RawText) {
      throw new Error(`The text in "${name}" is not valid, so it cannot be edited here. Nothing was saved.`);
    }
  }
  const statement = buildEdit(table, edit, (column, text) => toCell(text, column, current(column)));
  if (!statement) return false;
  const { columns } = statement;
  const returning = columns.length ? exactColumns(columns) : '1';
  const written = db.all(`${statement.sql} returning ${returning}`, ...statement.params);
  if (written.length !== 1) {
    throw new Error(
      edit.kind === 'insert'
        ? MESSAGES.notInserted
        : 'The database did not change the row, perhaps because of a trigger. Nothing was saved.',
    );
  }
  if (columns.length) checkWritten(columns, statement.params, db.decode(written[0]!));
  return true;
}

/** A column may convert what it stores. That must not lose anything, like the last digits of a long number. */
function checkWritten(columns: string[], wanted: Cell[], written: Cell[]): void {
  columns.forEach((name, index) => {
    const text = showCell(wanted[index]!);
    const shown = showCell(written[index]!);
    // For an empty key SQLite picks a number.
    if (text !== null && !isSameValue(text, shown)) {
      throw new Error(`SQLite would store ${text} as ${shown} in "${name}". Nothing was saved.`);
    }
  });
}

/**
 * `or abort` overrules a constraint declared with `on conflict replace`, which would silently delete
 * another row. The values of `columns` come first in `params`.
 */
function buildEdit(
  table: Table,
  edit: PendingEdit,
  value: (column: Column, text: string | null) => Cell,
): { sql: string; params: Cell[]; columns: string[] } | undefined {
  const entries = Object.entries((edit.kind === 'insert' ? edit.values : edit.changes) ?? {});
  const columns = edit.kind === 'delete' ? [] : entries.map(([name]) => name);
  const values =
    edit.kind === 'delete' ? [] : entries.map(([name, text]) => value(columnOf(table, name), text));
  if (edit.kind === 'insert') {
    const sql = `insert or abort into ${table.source}`;
    if (columns.length === 0) return { sql: `${sql} default values`, params: [], columns };
    const names = columns.map(ident).join(', ');
    const marks = columns.map(() => '?').join(', ');
    return { sql: `${sql} (${names}) values (${marks})`, params: values, columns };
  }
  const { where, params } = locate(table, edit.rowId);
  if (edit.kind === 'delete') return { sql: `delete from ${table.source} where ${where}`, params, columns };
  if (columns.length === 0) return undefined;
  const set = columns.map((name) => `${ident(name)} = ?`).join(', ');
  return {
    sql: `update or abort ${table.source} set ${set} where ${where}`,
    params: [...values, ...params],
    columns,
  };
}

function columnOf(table: Table, name: string): Column {
  const column = table.columns.find((item) => item.name === name);
  if (!column) throw new Error(`Unknown column: ${name}`);
  return column;
}

/** The statements the database keeps, with those of its indexes and triggers. */
export function readDdl(db: Database, schema: string, table: string): DdlResult {
  const rows = db.all(
    `select sql from ${ident(schema)}.sqlite_schema where tbl_name = ? collate nocase and sql is not null
      order by type not in ('table', 'view'), type, name`,
    table,
  ) as { sql: string }[];
  if (rows.length === 0) throw new Error(`Table ${schema}.${table} was not found.`);
  return { sql: rows.map((row) => `${row.sql};`).join('\n\n'), generated: false };
}

export function readValues(db: Database, params: ValueLookupParams): string[] {
  const limit = Math.max(1, Math.min(params.limit ?? 200, 1000));
  const column = ident(params.column);
  const source = qualifiedName(params.schema, params.table, 'sqlite');
  return db
    .exact(
      ['value'],
      `from (select distinct ${column} as value from ${source} where ${column} is not null order by 1 limit ${limit})`,
    )
    .map(([cell]) => showCell(cell!)!);
}

/** Tables with columns that may hold text. Eight of them are enough to spot a row. */
export function searchTables(db: Database, schemas: string[] | undefined): SearchTable[] {
  return readCatalog(db, '')
    .schemas.filter((schema) => !schemas?.length || schemas.includes(schema.name))
    .flatMap((schema) => schema.tables)
    .filter((table) => !table.comment?.startsWith('Internal'))
    .map((table) => ({
      schema: table.schema,
      table: table.name,
      columns: table.columns
        .filter((column) => !/int|real|floa|doub|blob|bool/i.test(column.dataType))
        .slice(0, 8)
        .map((column) => column.name),
    }))
    .filter((table) => table.columns.length > 0);
}

export function searchTable(
  db: Database,
  params: SearchTable & { needle: string; limit: number },
): DbSearchHit[] {
  const { schema, columns, needle, limit } = params;
  const table = readTable(db, schema, params.table);
  const where = columns.map((name) => `${ident(name)} like ? escape '\\'`).join(' or ');
  const pattern = `%${needle.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
  const patterns = columns.map(() => pattern);
  return readRows(db, table, `where ${where} limit ${limit}`, patterns).flatMap(({ cells }) => {
    const row = new Map(table.columns.map((column, index) => [column.name, showCell(cells[index]!)]));
    const column = columns.find((name) => row.get(name)?.toLowerCase().includes(needle.toLowerCase()));
    if (column === undefined) return [];
    const key = table.key.flatMap((name) => {
      const value = row.get(name);
      return typeof value === 'string' ? [[name, value] as const] : [];
    });
    return {
      schema,
      table: table.name,
      column,
      key: key.length > 0 ? Object.fromEntries(key) : null,
      value: row.get(column)!.slice(0, MAX_MATCH),
      preview: [...row]
        .slice(0, 24)
        .map(([name, value]) => ({ column: name, value: value?.slice(0, 240) ?? null })),
    };
  });
}
