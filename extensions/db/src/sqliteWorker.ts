import { existsSync } from 'node:fs';
import type {
  DbSearchParams,
  EditRequest,
  QueryColumn,
  QueryResult,
  TableDataParams,
  ValueLookupParams,
} from '@lattice/protocol';
import { returnsRows, stripLeadingComments } from '@lattice/protocol';
import { MESSAGES } from './services';
import { Database, describeError, type Rows } from './sqliteDatabase';
import {
  previewEdits,
  readCatalog,
  readDdl,
  readTableData,
  readValues,
  searchTable,
  searchTables,
  submitEdits,
  version,
  type SearchTable,
} from './sqliteTables';
import { showCell, typeName, type Cell } from './sqliteValues';

/** Entry point of the process behind one SQLite connection; `SqliteService` starts and stops it. */

export interface RunParams {
  sql: string;
  maxRows: number;
  /** Opens a transaction first, unless one is open. */
  begin: boolean;
  /** Keeps the rows after the first page under this id. */
  resultId?: string;
}

export interface RunReply {
  result: QueryResult;
  /** The rest is still being read, which stops other programs from saving. */
  locks: boolean;
}

export interface Request {
  id: number;
  op: keyof Handlers;
  params: unknown;
}

export interface Reply {
  id: number;
  value?: unknown;
  error?: string;
  inTransaction: boolean;
}

interface Cursor extends Pick<Rows, 'statement'> {
  sql: string;
  columns: QueryColumn[];
  /** Unset when every row has been read. */
  rows?: Iterator<Cell[]>;
  buffer: (string | null)[][];
}

/** A finished query locks nothing, so after the first page it may read on for a moment. */
const READ_AHEAD_MS = 100;
const READ_AHEAD_ROWS = 10_000;

const ATTACH = /^attach\s+(?:database\s+)?(?:'((?:[^']|'')+)'|"((?:[^"]|"")+)")/i;

const cursors = new Map<string, Cursor>();
let file = '';
let readOnly = false;
let db: Database;

const handlers = {
  open(params: { file: string; readOnly: boolean }): void {
    ({ file, readOnly } = params);
    db = new Database(file, readOnly);
  },
  version: () => version(db),
  /** Reads the file, which also rolls back what a killed process left in it. */
  recover: () => void db.all('select count(*) as count from sqlite_schema'),
  catalog: () => readCatalog(db, file),
  ddl: (params: { schema: string; table: string }) => readDdl(db, params.schema, params.table),
  tableData: (params: TableDataParams) => readTableData(db, params, readOnly),
  values: (params: ValueLookupParams) => readValues(db, params),
  searchTables: (params: DbSearchParams) => searchTables(db, params.schemas),
  searchTable: (params: SearchTable & { needle: string; limit: number }) => searchTable(db, params),
  previewEdits: (params: EditRequest) => previewEdits(db, params),
  submitEdits: (params: EditRequest) => submitEdits(db, params),
  run,
  fetch(params: { resultId: string; rows: number }): RunReply {
    const cursor = cursors.get(params.resultId);
    if (!cursor) throw new Error(MESSAGES.resultClosed);
    return readPage(cursor, params.rows, params.resultId);
  },
  close(resultId: string): void {
    cursors.get(resultId)?.rows?.return?.();
    cursors.delete(resultId);
  },
  end: (command: 'commit' | 'rollback') => db.exec(command),
};
export type Handlers = typeof handlers;

function run({ sql, maxRows, begin, resultId }: RunParams): RunReply {
  const text = stripLeadingComments(sql, 'sqlite');
  checkAttach(text);
  if (begin && !db.inTransaction) db.exec('begin');
  const wasInTransaction = db.inTransaction;
  try {
    if (returnsRows(sql, 'sqlite')) return readPage(newCursor(sql, db.select(sql)), maxRows, resultId);
    const { changes, ...rows } = db.run(sql);
    const cursor = newCursor(sql, rows);
    while (cursor.rows) readRow(cursor);
    const rowCount = cursor.buffer.length;
    const reply = readPage(cursor, maxRows, resultId);
    const writes = /^(?:insert|update|delete|replace|with)\b/i.test(text);
    reply.result.rowCount = rows.columns.length > 0 ? rowCount : writes ? changes : 0;
    return reply;
  } catch (error) {
    if (!wasInTransaction || db.inTransaction) throw error;
    throw new Error(`${describeError(error)} SQLite rolled the whole transaction back.`, { cause: error });
  }
}

/** SQLite creates a database that does not exist, so a typing error would attach an empty one. */
function checkAttach(text: string): void {
  const match = ATTACH.exec(text);
  const path = match?.[1]?.replaceAll("''", "'") ?? match?.[2]?.replaceAll('""', '"');
  if (!path || path === ':memory:' || /^file:/i.test(path) || existsSync(path)) return;
  throw new Error(`There is no file ${path}. To create it, attach 'file:${path}?mode=rwc'.`);
}

function newCursor(sql: string, { columns, rows, statement }: Rows): Cursor {
  return {
    sql,
    columns: columns.map(({ name, type }) => ({ name, dataType: type ?? '' })),
    rows,
    statement,
    buffer: [],
  };
}

function readRow(cursor: Cursor): void {
  const { done, value } = cursor.rows!.next() as IteratorResult<Cell[], undefined>;
  if (done) {
    cursor.rows = undefined;
    return;
  }
  // An expression has no declared type, so its first value gives one.
  cursor.columns.forEach((column, index) => (column.dataType ||= typeName(value[index] ?? null)));
  cursor.buffer.push(value.map(showCell));
}

function readPage(cursor: Cursor, count: number, resultId?: string): RunReply {
  const started = Date.now();
  while (cursor.rows && cursor.buffer.length <= count) readRow(cursor);
  const truncated = cursor.buffer.length > count;
  const rows = cursor.buffer.splice(0, count);
  if (truncated && resultId) {
    const until = Date.now() + READ_AHEAD_MS;
    while (cursor.rows && cursor.buffer.length < READ_AHEAD_ROWS && Date.now() < until) readRow(cursor);
    cursors.set(resultId, cursor);
  } else {
    cursor.rows?.return?.();
    cursor.rows = undefined;
    if (resultId) cursors.delete(resultId);
  }
  return {
    result: {
      statement: cursor.sql,
      columns: cursor.columns,
      rows,
      rowCount: rows.length,
      command: /^\w+/.exec(stripLeadingComments(cursor.sql, 'sqlite'))?.[0].toUpperCase() ?? '',
      durationMs: Date.now() - started,
      notices: rows.some((row) => row.some((value) => value?.includes('\uFFFD')))
        ? ['Characters shown as \uFFFD may be bytes that are not valid text; select hex(column) to see them.']
        : [],
      truncated,
      resultId: truncated ? resultId : undefined,
    },
    locks: !!cursor.rows,
  };
}

process.on('message', ({ id, op, params }: Request) => {
  const reply: Reply = { id, inTransaction: false };
  try {
    reply.value = handlers[op](params as never);
  } catch (error) {
    reply.error = describeError(error);
  }
  reply.inTransaction = db?.inTransaction ?? false;
  // Nobody reads the answer once the editor has closed the connection.
  process.send!(reply, () => undefined);
});

// The editor is gone or done with this connection; closing rolls an open transaction back.
process.on('disconnect', () => {
  db?.close();
  process.exit();
});
