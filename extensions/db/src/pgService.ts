import { Socket } from 'node:net';
import { Client, Pool, type ClientConfig, type FieldDef, type QueryResult as PgQueryResult } from 'pg';
import Cursor from 'pg-cursor';
import type {
  ConnectionProfile,
  DbActivityParams,
  DbActivityResult,
  DbActivitySession,
  DbCatalog,
  DbColumn,
  DbSearchHit,
  DbSearchParams,
  DbSearchResult,
  DbTable,
  DdlResult,
  EditPreview,
  EditRequest,
  EditResult,
  ExecuteParams,
  FetchMoreParams,
  PendingEdit,
  QueryColumn,
  QueryResponse,
  QueryResult,
  TableDataParams,
  TableDataResult,
  ValueLookupParams,
} from '@lattice/protocol';
import {
  quoteIdent,
  qualifiedName,
  returnsRows,
  splitSqlStatements,
  stripLeadingComments,
} from '@lattice/protocol';
import { MESSAGES, readCertificate, ScriptError, withinTime, type SqlService } from './services';

const RAW_TYPES = {
  getTypeParser(oid: number) {
    if (oid === 16) return (value: string) => value === 't';
    if (oid === 17) return (value: string) => value;
    return (value: string) => value;
  },
};

const OID_NAMES = Object.entries({
  16: 'bool',
  17: 'bytea',
  18: 'char',
  19: 'name',
  20: 'int8',
  21: 'int2',
  23: 'int4',
  25: 'text',
  26: 'oid',
  114: 'json',
  142: 'xml',
  194: 'pg_node_tree',
  600: 'point',
  650: 'cidr',
  700: 'float4',
  701: 'float8',
  790: 'money',
  829: 'macaddr',
  869: 'inet',
  1042: 'bpchar',
  1043: 'varchar',
  1082: 'date',
  1083: 'time',
  1114: 'timestamp',
  1184: 'timestamptz',
  1186: 'interval',
  1266: 'timetz',
  1700: 'numeric',
  2950: 'uuid',
  3802: 'jsonb',
  3904: 'int4range',
  3906: 'numrange',
  3908: 'tsrange',
  3910: 'tstzrange',
  3912: 'daterange',
}).map(([oid, name]): [number, string] => [Number(oid), name]);

/** Common words in front of a parenthesis that never write; they save a question to the server. */
const READERS = new Set(
  'as and or not in on any all some exists values filter over using from select where join by having when then else between like ilike count sum avg min max coalesce nullif greatest least lower upper length trim substring replace concat round floor ceil abs cast extract date_trunc date_part to_char to_date to_timestamp now array_agg string_agg json_agg jsonb_agg json_build_object jsonb_build_object unnest generate_series row_number rank dense_rank lag lead numeric varchar char decimal'.split(
    ' ',
  ),
);
const COMMITS = /^(?:commit|end|prepare\s+transaction)\b/i;
/** Functions of PostgreSQL itself that leave something behind. */
const SYSTEM_WRITERS = [
  'nextval',
  'setval',
  'set_config',
  'lo_create',
  'lo_unlink',
  'lo_import',
  'lo_from_bytea',
  'lo_put',
  'pg_notify',
  'pg_terminate_backend',
  'pg_cancel_backend',
];

/** A console. Its connection is its own, so `set`, temporary tables and transactions stay inside it. */
interface Session {
  client?: Client;
  pid?: number;
  busy: boolean;
  closed?: boolean;
  /** Set by a cancel, which reaches the server between two statements as often as during one. */
  cancelled?: boolean;
  /** What a dropped connection would silently take along. */
  holds?: 'transaction' | 'settings';
  /** Set when the connection dropped with something on it; the next run reports it. */
  lost?: Session['holds'];
  /** The socket of the connection while it opens, so a cancel can end it. */
  opening?: Socket;
}

interface OpenResult {
  session: Session;
  statement: string;
  /** Unset when every row has been read already. */
  cursor?: Cursor;
  fields: FieldDef[];
  buffer: unknown[][];
  idle?: ReturnType<typeof setTimeout>;
}

const POOL_SIZE = 8;
/** An open cursor keeps locks on the server. */
const OPEN_RESULT_IDLE_MS = 5 * 60_000;
const DISPOSE_TIMEOUT_MS = 2_000;
const TYPE_NAMES_TIMEOUT_MS = 1_000;
/** Longest matched value a search sends to the window. */
const MAX_MATCH = 10_000;

/** Statements that would end or replace the read-only transaction they run in. */
const TRANSACTION_CONTROL =
  /^(?:begin|start|commit|end|rollback|abort|savepoint|release|prepare\s+transaction|set\s+(?:session\s+|local\s+)?(?:characteristics|transaction))\b/i;

