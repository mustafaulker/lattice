import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConnectionProfile } from '@lattice/protocol';
import { RedisService } from './redisService';

// A server that already runs locally can stand in for the container.
const localPort = Number(process.env.LATTICE_REDIS_PORT ?? 0);
const enabled = localPort > 0 || (process.env.LATTICE_INTEGRATION === '1' && dockerAvailable());
const MARKER = 'lattice:test-data';
const container = `lattice-redis-${Date.now()}`;
let service: RedisService | undefined;
let profile: ConnectionProfile | undefined;

function dockerAvailable(): boolean {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function startRedis(): Promise<number> {
  execFileSync(
    'docker',
    [
      'run',
      '-d',
      '--rm',
      '--name',
      container,
      '-p',
      '127.0.0.1::6379',
      'redis:8-alpine',
      'redis-server',
      '--requirepass',
      'test',
    ],
    { stdio: 'pipe' },
  );
  const output = execFileSync('docker', ['port', container, '6379/tcp'], { encoding: 'utf8' }).trim();
  const port = Number(output.split(':').pop());
  if (!Number.isInteger(port) || port <= 0) throw new Error(`Could not read the Redis port: ${output}`);
  return port;
}

async function waitForConnect(current: RedisService): Promise<void> {
  const deadline = Date.now() + 30_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      await current.connect();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

describe.skipIf(!enabled)('RedisService against a real Redis container', () => {
  beforeAll(async () => {
    const port = localPort || (await startRedis());
    profile = {
      id: 'redis-integration',
      kind: 'redis',
      name: 'redis integration',
      host: '127.0.0.1',
      port,
      redisDatabase: 0,
      ssl: 'disable',
      createdAt: 1,
      updatedAt: 1,
    };
    service = new RedisService(profile, 'test');
    await waitForConnect(service);
    // Never empty a local server that holds anything but the data of an earlier run.
    const { value: marker } = await service.command(['GET', MARKER]);
    const { value: keyspace } = await service.command(['INFO', 'keyspace']);
    if (!marker && /db\d+:/.test(String(keyspace))) throw new Error('This Redis server is not empty.');
    await service.command(['FLUSHALL']);
    await service.command(['SET', MARKER, '1']);
  }, 60_000);

  afterAll(async () => {
    await service?.dispose();
    try {
      execFileSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
    } catch {
      // Container may already be gone.
    }
  });

  it('runs raw commands and reports reply types', async () => {
    const set = await service!.command(['SET', 'greeting', 'hello']);
    expect(set.value).toBe('OK');
    const get = await service!.command(['GET', 'greeting']);
    expect(get).toMatchObject({ type: 'string', value: 'hello' });
  });

  it('reads a hash with its size', async () => {
    await service!.command(['HSET', 'user:1042', 'name', 'Ada Lovelace', 'plan', 'pro']);
    const value = await service!.value(0, 'user:1042');
    expect(value.data).toEqual({
      kind: 'hash',
      entries: [
        ['name', 'Ada Lovelace'],
        ['plan', 'pro'],
      ],
    });
    expect(value.memoryBytes).toBeGreaterThan(0);
  });

  it('changes and removes an expiry', async () => {
    await service!.command(['SET', 'session:9f3a', 'token']);
    await service!.setTtl(0, 'session:9f3a', 60);
    expect((await service!.value(0, 'session:9f3a')).ttl).toBeGreaterThan(0);
    await service!.setTtl(0, 'session:9f3a', 0);
    expect((await service!.value(0, 'session:9f3a')).ttl).toBe(-1);
    await expect(service!.setTtl(0, 'missing', 60)).rejects.toThrow(/no longer exists/);
  });

  it('scans keys and lists logical databases', async () => {
    const scan = await service!.scan({
      connectionId: profile!.id,
      db: 0,
      cursor: '0',
      match: '*',
      count: 100,
    });
    expect(scan.keys.map((key) => key.key)).toEqual(
      expect.arrayContaining(['greeting', 'user:1042', 'session:9f3a']),
    );
    expect(scan.done).toBe(true);
    const databases = await service!.databases();
    expect(databases[0]?.index).toBe(0);
    expect(databases[0]?.keys).toBeGreaterThanOrEqual(3);
  });

  it('renames and copies without overwriting another key', async () => {
    await service!.command(['MSET', 'keep:a', 'a', 'keep:b', 'b']);
    await expect(service!.rename(0, 'keep:a', 'keep:b')).rejects.toThrow(/already exists/);
    expect((await service!.value(0, 'keep:b')).data).toEqual({ kind: 'string', value: 'b' });
    await service!.rename(0, 'keep:a', 'keep:c');
    expect((await service!.value(0, 'keep:a')).type).toBe('none');
    expect(await service!.duplicate(0, 'keep:c')).toBe('keep:c:copy');
    expect(await service!.duplicate(0, 'keep:c')).toBe('keep:c:copy-2');
    await service!.delete(0, 'keep:b');
    await expect(service!.delete(0, 'keep:b')).rejects.toThrow(/no longer exists/);
  });

  it('writes to the database a request names', async () => {
    await service!.command(['SET', 'where', 'zero'], 0);
    await service!.command(['SET', 'where', 'five'], 5);
    expect((await service!.value(0, 'where')).data).toEqual({ kind: 'string', value: 'zero' });
    await service!.saveString(5, 'where', 'changed', 'five');
    await service!.delete(0, 'where');
    expect((await service!.value(5, 'where')).data).toEqual({ kind: 'string', value: 'changed' });
    // More databases than connections stay open.
    for (const db of [1, 2, 3, 4, 5, 6]) expect((await service!.value(db, 'nothing')).type).toBe('none');
    await service!.delete(5, 'where');
  });

  it('refuses edits that would overwrite what the user has not seen', async () => {
    const run = (command: string) => service!.command(command.split(' '));
    const read = async (key: string) => (await service!.value(0, key)).data;
    await run('HSET h f one');
    await expect(service!.edit(0, { op: 'hashAdd', key: 'h', field: 'f', value: 'x' })).rejects.toThrow(
      /already exists/,
    );
    await run('HEXPIRE h 100 FIELDS 1 f');
    await service!.edit(0, { op: 'hashSet', key: 'h', field: 'f', value: 'two', expected: 'one' });
    expect((await run('HTTL h FIELDS 1 f')).value).toEqual([100]);
    await expect(
      service!.edit(0, { op: 'hashSet', key: 'h', field: 'f', value: 'three', expected: 'one' }),
    ).rejects.toThrow(/has changed/);
    expect(await read('h')).toEqual({ kind: 'hash', entries: [['f', 'two']] });

    await run('SADD s a');
    await run('EXPIRE s 100');
    await service!.edit(0, { op: 'setReplace', key: 's', member: 'a', next: 'b' });
    expect((await service!.value(0, 's')).ttl).toBeGreaterThan(0);
    await run('SADD s c');
    await expect(service!.edit(0, { op: 'setReplace', key: 's', member: 'b', next: 'c' })).rejects.toThrow(
      /already exists/,
    );
    await expect(service!.edit(0, { op: 'setReplace', key: 's', member: 'gone', next: 'd' })).rejects.toThrow(
      /has changed/,
    );
    expect((await run('SCARD s')).value).toBe(2);

    await run('ZADD z 1.1 m');
    await expect(service!.edit(0, { op: 'zsetAdd', key: 'z', member: 'm', score: 9 })).rejects.toThrow(
      /already exists/,
    );
    await service!.edit(0, { op: 'zsetSet', key: 'z', member: 'm', score: 2.5, expected: '1.1' });
    await expect(
      service!.edit(0, { op: 'zsetSet', key: 'z', member: 'm', score: 3, expected: '1.1' }),
    ).rejects.toThrow(/has changed/);
    expect(await read('z')).toEqual({ kind: 'zset', values: [{ value: 'm', score: '2.5' }] });
  });

  it('refuses a list edit when the slot holds another value', async () => {
    await service!.command(['DEL', 'jobs']);
    await service!.command(['RPUSH', 'jobs', 'job1', 'job2', 'job3']);
    await service!.command(['LPOP', 'jobs']);
    await expect(
      service!.edit(0, { op: 'listRemove', key: 'jobs', index: 0, expected: 'job1' }),
    ).rejects.toThrow(/has changed/);
    await service!.edit(0, { op: 'listSet', key: 'jobs', index: 1, value: 'job3b', expected: 'job3' });
    await service!.edit(0, { op: 'listRemove', key: 'jobs', index: 0, expected: 'job2' });
    expect((await service!.value(0, 'jobs')).data).toEqual({ kind: 'list', values: ['job3b'] });
  });

  it('saves only over the text the user saw, and keeps the expiry', async () => {
    await service!.command(['SET', 'note', 'one', 'EX', '100']);
    await service!.saveString(0, 'note', 'two', 'one');
    const saved = await service!.value(0, 'note');
    expect(saved.data).toEqual({ kind: 'string', value: 'two' });
    expect(saved.ttl).toBeGreaterThan(90);
    await expect(service!.saveString(0, 'note', 'three', 'one')).rejects.toThrow(/has changed/);
    await expect(service!.saveString(0, 'jobs', 'three', 'one')).rejects.toThrow(/has changed/);
    expect((await service!.value(0, 'note')).data).toEqual({ kind: 'string', value: 'two' });
  });

  it('marks values that are not text', async () => {
    await service!.command(['EVAL', "return redis.call('SET', KEYS[1], '\\255\\254A')", '1', 'bytes']);
    expect((await service!.value(0, 'bytes')).binary).toBe(true);
    expect((await service!.value(0, 'note')).binary).toBeUndefined();
  });

  it('keeps console commands away from the key browser', async () => {
    expect((await service!.command(['SELECT', '1'])).db).toBe(1);
    expect((await service!.command(['MULTI'], 1)).db).toBe(1);
    expect((await service!.command(['SELECT', '2'], 1)).db).toBe(1);
    expect((await service!.value(0, 'note')).data).toEqual({ kind: 'string', value: 'two' });
    expect((await service!.command(['EXEC'], 1)).db).toBe(2);
    await expect(service!.command(['SUBSCRIBE', 'news'])).rejects.toThrow(/not supported/);
  });

  it('does not run a queued command at once after the connection dropped', async () => {
    const id = String((await service!.command(['CLIENT', 'ID'])).value);
    await service!.command(['MULTI']);
    const other = new RedisService({ ...profile!, id: 'other' }, 'test');
    await other.command(['CLIENT', 'KILL', 'ID', id]);
    await other.dispose();
    await new Promise((resolve) => setTimeout(resolve, 200));
    await expect(service!.command(['SET', 'note', 'lost'])).rejects.toThrow(/MULTI was discarded/);
    expect((await service!.value(0, 'note')).data).toEqual({ kind: 'string', value: 'two' });
    expect((await service!.command(['GET', 'note'])).value).toBe('two');
  });

  it('blocks commands that change data or the server on a read-only connection', async () => {
    const readOnly = new RedisService({ ...profile!, id: 'ro', readOnly: true }, 'test');
    await readOnly.connect();
    try {
      for (const command of [
        'SHUTDOWN NOSAVE',
        'CLIENT KILL TYPE normal',
        'CONFIG SET maxmemory 1',
        'set a 1',
      ])
        await expect(readOnly.command(command.split(' ')), command).rejects.toThrow(/read-only/);
      await expect(readOnly.delete(0, 'note')).rejects.toThrow(/read-only/);
      expect((await readOnly.command(['CONFIG', 'GET', 'databases'])).type).not.toBe('null');
      expect((await readOnly.command(['GET', 'note'])).value).toBe('two');
    } finally {
      await readOnly.dispose();
    }
  });

  it('opens a new connection after the old one ended', async () => {
    await service!.command(['CLIENT', 'KILL', 'TYPE', 'normal', 'SKIPME', 'no']).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect((await service!.value(0, 'note')).data).toEqual({ kind: 'string', value: 'two' });
  });
});
