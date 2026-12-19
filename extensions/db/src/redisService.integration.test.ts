import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConnectionProfile } from '@lattice/protocol';
import { RedisService } from './redisService';

// A server that already runs locally can stand in for the container.
const localPort = Number(process.env.LATTICE_REDIS_PORT ?? 0);
const enabled = localPort > 0 || (process.env.LATTICE_INTEGRATION === '1' && dockerAvailable());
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
    await service.command(['FLUSHDB']);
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

  it('stores and reads a hash value', async () => {
    await service!.saveValue('user:1042', {
      kind: 'hash',
      entries: [
        ['name', 'Ada Lovelace'],
        ['plan', 'pro'],
      ],
    });
    const value = await service!.value('user:1042');
    expect(value.type).toBe('hash');
    expect(value.data).toEqual({
      kind: 'hash',
      entries: [
        ['name', 'Ada Lovelace'],
        ['plan', 'pro'],
      ],
    });
    expect(value.memoryBytes).toBeGreaterThan(0);
  });

  it('stores a string with a TTL and updates the expiry', async () => {
    await service!.saveValue('session:9f3a', { kind: 'string', value: 'token' }, 60);
    const value = await service!.value('session:9f3a');
    expect(value.data).toEqual({ kind: 'string', value: 'token' });
    expect(value.ttl).toBeGreaterThan(0);

    await service!.setTtl('session:9f3a', 0);
    const persisted = await service!.value('session:9f3a');
    expect(persisted.ttl).toBe(-1);
  });

  it('scans keys and lists logical databases', async () => {
    const scan = await service!.scan({ connectionId: profile!.id, cursor: '0', match: '*', count: 100 });
    expect(scan.keys.map((key) => key.key)).toEqual(
      expect.arrayContaining(['greeting', 'user:1042', 'session:9f3a']),
    );
    expect(scan.done).toBe(true);

    const databases = await service!.databases();
    expect(databases[0]?.index).toBe(0);
    expect(databases[0]?.keys).toBeGreaterThanOrEqual(3);
  });

  it('refuses to rename over an existing key', async () => {
    await service!.createString('keep:a', 'a');
    await service!.createString('keep:b', 'b');
    await expect(service!.rename('keep:a', 'keep:b')).rejects.toThrow(/already exists/i);
    expect((await service!.value('keep:b')).type).toBe('string');
    await service!.delete('keep:a');
    await service!.delete('keep:b');
  });

  it('renames and deletes keys, and switches databases', async () => {
    await service!.rename('greeting', 'greeting:old');
    expect((await service!.value('greeting')).type).toBe('none');
    expect((await service!.value('greeting:old')).type).toBe('string');

    await service!.delete('greeting:old');
    expect((await service!.value('greeting:old')).type).toBe('none');

    const db1 = await service!.selectDatabase(1);
    expect(db1.some((db) => db.index === 1 && db.current)).toBe(true);
    await service!.selectDatabase(0);
  });

  it('stores list and sorted-set values', async () => {
    await service!.saveValue('queue:jobs', { kind: 'list', values: ['a', 'b', 'c'] });
    const list = await service!.value('queue:jobs');
    expect(list.data).toEqual({ kind: 'list', values: ['a', 'b', 'c'] });

    await service!.saveValue('metrics:hits', {
      kind: 'zset',
      values: [
        { value: 'home', score: '10' },
        { value: 'pricing', score: '4' },
      ],
    });
    const zset = await service!.value('metrics:hits');
    expect(zset.data).toEqual({
      kind: 'zset',
      values: [
        { value: 'pricing', score: '4' },
        { value: 'home', score: '10' },
      ],
    });
  });

  it('refuses a list edit when the slot holds another value', async () => {
    await service!.command(['DEL', 'jobs']);
    await service!.command(['RPUSH', 'jobs', 'job1', 'job2', 'job3']);
    await service!.command(['LPOP', 'jobs']);
    await expect(
      service!.edit({ op: 'listRemove', key: 'jobs', index: 0, expected: 'job1' }),
    ).rejects.toThrow(/has changed/);
    await service!.edit({ op: 'listSet', key: 'jobs', index: 1, value: 'job3b', expected: 'job3' });
    await service!.edit({ op: 'listRemove', key: 'jobs', index: 0, expected: 'job2' });
    expect((await service!.value('jobs')).data).toEqual({ kind: 'list', values: ['job3b'] });
  });

  it('saves only over the value the user saw, and keeps the expiry', async () => {
    await service!.command(['SET', 'note', 'one', 'EX', '100']);
    const seen = (await service!.value('note')).data;
    await service!.saveValue('note', { kind: 'string', value: 'two' }, undefined, seen);
    const saved = await service!.value('note');
    expect(saved.data).toEqual({ kind: 'string', value: 'two' });
    expect(saved.ttl).toBeGreaterThan(0);
    await expect(
      service!.saveValue('note', { kind: 'string', value: 'three' }, undefined, seen),
    ).rejects.toThrow(/has changed/);
    expect((await service!.value('note')).data).toEqual({ kind: 'string', value: 'two' });
  });

  it('marks values that are not text', async () => {
    await service!.command(['EVAL', "return redis.call('SET', KEYS[1], '\\255\\254A')", '1', 'bytes']);
    expect((await service!.value('bytes')).binary).toBe(true);
    expect((await service!.value('note')).binary).toBeUndefined();
  });

  it('keeps console commands away from the key browser', async () => {
    await service!.command(['SELECT', '1']);
    await service!.command(['MULTI']);
    expect((await service!.value('note')).data).toEqual({ kind: 'string', value: 'two' });
    await expect(service!.command(['SUBSCRIBE', 'news'])).rejects.toThrow(/not supported/);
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
      expect((await readOnly.command(['CONFIG', 'GET', 'databases'])).type).not.toBe('null');
      expect((await readOnly.command(['GET', 'note'])).value).toBe('two');
    } finally {
      await readOnly.dispose();
    }
  });

  it('opens a new connection after the old one ended', async () => {
    await service!.command(['CLIENT', 'KILL', 'TYPE', 'normal', 'SKIPME', 'no']).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 600));
    await service!.ensureOpen();
    expect((await service!.value('note')).data).toEqual({ kind: 'string', value: 'two' });
  });
});
