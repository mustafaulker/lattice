import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConnectionProfile } from '@lattice/protocol';
import { PgService } from './pgService';

// A server that already runs locally can stand in for the container.
const localPort = Number(process.env.LATTICE_PG_PORT ?? 0);
const enabled = localPort > 0 || (process.env.LATTICE_INTEGRATION === '1' && dockerAvailable());
const container = `lattice-pg-${Date.now()}`;
let service: PgService | undefined;
let profile: ConnectionProfile | undefined;

function dockerAvailable(): boolean {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function startPostgres(): Promise<number> {
  execFileSync(
    'docker',
    [
      'run',
      '-d',
      '--rm',
      '--name',
      container,
      '-p',
      '127.0.0.1::5432',
      '-e',
      'POSTGRES_PASSWORD=test',
      '-e',
      'POSTGRES_DB=lattice_test',
      'postgres:17-alpine',
    ],
    { stdio: 'pipe' },
  );
  const output = execFileSync('docker', ['port', container, '5432/tcp'], { encoding: 'utf8' }).trim();
  const port = Number(output.split(':').pop());
  if (!Number.isInteger(port) || port <= 0) throw new Error(`Could not read the Postgres port: ${output}`);
  return port;
}

async function waitForConnect(current: PgService): Promise<void> {
  const deadline = Date.now() + 45_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      await current.connect();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

const orderEdit = { connectionId: 'pg-integration', schema: 'public', table: 'orders', pkColumns: ['id'] };

async function countOrders(): Promise<string> {
  return (await service!.pool.query('select count(*)::text as count from public.orders')).rows[0].count;
}

describe.skipIf(!enabled)('PgService against a real PostgreSQL container', () => {
  beforeAll(async () => {
    const port = localPort || (await startPostgres());
    profile = {
      id: 'pg-integration',
      kind: 'postgres',
      name: 'integration',
      host: '127.0.0.1',
      port,
      database: 'lattice_test',
      user: 'postgres',
      ssl: 'disable',
      createdAt: 1,
      updatedAt: 1,
    };
    service = new PgService(profile, 'test');
    await waitForConnect(service);
    await service.pool.query(`
      drop table if exists public.orders, public.customers cascade;
      create table public.customers (
        id bigint primary key,
        email text not null,
        plan text not null default 'free',
        created_at timestamptz not null default now()
      );
      create table public.orders (
        id bigint primary key,
        customer_id bigint not null references public.customers(id),
        total numeric(10,2) not null
      );
      create view public.customer_plans as select plan, count(*) as customers from customers group by plan;
      alter table public.customers add column nickname varchar(40);
      alter table public.customers add column profile jsonb;
      insert into public.customers (id, email, plan) values
        (1, 'ada@example.com', 'pro'),
        (2, 'grace@example.com', 'pro'),
        (3, 'linus@example.com', 'free');
      insert into public.orders (id, customer_id, total) values
        (1, 1, 120.50),
        (2, 1, 80.00),
        (3, 2, 40.25);
      update public.customers set nickname = 'ada-l', profile = '{"city":"London"}' where id = 1;
    `);
  }, 90_000);

  afterAll(async () => {
    await service?.dispose();
    try {
      execFileSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
    } catch {
      // Container may already be gone.
    }
  });

  it('introspects schemas, tables, columns, keys and functions', async () => {
    const catalog = await service!.catalog();
    expect(catalog.database).toBe('lattice_test');
    const publicSchema = catalog.schemas.find((schema) => schema.name === 'public');
    expect(publicSchema).toBeDefined();
    const customers = publicSchema!.tables.find((table) => table.name === 'customers');
    expect(customers).toBeDefined();
    expect(customers!.columns.find((column) => column.name === 'id')).toMatchObject({
      dataType: 'bigint',
      isPrimaryKey: true,
      nullable: false,
    });
    expect(
      publicSchema!.tables.some((table) => table.name === 'customer_plans' && table.kind === 'view'),
    ).toBe(true);
    expect(publicSchema!.tables.some((table) => table.name === 'orders')).toBe(true);
  });

  it('searches every text column and returns the matching row with its key', async () => {
    const found = await service!.search({ query: 'grace' });
    expect(found.tablesTotal).toBeGreaterThan(0);
    const hit = found.hits.find((item) => item.table === 'customers' && item.column === 'email');
    expect(hit).toBeDefined();
    expect(hit!.key).toEqual({ id: '2' });
    expect(hit!.preview.find((entry) => entry.column === 'email')?.value).toBe('grace@example.com');

    const varchar = await service!.search({ query: 'ada-l' });
    expect(varchar.hits.find((item) => item.column === 'nickname')?.key).toEqual({ id: '1' });

    const json = await service!.search({ query: 'London' });
    expect(json.hits.find((item) => item.column === 'profile')?.key).toEqual({ id: '1' });

    // Numeric-only columns are not cast, so an order total is never scanned.
    const numeric = await service!.search({ query: '120.50' });
    expect(numeric.hits.some((item) => item.table === 'orders')).toBe(false);

    // Beyond 2^53 a JSON number would be rounded, and the key would open another row.
    await service!.pool.query("insert into public.customers values (9007199254740993, 'big@example.com')");
    const big = await service!.search({ query: 'big@example' });
    await service!.pool.query('delete from public.customers where id > 1000');
    expect(big.hits[0]).toMatchObject({ key: { id: '9007199254740993' }, value: 'big@example.com' });

    const short = await service!.search({ query: 'g' });
    expect(short.hits).toEqual([]);
  });

  it('lists backends, marks its own application and refuses to cancel them', async () => {
    const activity = await service!.activity({ connectionId: profile!.id, includeIdle: true });
    expect(activity.ownApplication).toBe('Lattice');
    const own = activity.sessions.find((session) => session.application === 'Lattice');
    expect(own).toBeDefined();
    const refusal = await service!.cancelSession(own!.pid, false);
    expect(refusal.ok).toBe(false);
  });

  it('executes SELECT and multi-statement scripts with string cells', async () => {
    const response = await service!.execute({
      connectionId: profile!.id,
      sessionId: 's1',
      sql: 'select id, email, plan from public.customers order by id',
      mode: 'auto',
      maxRows: 100,
    });
    expect(response.results).toHaveLength(1);
    expect(response.results[0]!.columns.map((column) => column.name)).toEqual(['id', 'email', 'plan']);
    expect(response.results[0]!.rows).toEqual([
      ['1', 'ada@example.com', 'pro'],
      ['2', 'grace@example.com', 'pro'],
      ['3', 'linus@example.com', 'free'],
    ]);

    const multi = await service!.execute({
      connectionId: profile!.id,
      sessionId: 's1',
      sql: 'insert into public.orders (id, customer_id, total) values (4, 3, 10.00); select count(*)::text as count from public.orders',
      mode: 'auto',
    });
    expect(multi.results).toHaveLength(2);
    expect(multi.results[0]!.command).toBe('INSERT');
    expect(multi.results[1]!.rows[0]?.[0]).toBe('4');
  });

  it('keeps a manual transaction open until commit or rollback', async () => {
    await service!.execute({
      connectionId: profile!.id,
      sessionId: 'tx',
      sql: 'insert into public.orders (id, customer_id, total) values (5, 3, 5.00)',
      mode: 'manual',
    });
    const inside = await service!.execute({
      connectionId: profile!.id,
      sessionId: 'tx',
      sql: 'select count(*)::text as count from public.orders',
      mode: 'manual',
    });
    expect(inside.results[0]!.rows[0]?.[0]).toBe('5');
    await service!.rollback('tx');

    const after = await service!.execute({
      connectionId: profile!.id,
      sessionId: 'tx',
      sql: 'select count(*)::text as count from public.orders',
      mode: 'auto',
    });
    expect(after.results[0]!.rows[0]?.[0]).toBe('4');
  });

  it('protects every manual transaction, not only the first', async () => {
    const run = (sql: string) =>
      service!.execute({ connectionId: profile!.id, sessionId: 'tx2', sql, mode: 'manual' });
    await run('select 1');
    await service!.rollback('tx2');
    expect((await run('delete from public.orders')).transactionOpen).toBe(true);
    await service!.rollback('tx2');
    expect(await countOrders()).toBe('4');
  });

  it('protects what follows a commit or rollback in a manual script', async () => {
    const run = (sql: string) =>
      service!.execute({ connectionId: profile!.id, sessionId: 'script', sql, mode: 'manual' });
    expect((await run('rollback; delete from public.orders')).transactionOpen).toBe(true);
    await service!.rollback('script');
    expect(await countOrders()).toBe('4');
  });

  it('runs a query that writes for all of its rows', async () => {
    await service!.pool.query(`
      drop table if exists public.done; create table public.done (n int);
      create or replace function public.mark(n int) returns int language sql volatile
        as 'insert into public.done values (n) returning n'`);
    await service!.pool.query(
      'create or replace function public."işaretle"(n int) returns int language sql as $$select mark(n)$$',
    );
    for (const name of ['mark', 'mark /* all */ ', 'işaretle']) {
      const sql = `select ${name}(n) from generate_series(1, 30) n`;
      const params = { connectionId: profile!.id, sessionId: 'writer', sql, mode: 'auto' as const };
      const { results } = await service!.execute({ ...params, maxRows: 10 });
      expect(results[0]).toMatchObject({ rowCount: 30, truncated: true });
      const done = await service!.pool.query(
        'with all_rows as (delete from public.done returning 1) select count(*)::int as n from all_rows',
      );
      expect(done.rows[0].n).toBe(30);
    }
    await service!.closeSession('writer');
  });

  it('never commits by itself when the mode changes', async () => {
    const run = (sql: string, mode: 'auto' | 'manual') =>
      service!.execute({ connectionId: profile!.id, sessionId: 'tx3', sql, mode });
    await run('delete from public.orders', 'manual');
    expect((await run('select 1', 'auto')).transactionOpen).toBe(true);
    await service!.rollback('tx3');
    expect(await countOrders()).toBe('4');
  });

  it('keeps a typed transaction inside its own console', async () => {
    const run = (sql: string) =>
      service!.execute({ connectionId: profile!.id, sessionId: 'typed', sql, mode: 'auto' });
    expect((await run('begin')).transactionOpen).toBe(true);
    await run('delete from public.orders');
    await service!.submitEdits({
      ...orderEdit,
      table: 'customers',
      edits: [{ kind: 'update', rowId: '["3"]', changes: { plan: 'free' } }],
    });
    expect(await countOrders()).toBe('4');
    expect((await run('rollback')).transactionOpen).toBe(false);
    expect(await countOrders()).toBe('4');
  });

  it('reports a commit that PostgreSQL turned into a rollback', async () => {
    const run = (sql: string) =>
      service!.execute({ connectionId: profile!.id, sessionId: 'failed', sql, mode: 'manual' });
    await run('delete from public.orders');
    await expect(run('select nope')).rejects.toThrow(/nope/);
    expect(service!.transactionOpen('failed')).toBe(true);
    await expect(service!.commit('failed')).rejects.toThrow(/rolled it back/);
    expect(service!.transactionOpen('failed')).toBe(false);
    expect(await countOrders()).toBe('4');
  });

  it('commits while a long result is still open', async () => {
    await service!.execute({
      connectionId: profile!.id,
      sessionId: 'long',
      sql: 'select * from generate_series(1, 1000)',
      maxRows: 10,
      mode: 'manual',
    });
    await service!.commit('long');
    expect(service!.transactionOpen('long')).toBe(false);
  });

  it('keeps working while many consoles hold open results', async () => {
    for (let index = 0; index < 10; index++) {
      const page = await service!.execute({
        connectionId: profile!.id,
        sessionId: `open-${index}`,
        sql: '-- page\nselect * from generate_series(1, 1000)',
        maxRows: 10,
      });
      expect(page.results[0]!.resultId).toBeTruthy();
    }
    expect((await service!.catalog()).database).toBe('lattice_test');
    const slow = service!.execute({
      connectionId: profile!.id,
      sessionId: 'slow',
      sql: 'select pg_sleep(30)',
    });
    const stopped = expect(slow).rejects.toThrow(/cancel/i);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await service!.cancel('slow')).toBe(true);
    await stopped;
    for (let index = 0; index < 10; index++) await service!.closeSession(`open-${index}`);
  });

  it('rolls back and frees the connection when a console closes', async () => {
    await service!.execute({
      connectionId: profile!.id,
      sessionId: 'closing',
      sql: 'delete from public.orders',
      mode: 'manual',
    });
    await service!.closeSession('closing');
    expect(await countOrders()).toBe('4');
  });

  it('recovers after the server drops a connection inside a transaction', async () => {
    const run = (sql: string) =>
      service!.execute({ connectionId: profile!.id, sessionId: 'dropped', sql, mode: 'manual' });
    const pid = (await run('select pg_backend_pid()::text')).results[0]!.rows[0]![0];
    await service!.pool.query('select pg_terminate_backend($1)', [pid]);
    await expect(run('select 1')).rejects.toThrow(/rolled back/);
    expect(service!.transactionOpen('dropped')).toBe(false);
    expect((await run('select 1')).results[0]!.rows[0]![0]).toBe('1');
    await service!.rollback('dropped');
  });

  it('cannot be talked out of read-only mode', async () => {
    const readOnly = new PgService({ ...profile!, id: 'ro', readOnly: true }, 'test');
    const run = (sql: string) => readOnly.execute({ connectionId: 'ro', sessionId: 'ro', sql });
    try {
      for (const sql of [
        'delete from public.orders',
        'set default_transaction_read_only = off; delete from public.orders',
        'set transaction read write; delete from public.orders',
        'commit; delete from public.orders',
        "select set_config('default_transaction_read_only', 'off', false)",
        'delete from public.orders',
      ])
        await run(sql).catch(() => undefined);
      expect(await countOrders()).toBe('4');
      expect((await run('select count(*) from public.orders')).transactionOpen).toBe(false);
    } finally {
      await readOnly.dispose();
    }
  });

  it('refuses a save that would change nothing', async () => {
    await expect(
      service!.submitEdits({ ...orderEdit, edits: [{ kind: 'delete', rowId: '["999"]' }] }),
    ).rejects.toThrow(/changed or deleted/);
  });

  it('keeps settings and temporary tables inside their console', async () => {
    const run = (sessionId: string, sql: string) =>
      service!.execute({ connectionId: profile!.id, sessionId, sql });
    await run('own', "set search_path = 'information_schema'; create temp table scratch as select 1 as n");
    const own = await run('own', 'show search_path');
    expect(own.results[0]!.rows[0]![0]).toContain('information_schema');
    expect((await run('own', 'select n from scratch')).results[0]!.rows).toEqual([['1']]);
    const other = await run('other', 'show search_path');
    expect(other.results[0]!.rows[0]![0]).not.toContain('information_schema');

    // A silent reconnect would run the next statement with other settings.
    const pid = (await run('own', 'select pg_backend_pid()::text')).results[0]!.rows[0]![0];
    await service!.pool.query('select pg_terminate_backend($1)', [pid]);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await expect(run('own', 'select 1')).rejects.toThrow(/session settings/);
    expect((await run('own', 'select 1')).results[0]!.rows).toEqual([['1']]);
  });

  it('stops a script between its statements', async () => {
    const run = service!.execute({
      connectionId: profile!.id,
      sessionId: 'stop',
      sql: 'select pg_sleep(30); delete from public.orders',
    });
    const stopped = expect(run).rejects.toThrow(/cancel/);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await service!.cancel('stop');
    await stopped;
    expect(await countOrders()).toBe('4');
  });

  it('refuses to overwrite a value that has changed since it was loaded', async () => {
    const edit = (original: string, next: string) =>
      service!.submitEdits({
        ...orderEdit,
        edits: [{ kind: 'update', rowId: '["1"]', changes: { total: next }, original: { total: original } }],
      });
    await edit('120.50', '121.50');
    await expect(edit('120.50', '1.00')).rejects.toThrow(/changed or deleted/);
    const remove = (total: string) =>
      service!.submitEdits({
        ...orderEdit,
        edits: [{ kind: 'delete', rowId: '["1"]', original: { id: '1', customer_id: '1', total } }],
      });
    await expect(remove('120.50')).rejects.toThrow(/changed or deleted/);
    await edit('121.50', '120.50');
  });

  it('recognizes an unchanged value of any type', async () => {
    await service!.pool.query(`
      drop table if exists public.kinds; drop domain if exists public.flag; drop type if exists public.pair;
      create type public.pair as (a int, b int);
      create domain public.flag as boolean;
      create table public.kinds (id int primary key, code char(6), ip inet, net cidr, ok boolean, mark public.flag,
        at timestamptz, day date, span interval, price money, ratio float8, exact numeric, doc json, docb jsonb,
        raw bytea, tags text[], place point, note text, empty text, missing text, word text, area xml,
        pair public.pair);
      insert into public.kinds values (1, 'ab', '10.0.0.1', '10.0.0.0/8', true, false, '2026-01-02 03:04:05.678901+00',
        '2026-01-02', '1 day 02:03:04', 12.5, 0.1, 1.500, '{"a" :  1}', '{"a":1}', '\\xdeadbeef', '{a,"b c"}',
        '(1,2)', E'line\r\nnext', '', null, 'true', '<a/>', row(null, 1))`);
    const page = { connectionId: profile!.id, schema: 'public', table: 'kinds' };
    const loaded = await service!.tableData(page);
    const original = Object.fromEntries(
      loaded.columns.map((column, index) => [column.name, loaded.rows[0]![index]!]),
    );
    const result = await service!.submitEdits({
      ...page,
      pkColumns: ['id'],
      edits: [{ kind: 'update', rowId: loaded.rowIds[0]!, changes: original, original }],
    });
    expect(result.updated).toBe(1);
    expect((await service!.tableData(page)).rows).toEqual(loaded.rows);
    const deletion = { kind: 'delete' as const, rowId: loaded.rowIds[0]!, original };
    expect((await service!.submitEdits({ ...page, pkColumns: ['id'], edits: [deletion] })).deleted).toBe(1);
  });

  it('never changes several rows through one key', async () => {
    await service!.pool.query(`
      drop table if exists public.parent cascade;
      create table public.parent (id int primary key, name text);
      create table public.child () inherits (public.parent);
      insert into public.parent values (1, 'parent'); insert into public.child values (1, 'child')`);
    await expect(
      service!.submitEdits({ ...orderEdit, table: 'parent', edits: [{ kind: 'delete', rowId: '["1"]' }] }),
    ).rejects.toThrow(/more than one row/);
  });

  it('pages a result set with a server-side cursor', async () => {
    const first = await service!.execute({
      connectionId: profile!.id,
      sessionId: 'cursor',
      sql: 'select generate_series(1, 420) as n',
      mode: 'auto',
      maxRows: 100,
    });
    const result = first.results[0]!;
    expect(result.rows).toHaveLength(100);
    expect(result.truncated).toBe(true);
    expect(result.resultId).toBeDefined();

    const second = await service!.fetchMore({
      connectionId: profile!.id,
      resultId: result.resultId!,
      rows: 100,
    });
    expect(second.rows).toHaveLength(100);
    expect(second.rows[0]?.[0]).toBe('101');
    expect(second.truncated).toBe(true);
    service!.closeResult(result.resultId!);
  });

  it('loads a table page and edits rows through primary keys', async () => {
    const page = await service!.tableData({
      connectionId: profile!.id,
      schema: 'public',
      table: 'customers',
      limit: 2,
      offset: 0,
      orderBy: [{ column: 'id', direction: 'asc' }],
    });
    expect(page.rows).toHaveLength(2);
    expect(page.pkColumns).toEqual(['id']);
    expect(page.editable).toBe(true);
    expect(page.rowIds[0]).toBe(JSON.stringify(['1']));

    const preview = await service!.previewEdits({
      connectionId: profile!.id,
      schema: 'public',
      table: 'customers',
      pkColumns: ['id'],
      edits: [{ kind: 'update', rowId: page.rowIds[0]!, changes: { plan: 'team' } }],
    });
    expect(preview.statements[0]!.sql).toContain('update "public"."customers" set "plan" = $1');

    const result = await service!.submitEdits({
      connectionId: profile!.id,
      schema: 'public',
      table: 'customers',
      pkColumns: ['id'],
      edits: [
        { kind: 'update', rowId: page.rowIds[0]!, changes: { plan: 'team' } },
        {
          kind: 'insert',
          values: { id: '9', email: 'new@example.com', plan: 'free' },
        },
        { kind: 'delete', rowId: JSON.stringify(['9']) },
      ],
    });
    expect(result).toMatchObject({ updated: 1, inserted: 1, deleted: 1 });

    const verify = await service!.pool.query('select id, plan from public.customers order by id');
    expect(verify.rows).toContainEqual({ id: '1', plan: 'team' });
    expect(verify.rows.some((row) => row.id === '2')).toBe(true);
    expect(verify.rows.some((row) => row.id === '9')).toBe(false);
  });

  it('generates DDL and a view definition', async () => {
    const table = await service!.ddl('public', 'customers');
    expect(table.sql).toContain('create table "public"."customers"');
    expect(table.sql.toLowerCase()).toContain('primary key');
    const view = await service!.ddl('public', 'customer_plans');
    expect(view.sql.toLowerCase()).toContain('select');
  });
});
