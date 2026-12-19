import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { stripLeadingComments } from '@lattice/protocol';
import { exactColumns, RawText, readExact, type Cell } from './sqliteValues';

/** How long a statement waits for a lock of another program. */
const BUSY_TIMEOUT_MS = 5_000;
const HEADER = 'SQLite format 3\0';

const LOCKED = 'The database is locked by another program or console. Try again when it is free.';
const LOCKED_SHARE =
  'The database is locked, or its network folder cannot lock files, as with folders of WSL. Open it on the machine that stores it.';
const SNAPSHOT_OUTDATED =
  'Another program changed the database after this transaction had started. Roll it back and run it again.';
const NEEDS_RECOVERY =
  'Another program stopped in the middle of a write. Open the database once without read-only, so that SQLite can repair it.';

export interface Rows {
  columns: { name: string; type: string | null }[];
  rows: Iterator<Cell[]>;
  /** Must stay referenced: an iterator does not keep its statement from being collected. */
  statement?: object;
}

/** Node 22.15 has none of these members yet. */
type Statement = Omit<StatementSync, 'columns' | 'setReturnArrays'> &
  Partial<Pick<StatementSync, 'columns' | 'setReturnArrays'>>;

/** An open database file; node:sqlite works synchronously, so this belongs into a process of its own. */
export class Database {
  private readonly handle: Omit<DatabaseSync, 'isTransaction'> & { readonly isTransaction?: boolean };
  private readonly decoder: TextDecoder;

  constructor(file: string, readOnly: boolean) {
    checkHeader(file);
    // Without `mode=rw` SQLite would create a file that went missing a moment ago.
    const uri = `file:${file.replace(/[%?#]/g, encodeURIComponent)}?mode=${readOnly ? 'ro' : 'rw'}`;
    this.handle = new DatabaseSync(uri, { readOnly });
    this.exec(`pragma busy_timeout = ${BUSY_TIMEOUT_MS}`);
    try {
      const [row] = this.all('pragma encoding') as { encoding: string }[];
      this.decoder = new TextDecoder(row!.encoding, { fatal: true, ignoreBOM: true });
    } catch (error) {
      if (!isLocked(error) || !file.startsWith('\\\\')) throw error;
      throw new Error(LOCKED_SHARE, { cause: error });
    }
  }

  exec(sql: string): void {
    this.handle.exec(sql);
  }

  all(sql: string, ...params: Cell[]): object[] {
    return this.prepare(sql).all(...params.map(toParameter));
  }

  /** Reads the named columns without loss; `rest` is the statement from `from` on. */
  exact(names: string[], rest: string, ...params: Cell[]): Cell[][] {
    return this.all(`select ${exactColumns(names)} ${rest}`, ...params).map((row) => this.decode(row));
  }

  decode(row: object): Cell[] {
    return readExact(row, this.decoder);
  }

  /** Reads a query row by row; an iterator that is not finished keeps the database locked for writers. */
  select(sql: string): Rows {
    const statement = this.compile(sql);
    if (statement.columns && statement.setReturnArrays) {
      statement.setReturnArrays(true);
      const rows = statement.iterate() as unknown as Iterator<Cell[]>;
      return { columns: statement.columns(), rows, statement };
    }
    // Before Node 22.16 rows are objects, where columns of the same name replace each other.
    const query = `from (${sql}\n)`;
    const [names] = this.all(`select s.* from (select 1) left join (select * ${query} limit 0) s`);
    const columns = Object.keys(names!).map((name) => ({ name, type: null }));
    const exact = this.prepare(`select ${exactColumns(columns.map((column) => column.name))} ${query}`);
    return { columns, rows: this.decodeAll(exact.iterate()), statement: exact };
  }

  private *decodeAll(rows: Iterable<object>): Generator<Cell[], undefined> {
    for (const row of rows) yield this.decode(row);
  }

  /** Runs any other statement to its end. */
  run(sql: string): Rows & { changes: number } {
    const statement = this.compile(sql);
    const columns = statement.columns?.();
    statement.setReturnArrays?.(true);
    const rows = statement.all() as object[];
    const [{ changes }] = this.all('select changes() as changes') as [{ changes: bigint }];
    return {
      columns: columns ?? Object.keys(rows[0] ?? {}).map((name) => ({ name, type: null })),
      rows: rows.map((row) => Object.values(row) as Cell[]).values(),
      changes: Number(changes),
    };
  }

  get inTransaction(): boolean {
    if (this.handle.isTransaction !== undefined) return this.handle.isTransaction;
    // Before Node 22.16 only `begin` tells. Outside of a transaction it takes no lock.
    try {
      this.exec('begin');
    } catch {
      return true;
    }
    this.exec('commit');
    return false;
  }

  close(): void {
    if (this.handle.isOpen) this.handle.close();
  }

  private prepare(sql: string): Statement {
    const statement = this.handle.prepare(sql);
    statement.setReadBigInts(true);
    return statement;
  }

  /** SQLite compiles the first statement of a text and ignores the rest, which must not go unnoticed. */
  private compile(sql: string): Statement {
    const statement = this.prepare(sql);
    const rest = sql.slice(statement.sourceSQL.length).replace(/^[\s;]+/, '');
    if (stripLeadingComments(rest, 'sqlite')) {
      throw new Error('SQLite would run only a part of this statement, so it was not run.');
    }
    return statement;
  }
}

function toParameter(cell: Cell): Exclude<Cell, RawText> {
  return cell instanceof RawText ? cell.bytes : cell;
}

function checkHeader(file: string): void {
  // An empty file is a database without tables.
  if (statSync(file).size === 0) return;
  const descriptor = openSync(file, 'r');
  try {
    const header = Buffer.alloc(HEADER.length);
    readSync(descriptor, header, 0, header.length, 0);
    if (header.toString('latin1') !== HEADER) {
      throw new Error(`${file} is not a SQLite database, or it is encrypted.`);
    }
  } finally {
    closeSync(descriptor);
  }
}

/** The message for the user; the codes are listed at https://sqlite.org/rescode.html. */
export function describeError(error: unknown): string {
  const { errcode, message } = error as { errcode?: number; message?: string };
  if (errcode === 517) return SNAPSHOT_OUTDATED;
  if (errcode === 776) return NEEDS_RECOVERY;
  if (isLocked(error)) return LOCKED;
  return message ?? String(error);
}

function isLocked(error: unknown): boolean {
  const { errcode } = error as { errcode?: number };
  return errcode !== undefined && (errcode & 0xff) === 5;
}