/** Statements that leave something behind in the session. */
const SESSION_STATE =
  /^(?:set|prepare|listen|load|declare|discard|create\s+(?:or\s+replace\s+)?(?:(?:local|global)\s+)?temp)|\bset_config\s*\(|\bpg_(?:try_)?advisory_lock|\binto\s+temp/i;

export class PgService implements SqlService {
  pool: Pool;
  private ssl: ClientConfig['ssl'];
  private readonly openResults = new Map<string, OpenResult>();
  private readonly sessions = new Map<string, Session>();
  private readonly deadClients = new WeakSet<Client>();
  private readonly typeNames = new Map(OID_NAMES);
  /** Every open socket of the pool and the consoles, so `abort` can end them. */
  private readonly sockets = new Set<Socket>();

  constructor(
    readonly profile: ConnectionProfile,
    private readonly password?: string,
  ) {
    this.ssl = sslOptions(profile);
    this.pool = this.createPool();
  }

  private clientConfig(): ClientConfig {
    const { profile } = this;
    return {
      host: profile.host,
      port: profile.port,
      database: profile.database || 'postgres',
      user: profile.user || undefined,
      password: this.password || undefined,
      ssl: this.ssl,
      connectionTimeoutMillis: profile.connectTimeoutMs ?? 10_000,
      // The socket pg would create itself, kept in sight.
      stream: () => this.socket(),
      application_name: 'Lattice',
      ...(profile.readOnly ? { options: '-c default_transaction_read_only=on' } : {}),
    };
  }

  private createPool(): Pool {
    const pool = new Pool({ ...this.clientConfig(), max: POOL_SIZE });
    pool.on('error', () => undefined);
    pool.on('connect', (client) => this.watch(client));
    return pool;
  }

  private socket(): Socket {
    const socket = new Socket();
    this.sockets.add(socket);
    socket.once('close', () => this.sockets.delete(socket));
    return socket;
  }

  private watch(client: Client): void {
    // A drop without a listener would be an uncaught error.
    client.on('error', () => this.deadClients.add(client));
    client.once('end', () => this.deadClients.add(client));
  }

  async connect(): Promise<void> {
    try {
      await this.ping();
    } catch (error) {
      if (this.profile.ssl !== 'prefer' || !/does not support SSL/i.test(String(error))) throw error;
      // `prefer` continues without encryption, as psql does.
      await this.pool.end().catch(() => undefined);
      this.ssl = false;
      this.pool = this.createPool();
      await this.ping();
    }
  }

  private async ping(): Promise<void> {
    try {
      await this.pool.query('select 1');
    } catch (error) {
      // Without SCRAM the server only says that the password is wrong.
      const refused = (error as { code?: string }).code === '28P01';
      throw refused && !this.password ? new Error(MESSAGES.noPassword, { cause: error }) : error;
    }
  }

  async version(): Promise<string> {
    const result = await this.pool.query<{ version: string }>('select version() as version');
    return /^\S+ \S+/.exec(result.rows[0]?.version ?? '')?.[0] ?? 'PostgreSQL';
  }

  async catalog(): Promise<DbCatalog> {
    this.metaCache.clear();
    // One connection, so a role with a low connection limit can load the catalog too.
    const client = await this.pool.connect();
    const read = async () => [
      await client.query(
        'select current_database() as database, current_user as "user", version() as version',
      ),
      await client.query(
        'select datname from pg_database where datallowconn and not datistemplate order by datname',
      ),
      await client.query(
        "select nspname from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema' order by nspname",
      ),
      await client.query(`
        select n.nspname as schema, c.relname as name,
          case c.relkind
            when 'r' then 'table'
            when 'p' then 'partitioned-table'
            when 'v' then 'view'
            when 'm' then 'materialized-view'
            when 'f' then 'foreign-table'
            else 'table' end as kind,
          greatest(c.reltuples, 0)::bigint as row_estimate,
          obj_description(c.oid, 'pg_class') as comment
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where c.relkind in ('r','p','v','m','f')
          and n.nspname !~ '^pg_'
          and n.nspname <> 'information_schema'
        order by n.nspname, c.relname
      `),
      await client.query(`
        select n.nspname as schema, c.relname as table_name, a.attname as name,
          format_type(a.atttypid, a.atttypmod) as data_type,
          not a.attnotnull as nullable,
          pg_get_expr(d.adbin, d.adrelid) as default_value,
          a.attnum as ordinal,
          exists(
            select 1 from pg_index i
            where i.indrelid = c.oid and i.indisprimary and a.attnum = any(i.indkey)
          ) as is_primary_key,
          exists(
            select 1 from pg_constraint fk
            where fk.conrelid = c.oid and fk.contype = 'f' and a.attnum = any(fk.conkey)
          ) as is_foreign_key,
          (select json_build_object('schema', fn.nspname, 'table', fc.relname, 'column', fa.attname)
             from pg_constraint fk
             join pg_class fc on fc.oid = fk.confrelid
             join pg_namespace fn on fn.oid = fc.relnamespace
             join pg_attribute fa on fa.attrelid = fk.confrelid and fa.attnum = fk.confkey[1]
            where fk.conrelid = c.oid and fk.contype = 'f' and fk.conkey[1] = a.attnum
              and array_length(fk.conkey, 1) = 1 and array_length(fk.confkey, 1) = 1
            limit 1) as reference,
          col_description(c.oid, a.attnum) as comment
        from pg_attribute a
        join pg_class c on c.oid = a.attrelid
        join pg_namespace n on n.oid = c.relnamespace
        left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
        where a.attnum > 0 and not a.attisdropped
          and c.relkind in ('r','p','v','m','f')
          and n.nspname !~ '^pg_'
          and n.nspname <> 'information_schema'
        order by n.nspname, c.relname, a.attnum
      `),
      await client.query(`
        select n.nspname as schema, p.proname as name,
          pg_get_function_identity_arguments(p.oid) as signature,
          case p.prokind when 'f' then 'function' when 'p' then 'procedure'
            when 'a' then 'aggregate' when 'w' then 'window' else 'function' end as kind
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
        order by n.nspname, p.proname
      `),
    ];
    const [meta, databases, schemas, tables, columns, functions] = (await read().finally(() =>
      client.release(),
    )) as [PgQueryResult, PgQueryResult, PgQueryResult, PgQueryResult, PgQueryResult, PgQueryResult];

    const tableMap = new Map<string, DbTable>();
    for (const row of tables.rows as {
      schema: string;
      name: string;
      kind: DbTable['kind'];
      row_estimate: string;
      comment: string | null;
    }[]) {
      tableMap.set(`${row.schema}.${row.name}`, {
        schema: row.schema,
        name: row.name,
        kind: row.kind,
        columns: [],
        rowEstimate: Number(row.row_estimate ?? 0),
        comment: row.comment ?? undefined,
      });
    }

    for (const row of columns.rows as {
      schema: string;
      table_name: string;
      name: string;
      data_type: string;
      nullable: boolean;
      default_value: string | null;
      ordinal: number;
      is_primary_key: boolean;
      is_foreign_key: boolean;
      reference: { schema: string; table: string; column: string } | string | null;
      comment: string | null;
    }[]) {
      const table = tableMap.get(`${row.schema}.${row.table_name}`);
      if (!table) continue;
      table.columns.push({
        name: row.name,
        dataType: row.data_type,
        nullable: row.nullable,
        defaultValue: row.default_value ?? undefined,
        isPrimaryKey: row.is_primary_key,
        isForeignKey: row.is_foreign_key,
        references: parseReference(row.reference),
        ordinal: row.ordinal,
        comment: row.comment ?? undefined,
      });
    }

    const functionsBySchema = new Map<string, DbCatalog['schemas'][number]['functions']>();
    for (const row of functions.rows as { schema: string; name: string; signature: string; kind: string }[]) {
      const list = functionsBySchema.get(row.schema) ?? [];
      list.push({ schema: row.schema, name: row.name, signature: row.signature, kind: row.kind });
      functionsBySchema.set(row.schema, list);
    }

    const schemaNames = new Set<string>([
      ...(schemas.rows as { nspname: string }[]).map((row) => row.nspname),
      ...[...tableMap.values()].map((table) => table.schema),
      ...functionsBySchema.keys(),
    ]);

    return {
      database: String(meta.rows[0]?.database ?? this.profile.database ?? ''),
      serverVersion: String(meta.rows[0]?.version ?? ''),
      currentUser: String(meta.rows[0]?.user ?? ''),
      databases: (databases.rows as { datname: string }[]).map((row) => row.datname),
      schemas: [...schemaNames].sort().map((name) => ({
        name,
        tables: [...tableMap.values()]
          .filter((table) => table.schema === name)
          .sort((a, b) => a.name.localeCompare(b.name)),
        functions: (functionsBySchema.get(name) ?? []).sort((a, b) => a.name.localeCompare(b.name)),
      })),
    };
  }

  async execute(params: ExecuteParams): Promise<QueryResponse> {
    try {
      return await this.executeStatements(params);
    } finally {
      // Any statement may have altered a table, so its columns are read again.
      this.metaCache.clear();
    }
  }

  private async executeStatements(params: ExecuteParams): Promise<QueryResponse> {
    const statements = splitSqlStatements(params.sql).map((statement) => statement.text);
    if (statements.length === 0) throw new Error(MESSAGES.noStatement);
    const { readOnly } = this.profile;
    if (readOnly && statements.some((text) => TRANSACTION_CONTROL.test(stripLeadingComments(text)))) {
      throw new Error(MESSAGES.readOnlyTransaction);
    }
    const session = this.session(params.sessionId);
    if (session.busy) throw new Error(MESSAGES.busy);
    if (session.lost) {
      const { lost } = session;
      session.lost = undefined;
      // Running on would work on other data than the user expects, so stop once and say so.
      throw new Error(lost === 'transaction' ? MESSAGES.lostTransaction : MESSAGES.lostSettings);
    }

    session.busy = true;
    session.cancelled = false;
    const started = Date.now();
    const notices: string[] = [];
    const onNotice = (notice: { message?: string }) => notices.push(notice.message ?? '');
    const results: QueryResult[] = [];
    let client: Client | undefined;
    let kept = false;
    let failed = false;
    let held = session.holds;
    let mayCommit = false;
    try {
      await this.closeSessionResults(session);
      client = await this.sessionClient(session);
      client.on('notice', onNotice);
      if (readOnly) {
        // A transaction cannot be switched to read-write once it has run a query.
        await client.query('BEGIN READ ONLY');
        await client.query('select 1');
      }
      const maxRows = params.maxRows ?? 500;
      for (const text of statements) {
        // A script may end its transaction itself; what follows still waits for a commit.
        if (params.mode === 'manual' && !readOnly && !this.inTransaction(client)) await client.query('BEGIN');
        if (session.closed || session.cancelled) throw new Error(MESSAGES.cancelled);
        const last = results.length === statements.length - 1;
        held = this.inTransaction(client) ? 'transaction' : session.holds;
        const isRead = returnsRows(text) && !(await this.callsWriter(client, text));
        mayCommit = !isRead && (held !== 'transaction' || COMMITS.test(stripLeadingComments(text)));
        const result = isRead
          ? await this.readPage(session, client, text, maxRows, last)
          : await this.runStatement(session, client, text, maxRows, last);
        results.push({ ...result, notices: notices.splice(0) });
        kept = !!result.resultId;
        if (SESSION_STATE.test(stripLeadingComments(text))) session.holds ??= 'settings';
      }
      await this.nameTypes(results);
      return {
        results,
        durationMs: Date.now() - started,
        transactionOpen: this.inTransaction(client),
      };
    } catch (error) {
      failed = true;
      // The error arrives before the connection reports its end.
      if (client && isConnectionLost(error)) this.deadClients.add(client);
      let cause = error;
      if (client && this.deadClients.has(client) && (held || mayCommit)) {
        const lost = mayCommit
          ? MESSAGES.unknownOutcome
          : held === 'transaction'
            ? MESSAGES.endedTransaction
            : MESSAGES.endedSettings;
        cause = new Error(`${error instanceof Error ? error.message : String(error)}. ${lost}`);
      }
      if (statements.length === 1) throw cause;
      throw new ScriptError(cause, results, statements.length);
    } finally {
      if (client) {
        client.removeListener('notice', onNotice);
        if (readOnly && !kept) await this.endReadOnly(client, failed);
        if (session.client === client) this.noteState(session, client);
      }
      session.busy = false;
      if (session.closed) void this.endSession(session);
    }
  }

  /** The connection of a console, opened on its first run. */
  private async sessionClient(session: Session): Promise<Client> {
    if (session.client && !this.deadClients.has(session.client)) return session.client;
    const socket = this.socket();
    const client = new Client({ ...this.clientConfig(), stream: () => socket });
    this.watch(client);
    client.once('end', () => {
      if (session.client !== client) return;
      session.client = undefined;
      // While a query runs, its own error tells the user.
      if (!session.busy) session.lost = session.holds;
      session.holds = undefined;
    });
    session.opening = socket;
    try {
      await client.connect();
      const pid = await client.query('select pg_backend_pid() as pid');
      session.pid = Number(pid.rows[0]?.pid ?? 0);
    } catch (error) {
      throw session.cancelled ? new Error(MESSAGES.cancelled) : error;
    } finally {
      session.opening = undefined;
    }
    session.client = client;
    return client;
  }

  /** Whether the user has a transaction open here; the wrapper of a read-only console does not count. */
  private inTransaction(client: Client): boolean {
    return !this.profile.readOnly && !this.deadClients.has(client) && client.getTransactionStatus() !== 'I';
  }

  private noteState(session: Session, client: Client): void {
    if (this.deadClients.has(client)) {
      session.client = undefined;
      session.holds = undefined;
    } else if (this.inTransaction(client)) session.holds = 'transaction';
    else if (session.holds === 'transaction') session.holds = 'settings';
  }

  /** Ends the transaction around a read-only run; a commit keeps the `set` statements in it. */
  private async endReadOnly(client: Client, failed: boolean): Promise<void> {
    if (this.deadClients.has(client)) return;
    await client.query(failed ? 'ROLLBACK' : 'COMMIT').catch(() => undefined);
  }

  private async endSession(session: Session): Promise<void> {
    const { client } = session;
    session.client = undefined;
    // The server rolls back whatever was still open.
    if (client && !this.deadClients.has(client)) {
      await withinTime(client.end(), DISPOSE_TIMEOUT_MS);
    }
  }

  /** Whether a console has a transaction that still needs a commit or rollback. */
  transactionOpen(sessionId: string): boolean {
    const client = this.sessions.get(sessionId)?.client;
    return !!client && this.inTransaction(client);
  }

  async fetchMore(params: FetchMoreParams): Promise<QueryResult> {
    const open = this.openResults.get(params.resultId);
    if (!open) throw new Error(MESSAGES.resultClosed);
    const count = params.rows ?? 500;
    const started = Date.now();
    this.expireWhenIdle(params.resultId, open);
    try {
      const missing = count + 1 - open.buffer.length;
      const rows = open.cursor && missing > 0 ? (await readCursor(open.cursor, missing)).rows : [];
      const combined = [...open.buffer, ...rows];
      const more = combined.length > count;
      open.buffer = combined.slice(count);
      if (!more) await this.closeResult(params.resultId);
      return {
        statement: open.statement,
        columns: this.columns(open.fields),
        rows: combined.slice(0, count).map(normalizeRow),
        rowCount: Math.min(combined.length, count),
        command: 'SELECT',
        durationMs: Date.now() - started,
        notices: [],
        truncated: more,
        resultId: more ? params.resultId : undefined,
      };
    } catch (error) {
      await this.closeResult(params.resultId);
      throw error;
    }
  }

  async closeResult(resultId: string): Promise<void> {
    const open = this.openResults.get(resultId);
    if (!open) return;
    this.openResults.delete(resultId);
    clearTimeout(open.idle);
    const { client } = open.session;
    if (!open.cursor || !client) return;
    await this.closeCursor(open.cursor, client);
    if (this.profile.readOnly) await this.endReadOnly(client, false);
  }

  /** Cancels over a connection of its own, because the console's connection is busy. */
  async cancel(sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    return session ? this.cancelRun(session) : false;
  }

  private async cancelRun(session: Session): Promise<boolean> {
    if (!session.busy) return false;
    session.cancelled = true;
    // A console still connecting has run nothing, so its connection is dropped.
    session.opening?.destroy();
    if (!session.client || !session.pid) return true;
    const client = new Client(this.clientConfig());
    client.on('error', () => undefined);
    try {
      await client.connect();
      await client.query('select pg_cancel_backend($1)', [session.pid]);
      return true;
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  async commit(sessionId: string): Promise<void> {
    const result = await this.endTransaction(sessionId, 'COMMIT');
    // PostgreSQL answers COMMIT with ROLLBACK, not with an error, when a statement had failed.
    if (result.command === 'ROLLBACK') {
      throw new Error('A statement in this transaction had failed, so PostgreSQL rolled it back.');
    }
  }

  async rollback(sessionId: string): Promise<void> {
    await this.endTransaction(sessionId, 'ROLLBACK');
  }

  private async endTransaction(sessionId: string, command: 'COMMIT' | 'ROLLBACK'): Promise<PgQueryResult> {
    const session = this.sessions.get(sessionId);
    if (session?.busy) throw new Error(MESSAGES.stillRunning);
    const client = session?.client;
    if (!session || !client || !this.inTransaction(client)) {
      if (session?.lost !== 'transaction') throw new Error(MESSAGES.noTransaction);
      session.lost = undefined;
      throw new Error('The connection was lost, so PostgreSQL rolled the transaction back.');
    }
    session.busy = true;
    try {
      await this.closeSessionResults(session);
      return await client.query(command);
    } catch (error) {
      if (!isConnectionLost(error)) throw error;
      this.deadClients.add(client);
      if (command === 'ROLLBACK') throw error;
      throw new Error(`The connection was lost. ${MESSAGES.unknownOutcome}`);
    } finally {
      this.noteState(session, client);
      session.busy = false;
      if (session.closed) void this.endSession(session);
    }
  }

  /** Ends a console; a transaction that is still open is rolled back. */
  async closeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    session.closed = true;
    // A running query sees `closed` when it stops, and ends the connection itself.
    if (session.busy) await this.cancelRun(session).catch(() => undefined);
    else {
      this.dropResults(session);
      await this.endSession(session);
    }
  }

  async closeSessions(): Promise<number> {
    const ids = [...this.sessions.keys()];
    const open = ids.filter((id) => this.transactionOpen(id)).length;
    await Promise.all(ids.map((id) => this.closeSession(id)));
    return open;
  }

  async values(params: ValueLookupParams): Promise<string[]> {
    const result = await this.pool.query(
      `select distinct ${quoteIdent(params.column)}::text as value
         from ${quoteIdent(params.schema)}.${quoteIdent(params.table)}
        where ${quoteIdent(params.column)} is not null
        order by 1
        limit $1`,
      [Math.max(1, Math.min(params.limit ?? 200, 1000))],
    );
    return (result.rows as { value: string }[]).map((row) => row.value);
  }

  /**
   * Substring search across the text-ish columns of every user table. Each
   * table is one `ilike` query over `to_jsonb(row)`, which keeps the scan cheap
   * and lets the caller show the matching row without knowing its shape.
   */
  async search(params: DbSearchParams): Promise<DbSearchResult> {
    const started = Date.now();
    const needle = params.query.trim();
    const limitPerTable = Math.max(1, Math.min(params.limitPerTable ?? 3, 20));
    const maxTables = Math.max(1, Math.min(params.maxTables ?? 120, 500));
    const schemas = params.schemas?.length ? params.schemas : null;
    if (needle.length < 2) {
      return { hits: [], tablesScanned: 0, tablesTotal: 0, truncated: false, durationMs: 0 };
    }

    const schemaFilter = schemas ? 'and n.nspname = any($1::text[])' : '';
    const metaArgs = schemas ? [schemas] : [];
    const [columns, keys] = await Promise.all([
      this.pool.query<{ schema: string; table: string; column: string }>(
        `select n.nspname as schema, c.relname as table, a.attname as column
         from pg_attribute a
         join pg_class c on c.oid = a.attrelid
         join pg_namespace n on n.oid = c.relnamespace
         where c.relkind in ('r','p','v','m')
           and a.attnum > 0 and not a.attisdropped
           and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
           and a.atttypid::regtype::text in
             ('text','character varying','character','citext','name','uuid','jsonb','json')
           ${schemaFilter}
         order by n.nspname, c.relname, a.attnum`,
        metaArgs,
      ),
      this.pool.query<{ schema: string; table: string; column: string }>(
        `select n.nspname as schema, c.relname as table, a.attname as column
         from pg_index i
         join pg_class c on c.oid = i.indrelid
         join pg_namespace n on n.oid = c.relnamespace
         join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey)
         where i.indisprimary
           and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
           ${schemaFilter}
         order by n.nspname, c.relname, a.attnum`,
        metaArgs,
      ),
    ]);

    const primaryKeys = groupByTable(keys.rows);
    // Eight text columns per table are enough to spot a row; wider tables would
    // only make each scan query longer.
    const tables = groupByTable(columns.rows, 8);
    const pattern = `%${needle.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
    // Catalog order, as the user sees it in the tree: a hit in the big table is
    // not starved by the hit cap the way a smallest-first order would starve it.
    const queue = [...tables.entries()].slice(0, maxTables);
    const hits: DbSearchHit[] = [];
    let scanned = 0;
    let truncated = tables.size > maxTables;
    let spent = false;

    const scanTable = async ([qualified, searchColumns]: [string, string[]]): Promise<void> => {
      if (spent || Date.now() - started > 6000 || hits.length >= 80) {
        spent = true;
        return;
      }
      const separator = qualified.indexOf('.');
      const schema = qualified.slice(0, separator);
      const table = qualified.slice(separator + 1);
      const where = searchColumns
        .map((column) => `t.${quoteIdent(column)}::text ilike $1 escape '\\'`)
        .join(' or ');
      // Acquiring a pooled client can block for connectTimeoutMs when the console
      // holds every connection; the search budget has to cover that wait too.
      const remaining = Math.max(0, 6_000 - (Date.now() - started));
      const pending = this.pool.connect();
      const client = await Promise.race([
        pending,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), remaining)),
      ]).catch(() => null);
      if (!client) {
        // Give the late client back instead of leaking it.
        void pending.then((late) => late.release()).catch(() => undefined);
        spent = true;
        truncated = true;
        return;
      }
      try {
        // A 2M-row table with a jsonb cast takes seconds, so each scan runs in
        // its own transaction whose timeout is what is left of the budget: the
        // big table is still scanned, and the total stays bounded.
        await client.query('begin read only');
        await client.query(`set local statement_timeout = ${Math.max(250, 6_000 - (Date.now() - started))}`);
        // As text, because a JSON number would round a large bigint.
        const result = await client.query<{ row: Record<string, string | null> }>(
          `select (select json_object_agg(e.key, e.value) from json_each_text(row_to_json(t)) e) as row
             from ${qualifiedName(schema, table)} t where ${where} limit ${limitPerTable}`,
          [pattern],
        );
        await client.query('commit');
        scanned++;
        const keyColumns = primaryKeys.get(qualified) ?? [];
        for (const record of result.rows) {
          const row = record.row ?? {};
          const matched = searchColumns.find((column) =>
            (row[column] ?? '').toLowerCase().includes(needle.toLowerCase()),
          );
          if (!matched) continue;
          const key: Record<string, string> = {};
          for (const column of keyColumns) {
            const value = row[column];
            if (value !== null && value !== undefined) key[column] = value;
          }
          hits.push({
            schema,
            table,
            column: matched,
            key: Object.keys(key).length > 0 ? key : null,
            value: (row[matched] ?? '').slice(0, MAX_MATCH),
            preview: Object.entries(row)
              .slice(0, 24)
              .map(([column, value]) => ({ column, value: value?.slice(0, 240) ?? null })),
          });
        }
      } catch (error) {
        // A table that ran over its statement timeout was only partly scanned,
        // so the result is partial even though no hits were lost.
        if ((error as { code?: string }).code === '57014') truncated = true;
        // Views without permissions and dropped tables are skipped silently.
        await client.query('rollback').catch(() => undefined);
      } finally {
        client.release();
      }
    };

    // Several scans in flight: a jsonb cast over a huge table no longer holds
    // the whole search, and small tables finish while it runs.
    const workers = Array.from({ length: Math.min(6, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        await scanTable(next);
      }
    });
    await Promise.all(workers);

    return {
      hits,
      tablesScanned: scanned,
      tablesTotal: tables.size,
      truncated: truncated || spent,
      durationMs: Date.now() - started,
    };
  }

  /** Live backends from `pg_stat_activity`, newest activity first. */
  async activity(params: DbActivityParams): Promise<DbActivityResult> {
    const started = Date.now();
    const [sessions, own] = await Promise.all([
      this.pool.query<{
        pid: number;
        user: string;
        database: string;
        application: string;
        client: string;
        state: string;
        query: string;
        duration_ms: string | null;
        wait_event: string | null;
        backend_type: string;
      }>(
        `select pid,
           coalesce(usename, '') as "user",
           coalesce(datname, '') as database,
           coalesce(application_name, '') as application,
           coalesce(host(client_addr) || coalesce(':' || client_port::text, ''), 'local') as client,
           coalesce(state, '') as state,
           coalesce(query, '') as query,
           extract(epoch from (clock_timestamp() - query_start)) * 1000 as duration_ms,
           nullif(concat_ws(' ', wait_event_type, wait_event), '') as wait_event,
           coalesce(backend_type, 'client backend') as backend_type
         from pg_stat_activity
         where coalesce(backend_type, 'client backend') = 'client backend'
           and ($1::boolean or state is distinct from 'idle')
         order by query_start desc nulls last, pid`,
        [params.includeIdle === true],
      ),
      this.pool.query<{ name: string }>("select current_setting('application_name') as name"),
    ]);

    const list: DbActivitySession[] = sessions.rows.map((row) => ({
      pid: Number(row.pid),
      user: row.user,
      database: row.database,
      application: row.application,
      client: row.client,
      state: row.state,
      query: row.query,
      durationMs: row.duration_ms === null ? null : Math.round(Number(row.duration_ms)),
      waitEvent: row.wait_event,
      backendType: row.backend_type,
    }));

    return {
      sessions: list,
      ownApplication: String(own.rows[0]?.name ?? 'Lattice'),
      durationMs: Date.now() - started,
    };
  }

  /** Cancel (default) or terminate another backend; refuses its own pid. */
  async cancelSession(pid: number, terminate = false): Promise<{ ok: boolean; message: string }> {
    if (!Number.isInteger(pid) || pid <= 0) return { ok: false, message: 'Invalid backend pid.' };
    const target = await this.pool.query<{ application: string }>(
      "select coalesce(application_name, '') as application from pg_stat_activity where pid = $1",
      [pid],
    );
    if (target.rows.length === 0) {
      return { ok: false, message: `Backend ${pid} is no longer running.` };
    }
    if (target.rows[0]?.application === 'Lattice') {
      return { ok: false, message: 'The tool window does not cancel its own connections.' };
    }
    const fn = terminate ? 'pg_terminate_backend' : 'pg_cancel_backend';
    const result = await this.pool.query<{ ok: boolean }>(`select ${fn}($1) as ok`, [pid]);
    const ok = result.rows[0]?.ok === true;
    return {
      ok,
      message: ok
        ? `Backend ${pid} ${terminate ? 'terminated' : 'cancelled'}.`
        : `Backend ${pid} did not accept the signal; it may have finished already.`,
    };
  }

  async tableData(params: TableDataParams): Promise<TableDataResult> {
    // Paging, sorting and filtering keep the columns; a reload reads them again.
    const meta = await this.tableMetaCached(params.schema, params.table, params.fresh ? 0 : Infinity);
    const limit = Math.max(1, Math.min(params.limit ?? 200, 5000));
    const offset = Math.max(0, params.offset ?? 0);
    const columns = new Set(meta.columns.map((column) => column.name));
    const args: (string | number)[] = [];
    const filters: string[] = [];
    for (const filter of params.filters ?? []) {
      if (!columns.has(filter.column)) continue;
      // `json` and `xml` have no equality operator.
      const text = /^(?:json|xml)$/.test(
        meta.columns.find((item) => item.name === filter.column)?.dataType ?? '',
      );
      const column = `${quoteIdent(filter.column)}${text ? '::text' : ''}`;
      if (filter.op === 'isnull') filters.push(`${column} is null`);
      else if (filter.op === 'notnull') filters.push(`${column} is not null`);
      else {
        const operators: Record<string, string> = {
          eq: '=',
          neq: '<>',
          lt: '<',
          lte: '<=',
          gt: '>',
          gte: '>=',
          like: 'like',
          ilike: 'ilike',
        };
        args.push(filter.value ?? '');
        filters.push(`${column} ${operators[filter.op] ?? '='} $${args.length}`);
      }
    }
    // The primary key breaks ties; without an order, rows could repeat or go missing between pages.
    const sorted = (params.orderBy ?? []).filter((item) => columns.has(item.column));
    const keys = meta.pkColumns.filter((column) => !sorted.some((item) => item.column === column));
    const order = [...sorted, ...keys.map((column) => ({ column, direction: 'asc' }))]
      .map((item) => `${quoteIdent(item.column)} ${item.direction === 'desc' ? 'desc' : 'asc'}`)
      .join(', ');
    args.push(limit + 1);
    const limitParam = args.length;
    args.push(offset);
    const offsetParam = args.length;

    const text = `select * from ${qualifiedName(params.schema, params.table)}${filters.length ? ` where ${filters.join(' and ')}` : ''}${order ? ` order by ${order}` : ''} limit $${limitParam} offset $${offsetParam}`;
    const result = await this.pool.query({
      text,
      values: args,
      rowMode: 'array',
      types: RAW_TYPES as never,
    });
    const truncated = result.rows.length > limit;
    const rows = (truncated ? result.rows.slice(0, limit) : result.rows) as unknown[][];
    const fields = result.fields;
    const pkColumns = meta.columns.filter((column) => column.isPrimaryKey).map((column) => column.name);
    const pkIndexes = pkColumns.map((name) => fields.findIndex((field) => field.name === name));
    const queryColumns: QueryColumn[] = this.columns(fields).map((column) => {
      const source = meta.columns.find((item) => item.name === column.name);
      return {
        ...column,
        dataType: source?.dataType ?? column.dataType,
        nullable: source?.nullable,
        table: params.table,
        schema: params.schema,
        primaryKey: source?.isPrimaryKey,
      };
    });

    return {
      statement: text,
      columns: queryColumns,
      rows: rows.map(normalizeRow),
      rowCount: rows.length,
      command: 'SELECT',
      durationMs: 0,
      notices: [],
      truncated,
      schema: params.schema,
      table: params.table,
      rowIds: rows.map((row) =>
        pkColumns.length > 0 && pkIndexes.every((index) => index >= 0)
          ? JSON.stringify(pkIndexes.map((index) => normalizeCell(row[index])))
          : null,
      ),
      pkColumns,
      editable: pkColumns.length > 0 && !this.profile.readOnly,
      limit,
      offset,
    };
  }

  async previewEdits(params: EditRequest): Promise<EditPreview> {
    const meta = await this.tableMetaCached(params.schema, params.table);
    const statements = this.buildEditStatements(meta, params);
    return {
      statements,
      warning:
        params.pkColumns.length === 0 ? 'This table has no primary key; editing is disabled.' : undefined,
    };
  }

  async submitEdits(params: EditRequest): Promise<EditResult> {
    if (this.profile.readOnly) throw new Error(MESSAGES.readOnly);
    const meta = await this.tableMetaCached(params.schema, params.table);
    if (meta.pkColumns.length === 0)
      throw new Error('This table has no primary key, so rows cannot be edited safely.');
    const statements = this.buildEditStatements(meta, params);
    const client = await this.pool.connect();
    let updated = 0;
    let inserted = 0;
    let deleted = 0;
    const started = Date.now();
    let committing = false;
    try {
      await client.query('BEGIN');
      for (const statement of statements) {
        const result = await client.query(statement.sql, statement.params);
        if (!result.rowCount && /^insert/i.test(statement.sql)) {
          throw new Error(MESSAGES.notInserted);
        }
        if (!result.rowCount) {
          throw new Error(MESSAGES.rowChanged);
        }
        // A parent table reaches rows of its children, where its primary key is not unique.
        if (result.rowCount > 1) {
          throw new Error(MESSAGES.severalRows);
        }
        if (/^update/i.test(statement.sql)) updated += result.rowCount ?? 0;
        else if (/^insert/i.test(statement.sql)) inserted += result.rowCount ?? 0;
        else deleted += result.rowCount ?? 0;
      }
      committing = true;
      await client.query('COMMIT');
      return { updated, inserted, deleted, durationMs: Date.now() - started };
    } catch (error) {
      if (committing && isConnectionLost(error)) {
        throw new Error(`The connection was lost. ${MESSAGES.unknownOutcome}`);
      }
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async ddl(schema: string, table: string): Promise<DdlResult> {
    const meta = await this.tableMeta(schema, table);
    if (meta.kind === 'view' || meta.kind === 'materialized-view') {
      const definition = await this.pool.query('select pg_get_viewdef($1::regclass, true) as definition', [
        qualifiedName(schema, table),
      ]);
      return { sql: String(definition.rows[0]?.definition ?? ''), generated: true };
    }

    const constraints = await this.pool.query<{ conname: string; def: string }>(
      `select conname, pg_get_constraintdef(oid) as def
       from pg_constraint
       where conrelid = to_regclass($1)
       order by case contype when 'p' then 0 when 'u' then 1 when 'f' then 2 else 3 end, conname`,
      [qualifiedName(schema, table)],
    );
    const indexes = await this.pool.query<{ def: string }>(
      `select pg_get_indexdef(i.indexrelid) as def
       from pg_index i
       where i.indrelid = to_regclass($1) and not i.indisprimary`,
      [qualifiedName(schema, table)],
    );

    const lines = meta.columns.map((column) => {
      let line = `${quoteIdent(column.name)} ${column.dataType}`;
      if (column.defaultValue) line += ` default ${column.defaultValue}`;
      if (!column.nullable) line += ' not null';
      return `  ${line}`;
    });
    for (const constraint of constraints.rows) {
      lines.push(`  constraint ${quoteIdent(constraint.conname)} ${constraint.def}`);
    }
    const sql = [
      `-- Generated by Lattice from the live catalog.`,
      `create table ${qualifiedName(schema, table)} (`,
      lines.join(',\n'),
      ');',
      ...indexes.rows.map((index) => `${index.def};`),
    ].join('\n');
    return { sql, generated: true };
  }

  abort(): void {
    for (const socket of this.sockets) socket.destroy();
  }

  async dispose(): Promise<void> {
    // A dead network must not keep the window waiting for replies that never come.
    await withinTime(this.closeSessions(), DISPOSE_TIMEOUT_MS);
    await withinTime(this.pool.end(), DISPOSE_TIMEOUT_MS);
  }

  private session(id: string): Session {
    let session = this.sessions.get(id);
    if (!session) {
      session = { busy: false };
      this.sessions.set(id, session);
    }
    return session;
  }

  /**
   * Reads the first page of a query through a cursor, so a large table never loads as a whole.
   * With `keepOpen`, the rest stays available to `fetchMore`.
   */
  private columns(fields: FieldDef[]): QueryColumn[] {
    return fields.map(({ name, dataTypeID }) => ({
      name,
      dataType: this.typeNames.get(dataTypeID) ?? `oid ${dataTypeID}`,
      typeOid: dataTypeID,
    }));
  }

  /** Names the types the server does not ship with, such as enums and arrays. Best effort. */
  private async nameTypes(results: QueryResult[]): Promise<void> {
    const columns = results.flatMap((result) => result.columns);
    const unknown = new Set(columns.flatMap(({ typeOid }) => typeOid ?? []));
    for (const oid of this.typeNames.keys()) unknown.delete(oid);
    if (unknown.size === 0) return;
    const learn = async () => {
      const { rows } = await this.pool.query<{ oid: number; name: string }>(
        'select oid, format_type(oid, null) as name from pg_type where oid = any($1::oid[])',
        [[...unknown]],
      );
      for (const { oid, name } of rows) this.typeNames.set(oid, name);
    };
    await withinTime(learn(), TYPE_NAMES_TIMEOUT_MS);
    for (const column of columns) column.dataType = this.typeNames.get(column.typeOid!) ?? column.dataType;
  }

  private async readPage(
    session: Session,
    client: Client,
    statement: string,
    maxRows: number,
    keepOpen: boolean,
  ): Promise<QueryResult> {
    const started = Date.now();
    const cursor = client.query(
      new Cursor(statement, [], { rowMode: 'array', types: RAW_TYPES }) as never,
    ) as unknown as Cursor;
    let keep = false;
    try {
      const { rows, result } = await readCursor(cursor, maxRows + 1);
      const truncated = rows.length > maxRows;
      keep = truncated && keepOpen;
      return {
        statement,
        columns: this.columns(result.fields),
        rows: rows.slice(0, maxRows).map(normalizeRow),
        rowCount: Math.min(rows.length, maxRows),
        command: 'SELECT',
        durationMs: Date.now() - started,
        notices: [],
        truncated,
        resultId: keep
          ? this.keepResult({
              session,
              statement,
              cursor,
              fields: result.fields,
              buffer: rows.slice(maxRows),
            })
          : undefined,
      };
    } finally {
      if (!keep) await this.closeCursor(cursor, client);
    }
  }

  /**
   * Whether a query calls a function that may write. Reading such a query page by page would do its
   * work for the first rows only.
   */
  private async callsWriter(client: Client, text: string): Promise<boolean> {
    if (this.profile.readOnly) return false;
    // A comment may stand before the parenthesis, and a string may look like a comment.
    const sources = [text, text.replace(/\/\*[\s\S]*?\*\/|--.*/g, ' ')];
    const names = sources.flatMap((source) =>
      [...source.matchAll(/(?:"((?:[^"]|"")+)"|([\p{L}_][\p{L}\p{N}_$]*))\s*\(/gu)].map(([, quoted, plain]) =>
        // PostgreSQL folds only these letters.
        quoted ? quoted.replaceAll('""', '"') : plain!.replace(/[A-Z]+/g, (part) => part.toLowerCase()),
      ),
    );
    const unknown = [...new Set(names)].filter((name) => !READERS.has(name));
    if (unknown.length === 0) return false;
    const { rowCount } = await client.query(
      `select 1 from pg_proc where proname = any($1) and provolatile = 'v'
         and (pronamespace <> 'pg_catalog'::regnamespace or proname = any($2)) limit 1`,
      [unknown, SYSTEM_WRITERS],
    );
    return !!rowCount;
  }

  private async runStatement(
    session: Session,
    client: Client,
    statement: string,
    maxRows: number,
    keepOpen: boolean,
  ): Promise<QueryResult> {
    const started = Date.now();
    const result: PgQueryResult = await client.query({
      text: statement,
      rowMode: 'array',
      types: RAW_TYPES as never,
    });
    const rows = result.rows as unknown[][];
    const truncated = rows.length > maxRows;
    return {
      statement,
      columns: this.columns(result.fields),
      rows: rows.slice(0, maxRows).map(normalizeRow),
      rowCount: result.rowCount ?? rows.length,
      command: result.command ?? '',
      durationMs: Date.now() - started,
      notices: [],
      truncated,
      // `delete … returning` cannot run again, so the rows beyond the first page must stay reachable.
      resultId:
        truncated && keepOpen
          ? this.keepResult({ session, statement, fields: result.fields, buffer: rows.slice(maxRows) })
          : undefined,
    };
  }

  private keepResult(open: OpenResult): string {
    const resultId = `r_${crypto.randomUUID()}`;
    this.openResults.set(resultId, open);
    this.expireWhenIdle(resultId, open);
    return resultId;
  }

  private expireWhenIdle(resultId: string, open: OpenResult): void {
    clearTimeout(open.idle);
    const { client } = open.session;
    // Without a cursor nothing is held on the server; inside a transaction the user decides.
    if (!open.cursor || (client && this.inTransaction(client))) return;
    open.idle = setTimeout(() => void this.closeResult(resultId), OPEN_RESULT_IDLE_MS);
    open.idle.unref();
  }

  private async closeSessionResults(session: Session): Promise<void> {
    for (const [resultId, open] of [...this.openResults]) {
      if (open.session === session) await this.closeResult(resultId);
    }
  }

  /** Forgets the results of a connection that is about to end. */
  private dropResults(session: Session): void {
    for (const [resultId, open] of [...this.openResults]) {
      if (open.session !== session) continue;
      clearTimeout(open.idle);
      this.openResults.delete(resultId);
    }
  }

  /** Closing waits for a reply, which never comes once the connection is gone. */
  private async closeCursor(cursor: Cursor, client: Client): Promise<void> {
    if (this.deadClients.has(client)) return;
    let onEnd: (() => void) | undefined;
    const ended = new Promise<void>((resolve) => client.once('end', (onEnd = resolve)));
    // The portal may already be closed after an error.
    await Promise.race([cursor.close().catch(() => undefined), ended]);
    if (onEnd) client.removeListener('end', onEnd);
  }

  /**
   * Table metadata, kept until a reload, a catalog refresh or a console statement.
   * Rows reuse it; edits accept it only when it is a few seconds old.
   */
  private readonly metaCache = new Map<
    string,
    { at: number; value: Promise<Awaited<ReturnType<PgService['tableMeta']>>> }
  >();

  private tableMetaCached(schema: string, table: string, maxAge = 5_000) {
    const key = `${schema}.${table}`;
    const hit = this.metaCache.get(key);
    if (hit && Date.now() - hit.at < maxAge) return hit.value;
    const value = this.tableMeta(schema, table);
    this.metaCache.set(key, { at: Date.now(), value });
    // A failed read must not be cached, or every retry replays the same error.
    value.catch(() => this.metaCache.delete(key));
    if (this.metaCache.size > 200) this.metaCache.delete(this.metaCache.keys().next().value!);
    return value;
  }

  private async tableMeta(schema: string, table: string) {
    const qualified = qualifiedName(schema, table);
    const tableRow = await this.pool.query<{ kind: DbTable['kind']; comment: string | null }>(
      `select case c.relkind when 'r' then 'table' when 'p' then 'partitioned-table'
         when 'v' then 'view' when 'm' then 'materialized-view' when 'f' then 'foreign-table'
         else 'table' end as kind,
         obj_description(c.oid, 'pg_class') as comment
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = $1 and c.relname = $2`,
      [schema, table],
    );
    if (tableRow.rows.length === 0) throw new Error(`Table ${schema}.${table} was not found.`);
    const columns = await this.pool.query<DbColumn>(
      `select a.attname as name,
        format_type(a.atttypid, a.atttypmod) as "dataType",
        not a.attnotnull as nullable,
        pg_get_expr(d.adbin, d.adrelid) as "defaultValue",
        a.attnum as ordinal,
        exists(select 1 from pg_index i where i.indrelid = c.oid and i.indisprimary and a.attnum = any(i.indkey)) as "isPrimaryKey",
        exists(select 1 from pg_constraint fk where fk.conrelid = c.oid and fk.contype = 'f' and a.attnum = any(fk.conkey)) as "isForeignKey",
        col_description(c.oid, a.attnum) as comment
      from pg_attribute a
      join pg_class c on c.oid = a.attrelid
      join pg_namespace n on n.oid = c.relnamespace
      left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
      where n.nspname = $1 and c.relname = $2 and a.attnum > 0 and not a.attisdropped
      order by a.attnum`,
      [schema, table],
    );
    return {
      schema,
      table,
      kind: tableRow.rows[0]!.kind,
      comment: tableRow.rows[0]!.comment ?? undefined,
      columns: columns.rows.map((column) => ({
        ...column,
        ordinal: Number(column.ordinal),
      })),
      pkColumns: columns.rows.filter((column) => column.isPrimaryKey).map((column) => column.name),
      qualified,
    };
  }

  private buildEditStatements(
    meta: Awaited<ReturnType<PgService['tableMeta']>>,
    params: EditRequest,
  ): EditPreview['statements'] {
    if (meta.kind !== 'table' && meta.kind !== 'partitioned-table') {
      throw new Error('This object is not editable.');
    }
    const columnNames = new Set(meta.columns.map((column) => column.name));
    const pkColumns = meta.pkColumns;
    const statements: EditPreview['statements'] = [];

    for (const edit of params.edits) {
      if (edit.kind === 'update') {
        const changes = Object.entries(edit.changes ?? {});
        if (changes.length === 0) continue;
        const paramsList: (string | null)[] = [];
        const set = changes.map(([column, value]) => {
          if (!columnNames.has(column)) throw new Error(`Unknown column: ${column}`);
          paramsList.push(value);
          return `${quoteIdent(column)} = $${paramsList.length}`;
        });
        const key = keyPredicate(edit.rowId, pkColumns, paramsList.length + 1);
        paramsList.push(...key.params);
        const unchanged = originalPredicates(edit, columnNames, paramsList);
        statements.push({
          sql: `update ${meta.qualified} set ${set.join(', ')} where ${[key.where, ...unchanged].join(' and ')}`,
          params: paramsList,
        });
      } else if (edit.kind === 'insert') {
        const values = edit.values ?? {};
        const columns = Object.keys(values).filter((column) => columnNames.has(column));
        if (columns.length === 0) {
          statements.push({ sql: `insert into ${meta.qualified} default values`, params: [] });
          continue;
        }
        const paramsList = columns.map((column) => values[column] ?? null);
        statements.push({
          sql: `insert into ${meta.qualified} (${columns.map(quoteIdent).join(', ')}) values (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
          params: paramsList,
        });
      } else if (edit.kind === 'delete') {
        const key = keyPredicate(edit.rowId, pkColumns);
        const paramsList: (string | null)[] = [...key.params];
        const unchanged = originalPredicates(edit, columnNames, paramsList);
        statements.push({
          sql: `delete from ${meta.qualified} where ${[key.where, ...unchanged].join(' and ')}`,
          params: paramsList,
        });
      }
    }
    return statements;
  }
}

