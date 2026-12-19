import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbInitPayload, SavedTab, TableDataResult } from '@lattice/protocol';
import { connectionTarget } from '@lattice/protocol';

type Handler = (params: never) => unknown;

const host = vi.hoisted(() => ({
  handlers: new Map<string, (params: never) => unknown>(),
  calls: [] as { method: string; params: Record<string, unknown> }[],
}));

vi.mock('@lattice/ui/core', () => ({
  bridge: {
    async request(method: string, params: Record<string, unknown>) {
      host.calls.push({ method, params });
      const handler = host.handlers.get(method);
      if (!handler) throw new Error(`No answer for ${method}`);
      return handler(params as never);
    },
  },
  errorDetail: (error: Error) => error.message,
}));

const { useDb } = await import('./index');
const { toSession } = await import('./session');
const { findTab } = await import('./core');

const initial = useDb.getState();
const store = () => useDb.getState();
const answer = (method: string, handler: Handler) => host.handlers.set(`db/${method}`, handler);
const calls = (method: string) => host.calls.filter((call) => call.method === `db/${method}`);
const last = (method: string) => calls(method).at(-1)!.params;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function connection(id: string, kind: 'postgres' | 'redis') {
  const profile = { id, kind, name: id, host: 'localhost', port: 1, createdAt: 0, updatedAt: 0 };
  return { profile, hasPassword: false };
}

function rows(...names: string[]): TableDataResult {
  return {
    columns: [
      { name: 'id', dataType: 'integer' },
      { name: 'name', dataType: 'text' },
    ],
    rows: names.map((name, index) => [String(index + 1), name]),
    rowIds: names.map((_, index) => `["${index + 1}"]`),
    pkColumns: ['id'],
    rowCount: names.length,
    offset: 0,
    limit: 500,
    editable: true,
  } as unknown as TableDataResult;
}

async function start(
  tabs: SavedTab[] = [],
  connections = [connection('pg', 'postgres'), connection('other', 'postgres'), connection('redis', 'redis')],
) {
  const payload = {
    connections,
    groups: [],
    saved: [],
    config: initial.config,
    session: { tabs, activeTabId: tabs[0]?.id ?? null, closed: [] },
  } as unknown as DbInitPayload;
  store().init(payload);
  await settle();
}

async function openUsers() {
  store().openTable('pg', 'public', 'users');
  await settle();
  return store().activeTabId!;
}

const table = (id: string) => findTab(useDb.getState, id, 'table')!;
const redis = (id: string) => findTab(useDb.getState, id, 'redis')!;

beforeEach(() => {
  useDb.setState(initial, true);
  host.calls.length = 0;
  host.handlers.clear();
  answer('connect', ({ id }: { id: string }) => ({
    state: { id, connected: true },
    target: connectionTarget(store().connections.find(({ profile }) => profile.id === id)!.profile),
  }));
  answer('tableData', () => rows('ada', 'grace'));
  answer('closeSession', () => ({ ok: true }));
  answer('redisScan', () => ({ cursor: '0', done: true, keys: [{ key: 'note', type: 'string', ttl: -1 }] }));
});

describe('pending row changes', () => {
  it('stay when the user declines to discard them', async () => {
    await start();
    const id = await openUsers();
    store().setCell(id, 'row:["1"]', 'name', 'Ada L.');
    answer('confirm', () => false);
    await store().sortTable(id, 'name');
    await store().reloadTable(id);
    await store().changeTable(id, { offset: 500 });
    expect(calls('tableData')).toHaveLength(1);
    expect(table(id).edits).toEqual({ '["1"]': { name: { value: 'Ada L.', original: 'ada' } } });
    expect(await store().closeTab(id)).toBe(false);
    expect(table(id).orderBy).toBeUndefined();
  });

  it('are sent with the values the user saw', async () => {
    await start();
    const id = await openUsers();
    store().setCell(id, 'row:["1"]', 'name', 'x');
    store().setCell(id, 'row:["1"]', 'name', null);
    store().deleteRow(id, 'row:["2"]');
    answer('submitEdits', () => ({ updated: 1, inserted: 0, deleted: 1 }));
    await store().submitEdits(id, true);
    expect(last('submitEdits').edits).toEqual([
      { kind: 'delete', rowId: '["2"]', original: { id: '2', name: 'grace' } },
      { kind: 'update', rowId: '["1"]', changes: { name: null }, original: { name: 'ada' } },
    ]);
    expect(table(id)).toMatchObject({ edits: {}, deletes: {}, saving: false });
  });

  it('stay after a cancelled or failed submit', async () => {
    await start();
    const id = await openUsers();
    store().deleteRow(id, 'row:["2"]');
    await store().submitEdits(id);
    expect(store().reviewing).toBe(id);
    store().closeReview();
    answer('submitEdits', () => {
      throw new Error('constraint');
    });
    await store().submitEdits(id, true);
    expect(Object.keys(table(id).deletes)).toEqual(['["2"]']);
  });

  it('never reach another database through the same connection', async () => {
    await start();
    const id = await openUsers();
    store().deleteRow(id, 'row:["2"]');
    const { profile } = connection('pg', 'postgres');
    store().openDialog(profile);
    store().setDialog({ profile: { ...profile, database: 'production' } });
    answer('confirm', () => false);
    await store().saveDialog(true);
    expect(calls('saveConnection')).toHaveLength(0);

    answer('confirm', () => true);
    answer('saveConnection', (params: { profile: typeof profile }) => ({
      connections: [{ profile: params.profile, hasPassword: false }],
      connected: false,
    }));
    await store().saveDialog(false);
    expect(table(id)).toMatchObject({ data: null, deletes: {} });
  });

  it('never reach a database that another window gave the connection', async () => {
    await start();
    const id = await openUsers();
    store().setCell(id, 'row:["1"]', 'name', 'Ada L.');
    const { tabs } = toSession(store());
    const { profile } = connection('pg', 'postgres');
    const moved = { profile: { ...profile, database: 'production' }, hasPassword: false };

    // While this window is open, and while it was closed.
    useDb.setState({ states: {} });
    answer('connect', () => ({
      state: { id: 'pg', connected: true },
      target: connectionTarget(moved.profile as never),
    }));
    answer('listConnections', () => [moved]);
    await store().connect('pg');
    expect(table(id).edits).toEqual({});

    useDb.setState(initial, true);
    await start(tabs, [moved]);
    expect(table(id).edits).toEqual({});
  });

  it('survive a closed window', async () => {
    await start();
    const id = await openUsers();
    store().setCell(id, 'row:["1"]', 'name', 'Ada L.');
    store().openConsole('select 1', 'pg');
    const { tabs } = toSession(store());

    useDb.setState(initial, true);
    await start(JSON.parse(JSON.stringify(tabs)) as SavedTab[]);
    expect(table(id).data?.rows).toHaveLength(2);
    expect(table(id).edits).toEqual({ '["1"]': { name: { value: 'Ada L.', original: 'ada' } } });
    expect(store().tabs[1]).toMatchObject({ kind: 'console', sql: 'select 1' });
  });
});

