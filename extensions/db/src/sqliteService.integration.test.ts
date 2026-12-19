import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import type { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PendingEdit } from '@lattice/protocol';
import type { SqliteService } from './sqliteService';

const load = createRequire(import.meta.url);
const dir = mkdtempSync(join(tmpdir(), 'lattice-sqlite-'));
const file = join(dir, 'test.db');
const main = { connectionId: 'sqlite', schema: 'main' };

/** The service starts a bundled process, so the test builds both the way the extension does. */
function build(): typeof SqliteService {
  const root = resolve(import.meta.dirname, '../../..');
  const bundle = join(dir, 'dist', 'sqliteService.js');
  const script = join(root, 'tools/build-host.mjs');
  execFileSync(process.execPath, [script, join(import.meta.dirname, 'sqliteService.ts'), bundle], {
    stdio: 'pipe',
  });
  return (load(bundle) as { SqliteService: typeof SqliteService }).SqliteService;
}

describe.skipIf(!isBuiltin('node:sqlite'))('SqliteService', () => {
  let Service: typeof SqliteService;
  let service: SqliteService;
  /** Another program that uses the same file. */
  let other: DatabaseSync;

  const open = (path = file, readOnly = false) =>
    new Service({
      id: 'sqlite',
      kind: 'sqlite',
      name: 'test',
      host: '',
      port: 0,
      file: path,
      readOnly,
      createdAt: 1,
      updatedAt: 1,
    });
  const run = (sql: string, mode: 'auto' | 'manual' = 'auto', maxRows?: number) =>
    service.execute({ connectionId: 'sqlite', sessionId: 'console', sql, mode, maxRows });
  const submit = (table: string, edits: PendingEdit[]) =>
    service.submitEdits({ ...main, table, pkColumns: [], edits });
  const read = (table: string) => service.tableData({ ...main, table });
  const query = (sql: string) => other.prepare(sql).all() as Record<string, unknown>[];

  beforeAll(() => {
    Service = build();
  });
  beforeEach(() => {
    const { DatabaseSync } = load('node:sqlite') as typeof import('node:sqlite');
    new DatabaseSync(file).close();
    other = new DatabaseSync(file);
    service = open();
  });
  afterEach(async () => {
    await service.dispose();
    other.close();
    for (const name of readdirSync(dir)) if (name !== 'dist') rmSync(join(dir, name));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('shows every value exactly and keeps its type when it is edited', async () => {
    other.exec(`create table t (v);
      insert into t values (9223372036854775807), (1.0), (0.1), ('5'), (x'00ff'), ('a' || char(0) || 'b'), (null);`);
    const { rows, rowIds } = await read('t');
    const shown = ['9223372036854775807', '1.0', '0.1', '5', "x'00ff'", 'a\0b', null];
    expect(rows.map(([value]) => value)).toEqual(shown);

    const next = ['-9223372036854775808', '2.0', '0.30000000000000004', '6', "x'01'", 'c\0d', '7'];
    await submit(
      't',
      next.map((v, index) => ({
        kind: 'update',
        rowId: rowIds[index]!,
        changes: { v },
        original: { v: shown[index]! },
      })),
    );
    expect(query('select typeof(v) as type from t').map((row) => row.type)).toEqual([
      'integer',
      'real',
      'real',
      'text',
      'blob',
      'text',
      'integer',
    ]);
    expect((await read('t')).rows.map(([value]) => value)).toEqual(next);
  });

  it('refuses values that would be stored changed', async () => {
    other.exec(`create table t (id integer primary key, n numeric, t text);
      insert into t values (1, 1, cast(x'61ff62' as text));`);
    const { rows, rowIds } = await read('t');
    expect(rows[0]![2]).toBe("cast(x'61ff62' as text)");
    const edit = (changes: Record<string, string>, original: Record<string, string>) =>
      submit('t', [{ kind: 'update', rowId: rowIds[0]!, changes, original }]);
    await expect(edit({ n: '12345678901234567890' }, { n: '1' })).rejects.toThrow('Nothing was saved');
    await expect(edit({ t: 'ab' }, { t: rows[0]![2]! })).rejects.toThrow('Nothing was saved');
    expect(query('select n, hex(t) as t from t')).toEqual([{ n: 1, t: '61FF62' }]);
  });

  it('saves all edits or none, and never touches a row that changed', async () => {
    other.exec(`create table keyless (a, b);
      insert into keyless values ('x', 1), ('y', 2);
      create table keyed (id primary key, name unique on conflict replace) without rowid;
      insert into keyed values (1, 'one'), ('1', 'text');`);
    const keyless = await read('keyless');
    const keyed = await read('keyed');
    const before = () => [query('select * from keyless'), query('select * from keyed')];

    // The rowid of the deleted row goes to another one.
    other.exec("delete from keyless where a = 'y'; insert into keyless values ('z', 2)");
    let expected = before();
    await expect(
      submit('keyless', [
        { kind: 'update', rowId: keyless.rowIds[0]!, changes: { a: 'saved' }, original: { a: 'x' } },
        { kind: 'delete', rowId: keyless.rowIds[1]! },
      ]),
    ).rejects.toThrow('A row was changed or deleted');
    expect(before()).toEqual(expected);

    // The table would delete the other row to make room for this one.
    const rename = (name: string, original: string): PendingEdit[] => [
      { kind: 'update', rowId: keyed.rowIds[0]!, changes: { name }, original: { name: original } },
    ];
    await expect(
      submit('keyed', [{ kind: 'delete', rowId: keyed.rowIds[0]!, original: { id: '1', name: 'old' } }]),
    ).rejects.toThrow('A row was changed or deleted');
    await expect(submit('keyed', rename('text', 'one'))).rejects.toThrow('UNIQUE');
    await expect(submit('keyed', rename('new', 'old'))).rejects.toThrow('A row was changed or deleted');
    expect(before()).toEqual(expected);

    await submit('keyed', rename('new', 'one'));
    expected = before();
    expect(expected[1]).toEqual([
      { id: 1, name: 'new' },
      { id: '1', name: 'text' },
    ]);
  });

  it('keeps a transaction open until the user ends it', async () => {
    other.exec('create table t (a)');
    expect((await run('insert into t values (1)', 'manual')).transactionOpen).toBe(true);
    await expect(run('insert into t values (2); select nothing')).rejects.toMatchObject({
      results: [{ rowCount: 1 }],
    });
    expect(service.transactionOpen('console')).toBe(true);
    expect(query('select * from t')).toEqual([]);
    await service.commit('console');
    expect(query('select a from t')).toEqual([{ a: 1 }, { a: 2 }]);

    await run('begin; delete from t');
    await service.closeSession('console');
    expect(query('select a from t')).toHaveLength(2);

    // Another program that reads the file makes the commit fail, not the transaction.
    await run('delete from t', 'manual');
    other.exec('begin; select * from t');
    const reading = other.prepare('select * from t').iterate();
    reading.next();
    await expect(service.commit('console')).rejects.toThrow();
    expect(service.transactionOpen('console')).toBe(true);
    reading.return?.();
    other.exec('commit');
    await service.commit('console');
    expect(query('select a from t')).toEqual([]);
  }, 20_000);

  it('stops a running statement, rolls its transaction back and says so', async () => {
    other.exec('create table t (a)');
    await run('insert into t values (1)', 'manual');
    const endless = run(
      'with recursive c(x) as (select 1 union all select x + 1 from c) select count(*) from c',
      'manual',
    );
    const failure = expect(endless).rejects.toThrow('The open transaction was rolled back');
    await new Promise((done) => setTimeout(done, 200));
    expect(await service.cancel('console')).toBe(true);
    await failure;
    expect(service.transactionOpen('console')).toBe(false);
    other.exec('insert into t values (2)');
    expect((await run('select a from t')).results[0]!.rows).toEqual([['2']]);
  });

  it('reads a large result in pages without gaps', async () => {
    const numbers =
      'with recursive c(x) as (select 1 union all select x + 1 from c limit 30000) select x from c';
    const { results } = await run(numbers, 'auto', 12_000);
    let page = results[0]!;
    const rows = [...page.rows];
    while (page.resultId) {
      page = await service.fetchMore({ connectionId: 'sqlite', resultId: page.resultId, rows: 12_000 });
      rows.push(...page.rows);
    }
    expect(rows.map(([x]) => Number(x))).toEqual(Array.from({ length: 30_000 }, (_, index) => index + 1));
  });

  it('never creates a database or opens another kind of file', async () => {
    const missing = join(dir, 'missing.db');
    await expect(open(missing).connect()).rejects.toThrow('There is no file');
    await expect(run(`attach '${missing}' as typo`)).rejects.toThrow('There is no file');
    expect(existsSync(missing)).toBe(false);
    await expect(open(dir).connect()).rejects.toThrow('is not a file');
    const text = join(dir, 'notes.txt');
    writeFileSync(text, 'hello');
    await expect(open(text).connect()).rejects.toThrow('is not a SQLite database');
  });

  it('writes nothing through a read-only connection', async () => {
    other.exec('create table t (a); insert into t values (1)');
    const { DatabaseSync } = load('node:sqlite') as typeof import('node:sqlite');
    const second = join(dir, 'second.db');
    const attached = new DatabaseSync(second);
    attached.exec('create table s (a)');
    attached.close();
    service = open(file, true);
    const copy = join(dir, 'copy.db');
    for (const sql of [
      'delete from t',
      'pragma user_version = 5',
      `attach '${second}' as s; insert into s.s values (1)`,
      `/* copy */ vacuum into '${copy}'`,
    ]) {
      await expect(run(sql)).rejects.toThrow(/read-?only/);
    }
    await expect(submit('t', [{ kind: 'insert', values: { a: '2' } }])).rejects.toThrow('read-only');
    expect(existsSync(copy)).toBe(false);
    expect((await read('t')).rows).toEqual([['1']]);
  });
});