function parseReference(
  value: { schema: string; table: string; column: string } | string | null,
): { schema: string; table: string; column: string } | undefined {
  if (!value) return undefined;
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    if (parsed && typeof parsed === 'object' && parsed.schema && parsed.table && parsed.column) {
      return { schema: String(parsed.schema), table: String(parsed.table), column: String(parsed.column) };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function sslOptions(profile: ConnectionProfile): ClientConfig['ssl'] {
  if (!profile.ssl || profile.ssl === 'disable') return false;
  const ca = readCertificate(profile.sslCaPath);
  if (profile.ssl === 'verify-full') return { rejectUnauthorized: true, ca };
  // As in psql, a CA certificate makes the other modes check the issuer, but not the host name.
  if (ca) return { rejectUnauthorized: true, ca, checkServerIdentity: () => undefined };
  return { rejectUnauthorized: false };
}

function normalizeRow(row: unknown[]): (string | null)[] {
  return row.map((value) => normalizeCell(value));
}

function normalizeCell(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value)) return `\\x${value.toString('hex')}`;
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (value instanceof Date) return value.toISOString();
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function readCursor(cursor: Cursor, count: number): Promise<{ rows: unknown[][]; result: PgQueryResult }> {
  return new Promise((resolve, reject) => {
    cursor.read(count, (error, rows, result) => {
      if (error) reject(error);
      else resolve({ rows, result });
    });
  });
}

/** Whether the server or the network ended the connection, and any transaction with it. */
function isConnectionLost(error: unknown): boolean {
  const { code, message } = error as { code?: string; message?: string };
  return (
    /^(?:08...|57P0[1-5]|ECONNRESET|EPIPE|ETIMEDOUT)$/.test(code ?? '') ||
    /connection (?:terminated|error|ended)|not queryable/i.test(message ?? '')
  );
}

/** Column rows grouped by qualified table name, keeping the first `limit` columns. */
function groupByTable(
  rows: Array<{ schema: string; table: string; column: string }>,
  limit = Infinity,
): Map<string, string[]> {
  const grouped = new Map<string, string[]>();
  for (const row of rows) {
    const key = `${row.schema}.${row.table}`;
    const columns = grouped.get(key) ?? [];
    if (columns.length < limit) columns.push(row.column);
    grouped.set(key, columns);
  }
  return grouped;
}

function parseRowId(rowId: string | undefined, pkColumns: string[]): (string | null)[] {
  if (!rowId) throw new Error('The row identity is missing. Reload the table and try again.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(rowId);
  } catch {
    throw new Error('The row identity could not be parsed.');
  }
  if (!Array.isArray(parsed) || parsed.length !== pkColumns.length) {
    throw new Error('The row identity does not match the primary key.');
  }
  return parsed.map((value) => (value === null ? null : String(value)));
}

/**
 * Matches one row by its serialized primary key. `firstParam` continues the
 * numbering after the parameters an `update` already bound.
 */
function keyPredicate(
  rowId: string | undefined,
  pkColumns: string[],
  firstParam = 1,
): { where: string; params: (string | null)[] } {
  const key = parseRowId(rowId, pkColumns);
  return {
    where: pkColumns.map((column, index) => `${quoteIdent(column)} = $${firstParam + index}`).join(' and '),
    params: key,
  };
}

function originalPredicates(
  { original = {} }: PendingEdit,
  columns: Set<string>,
  params: (string | null)[],
): string[] {
  return Object.entries(original).map(([column, value]) => {
    if (!columns.has(column)) throw new Error(`Unknown column: ${column}`);
    return unchangedPredicate(column, value, params);
  });
}

/**
 * True while a column still shows the text the user saw. `format` prints a value exactly as it is
 * sent to a client, which a cast to text does not for `char(n)` and `inet`.
 */
function unchangedPredicate(column: string, value: string | null, params: (string | null)[]): string {
  const name = quoteIdent(column);
  // `is null` is also true for a composite value whose parts are null.
  if (value === null) return `${name} is not distinct from null`;
  params.push(value);
  const shown = `format('%s', ${name})`;
  const seen = `${shown} = $${params.length}`;
  // Booleans arrive as `t` and `f`, and are shown as words.
  if (value !== 'true' && value !== 'false') return `${name} is distinct from null and ${seen}`;
  return `(${seen} or ${shown} = '${value[0]}')`;
}