describe('tables', () => {
  it('ignore an answer that a newer one has overtaken', async () => {
    await start();
    const id = await openUsers();
    const slow = deferred<TableDataResult>();
    answer('tableData', () => slow.promise);
    const first = store().sortTable(id, 'name');
    await settle();
    answer('tableData', () => rows('new'));
    await store().sortTable(id, 'id');
    slow.resolve(rows('old'));
    await first;
    expect(table(id).data?.rows).toEqual([['1', 'new']]);
    expect(table(id).orderBy).toEqual([{ column: 'id', direction: 'asc' }]);
  });

  it('open on the connection they were asked for', async () => {
    await start();
    await openUsers();
    store().openTable('other', 'public', 'users');
    await settle();
    expect(last('tableData').connectionId).toBe('other');
    expect(store().activeId).toBe('other');
    store().activateTab(store().tabs[0]!.id);
    expect(store().activeId).toBe('pg');
  });
});

describe('consoles', () => {
  const run = async () => {
    await start();
    store().openConsole('select 1', 'pg');
    const id = store().activeTabId!;
    answer('execute', () => ({
      results: [{ rows: [['1']], columns: [], rowCount: 1, truncated: true, resultId: 'r', notices: [] }],
      transactionOpen: true,
    }));
    await store().runConsole(id);
    return id;
  };

  it('stay in front when another connection opens late', async () => {
    await start();
    store().openConsole('select', 'pg');
    const id = store().activeTabId!;
    const slow = deferred<unknown>();
    answer('connect', () => slow.promise);
    const selecting = store().selectConnection('other');
    store().setSql(id, 'select 1');
    slow.resolve({ state: { id: 'other', connected: true } });
    await selecting;
    expect(store()).toMatchObject({ activeTabId: id, activeId: 'pg' });
  });

  it('never open on another connection without asking', async () => {
    await start();
    const closed = { kind: 'console', id: 'old', title: 'Old', connectionId: 'gone', sql: 'x', mode: 'auto' };
    useDb.setState({ closed: [closed as SavedTab] });
    answer('confirm', () => false);
    await store().reopenTab();
    expect([store().tabs, store().closed]).toEqual([[], [closed]]);
  });

  it('ask before a transaction is lost', async () => {
    const id = await run();
    answer('confirm', () => false);
    expect(await store().closeTab(id)).toBe(false);
    await store().disconnect('pg');
    expect(calls('closeSession')).toHaveLength(0);
    expect(calls('disconnect')).toHaveLength(0);
    expect(calls('confirm')).toHaveLength(2);
  });
});

describe('Redis keys', () => {
  const openNote = async () => {
    answer('redisValue', ({ key }: { key: string }) => ({
      key,
      type: 'string',
      ttl: -1,
      data: { kind: 'string', value: 'one' },
    }));
    await start();
    await store().openRedis('redis');
    const id = store().activeTabId!;
    await store().redisSelectKey(id, 'note');
    store().setRedisDraft(id, 'two');
    return id;
  };

  it('keep unsaved text when the expiry or the filter changes', async () => {
    const id = await openNote();
    answer('redisSetTtl', () => ({ ok: true }));
    await store().redisSetTtl(id, 60);
    await store().redisLoad(id, true);
    expect(redis(id)).toMatchObject({ selectedKey: 'note', draft: { text: 'two', original: 'one' } });
  });

  it('ask before unsaved text is lost', async () => {
    const id = await openNote();
    answer('confirm', () => false);
    await store().redisSelectKey(id, 'other');
    await store().openRedis('redis', 3);
    expect(await store().closeTab(id)).toBe(false);
    expect(redis(id)).toMatchObject({ selectedKey: 'note', db: 0, draft: { text: 'two' } });
  });

  it('are saved against the text the user saw, in their own database', async () => {
    const id = await openNote();
    answer('redisSaveValue', () => ({ ok: true }));
    await store().redisSave(id);
    expect(last('redisSaveValue')).toMatchObject({ db: 0, key: 'note', value: 'two', expected: 'one' });
    expect(redis(id).draft).toBeNull();
  });
});
