import { describe, expect, it } from 'vitest';
import {
  candidateLabel,
  dedupeCandidates,
  describeTarget,
  extractHostObjects,
  fromRedisInstances,
  fromRedisUris,
  originLabel,
  extractArdmConnections,
  fromArdmConnections,
  fromDataSourcesXml,
  fromPgAdminRows,
  fromPgAdminServersJson,
  fromProfilesJson,
  parsePgpass,
  pgpassPassword,
  profileKey,
  withPgpass,
  type ImportCandidate,
} from './importSources';

function candidate(overrides: Partial<ImportCandidate['profile']> = {}, password?: string): ImportCandidate {
  return {
    origin: 'test',
    password,
    profile: {
      kind: 'postgres',
      name: 'app',
      host: 'localhost',
      port: 5432,
      database: 'app',
      user: 'postgres',
      ssl: 'disable',
      ...overrides,
    },
  };
}

describe('pgAdmin import', () => {
  it('maps the server row and reads sslmode out of connection_params', () => {
    const { candidates, skipped } = fromPgAdminRows([
      {
        name: 'Local',
        host: 'localhost',
        port: 5432,
        database: 'postgres',
        username: 'postgres',
        group: 'Local Server',
        color: '#9D9D9D',
        params: '{"sslmode": "prefer"}',
      },
    ]);
    expect(skipped).toHaveLength(0);
    expect(candidates[0]!.profile).toMatchObject({
      kind: 'postgres',
      name: 'Local',
      host: 'localhost',
      port: 5432,
      database: 'postgres',
      user: 'postgres',
      ssl: 'prefer',
      group: 'Local Server',
      color: '#9D9D9D',
    });
  });

  it('reports a tunneled server instead of importing it without its tunnel', () => {
    const { candidates, skipped } = fromPgAdminRows([
      { name: 'Bastion', host: '203.0.113.4', port: 5432, database: 'app', username: 'u', tunnel: 1 },
      { name: 'Nowhere', host: null, port: 5432, database: 'app', username: 'u' },
    ]);
    expect(candidates).toHaveLength(0);
    expect(skipped.map((item) => item.reason)).toEqual(['uses an SSH tunnel', 'has no host']);
  });

  it('reads an exported servers.json, including a stored password', () => {
    const { candidates } = fromPgAdminServersJson(
      JSON.stringify({
        Servers: {
          '1': {
            Name: 'Analytics',
            Group: 'Work',
            Host: 'db.example.com',
            Port: 6432,
            MaintenanceDB: 'analytics',
            Username: 'reader',
            Password: 's3cret',
            ConnectionParameters: { sslmode: 'verify-full' },
          },
        },
      }),
    );
    expect(candidates[0]!.password).toBe('s3cret');
    expect(candidates[0]!.profile).toMatchObject({
      host: 'db.example.com',
      port: 6432,
      database: 'analytics',
      ssl: 'verify-full',
      group: 'Work',
    });
  });
});

describe('pgpass import', () => {
  const entries = parsePgpass(
    ['# comment', 'localhost:5432:*:appuser:hunter2', '*:6432:app:*:wide', ''].join('\n'),
  );

  it('splits the five fields and skips comments', () => {
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      host: 'localhost',
      port: '5432',
      user: 'appuser',
      password: 'hunter2',
    });
  });

  it('matches a wildcard field and prefers the first matching line', () => {
    expect(pgpassPassword(entries, { host: 'localhost', port: 5432, database: 'app', user: 'appuser' })).toBe(
      'hunter2',
    );
    expect(pgpassPassword(entries, { host: 'other', port: 6432, database: 'app', user: 'x' })).toBe('wide');
    expect(
      pgpassPassword(entries, { host: 'other', port: 5432, database: 'app', user: 'x' }),
    ).toBeUndefined();
  });

  it('adds a password only where the profile has none', () => {
    const filled = withPgpass(
      [candidate({ database: 'app', user: 'appuser' }), candidate({}, 'kept')],
      entries,
    );
    expect(filled[0]!.password).toBe('hunter2');
    expect(filled[1]!.password).toBe('kept');
  });
});

describe('JetBrains import', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="DataSourceManagerImpl" format="xml" multifile-model="true">
    <data-source source="LOCAL" name="sales@db.example.com" uuid="1">
      <driver-ref>postgresql</driver-ref>
      <jdbc-url>jdbc:postgresql://db.example.com:5432/sales?sslmode=require&amp;user=reader</jdbc-url>
    </data-source>
    <data-source source="LOCAL" name="cache" uuid="2">
      <driver-ref>redis</driver-ref>
      <jdbc-url>jdbc:redis://cache.example.com:6380/2</jdbc-url>
    </data-source>
    <data-source source="LOCAL" name="legacy" uuid="3">
      <driver-ref>mysql</driver-ref>
      <jdbc-url>jdbc:mysql://old.example.com:3306/app</jdbc-url>
    </data-source>
  </component>
</project>`;

  it('reads PostgreSQL and Redis data sources and reports the rest', () => {
    const { candidates, skipped } = fromDataSourcesXml(xml);
    expect(candidates).toHaveLength(2);
    expect(candidates[0]!.profile).toMatchObject({
      kind: 'postgres',
      name: 'sales@db.example.com',
      host: 'db.example.com',
      port: 5432,
      database: 'sales',
      user: 'reader',
      ssl: 'require',
    });
    expect(candidates[1]!.profile).toMatchObject({
      kind: 'redis',
      host: 'cache.example.com',
      port: 6380,
      redisDatabase: 2,
    });
    expect(skipped).toEqual([{ name: 'legacy', reason: 'driver “mysql” is not supported' }]);
  });

  it('decodes entities in the data source name', () => {
    const { candidates } = fromDataSourcesXml(
      '<data-source name="R&amp;D" ><jdbc-url>jdbc:postgresql://h/app</jdbc-url></data-source>',
    );
    expect(candidates[0]!.profile.name).toBe('R&D');
  });
});

describe('Another Redis Desktop Manager import', () => {
  const newest = {
    local: { host: '127.0.0.1', port: 6379, auth: '', username: '', name: '127.0.0.1@6379' },
    prod: {
      host: '203.0.113.20',
      port: 6379,
      auth: 'fixture-redis-secret',
      username: 'acme-prod',
      name: 'Acme Prod',
    },
  };

  it('takes the newest connections record out of a LevelDB dump', () => {
    const dump = [
      `\u0000\u0001connections\n${JSON.stringify({ local: newest.local })}`,
      // What LevelDB actually writes: a length varint and a type byte, then the value.
      `\u0000\u0001connections\u00ca\u0001\u0001${JSON.stringify(newest)}`,
      'connections\n{"prod":{', // a torn write from an interrupted flush
    ].join('\u0000');
    expect(extractArdmConnections(dump)).toEqual(newest);
  });

  it('maps the entries and skips a cluster connection', () => {
    const { candidates, skipped } = fromArdmConnections({
      ...newest,
      cluster: { host: '203.0.113.9', port: 7000, cluster: true, name: 'Cluster' },
    });
    expect(candidates).toHaveLength(2);
    expect(candidates[0]!.profile).toMatchObject({ kind: 'redis', host: '127.0.0.1', port: 6379 });
    expect(candidates[1]!.password).toBe('fixture-redis-secret');
    expect(skipped).toEqual([{ name: 'Cluster', reason: 'is a cluster connection' }]);
  });

  it('returns null when the dump holds no connection list', () => {
    expect(extractArdmConnections('META:file://\u0000settings\n{"zoomFactor":1}')).toBeNull();
  });
});

describe('Another Redis Desktop Manager options', () => {
  it('keeps TLS and read-only, and reports an SSH tunnel', () => {
    const result = fromArdmConnections({
      a: { host: 'tls.example.com', port: 6380, name: 'tls', sslOptions: {}, connectionReadOnly: true },
      b: { host: 'inner', port: 6379, name: 'tunnel', sshOptions: { host: 'jump' } },
    });
    expect(result.candidates.map(({ profile }) => [profile.name, profile.ssl, profile.readOnly])).toEqual([
      ['tls', 'require', true],
    ]);
    expect(result.skipped).toEqual([{ name: 'tunnel', reason: 'uses an SSH tunnel' }]);
  });
});

describe('profiles JSON import', () => {
  it('accepts a bare array or a connections wrapper', () => {
    const array = fromProfilesJson(
      JSON.stringify([{ kind: 'redis', host: 'cache', port: 6379, name: 'cache' }]),
    );
    const wrapped = fromProfilesJson(
      JSON.stringify({ connections: [{ kind: 'postgres', host: 'db', database: 'app', name: 'app' }] }),
    );
    expect(array.candidates[0]!.profile).toMatchObject({ kind: 'redis', host: 'cache' });
    // A missing port falls back to the kind's default.
    expect(wrapped.candidates[0]!.profile).toMatchObject({ port: 5432, database: 'app' });
  });

  it('reports an entry with an unsupported kind', () => {
    const { candidates, skipped } = fromProfilesJson(
      JSON.stringify([{ kind: 'mysql', host: 'db', name: 'x' }]),
    );
    expect(candidates).toHaveLength(0);
    expect(skipped[0]!.reason).toBe('has no supported kind');
  });
});

describe('dedupeCandidates', () => {
  it('drops what the window holds and what repeats inside the batch', () => {
    const existing = [candidate({ host: 'localhost', database: 'app' }).profile];
    const { accepted, duplicates } = dedupeCandidates(
      [
        candidate({ host: 'LOCALHOST', database: 'app' }),
        candidate({ host: 'db', database: 'app' }, 'one'),
        candidate({ host: 'db', database: 'app' }, 'two'),
        candidate({ host: 'db', database: 'analytics' }),
      ],
      existing,
    );
    expect(duplicates).toHaveLength(2);
    expect(accepted.map((item) => item.profile.database ?? item.profile.host)).toEqual(['app', 'analytics']);
    expect(profileKey(accepted[0]!.profile)).toBe('postgres|db|5432|app|postgres');
  });

  it('keeps two Redis connections on different logical databases', () => {
    const existing = [
      candidate({ kind: 'redis', database: undefined, user: undefined, redisDatabase: 0 }).profile,
    ];
    const { accepted, duplicates } = dedupeCandidates(
      [
        candidate({ kind: 'redis', database: undefined, user: undefined, redisDatabase: 0 }),
        candidate({ kind: 'redis', database: undefined, user: undefined, redisDatabase: 2 }),
      ],
      existing,
    );
    expect(duplicates).toHaveLength(1);
    expect(accepted).toHaveLength(1);
    expect(profileKey(accepted[0]!.profile)).toBe('redis|localhost|5432|db2|');
  });
});

describe('pick-list labels', () => {
  it('describes a PostgreSQL target with its database and user', () => {
    expect(
      describeTarget({
        kind: 'postgres',
        name: 'app',
        host: 'db.example.com',
        port: 5432,
        database: 'sales',
        user: 'reader',
        ssl: 'disable',
      }),
    ).toBe('PostgreSQL · db.example.com:5432/sales · reader');
  });

  it('describes a Redis target with its logical database', () => {
    expect(
      describeTarget({
        kind: 'redis',
        name: 'cache',
        host: 'cache',
        port: 6379,
        redisDatabase: 2,
        ssl: 'disable',
      }),
    ).toBe('Redis · cache:6379 · db2');
  });

  it('shortens a JetBrains origin to the project name', () => {
    expect(originLabel('JetBrains (~/Projects/acme-api/.idea/dataSources.xml)')).toBe('acme-api');
    expect(originLabel('pgAdmin')).toBe('pgAdmin');
  });

  it('appends the project only when a name repeats', () => {
    expect(candidateLabel('PROD', 'JetBrains (~/Projects/acme-api/.idea/dataSources.xml)', true)).toBe(
      'PROD — acme-api',
    );
    expect(candidateLabel('Local', 'JetBrains (~/x/a/.idea/dataSources.xml)', false)).toBe('Local');
  });
});

describe('Redis sources', () => {
  it('reads redis:// and rediss:// strings, with user, password and database', () => {
    const { candidates } = fromRedisUris(
      'redis://cache:6379 rediss://reader:s3cret@cache.example.com:6380/2 redis://:pw@127.0.0.1:6379/1',
    );
    expect(candidates).toHaveLength(3);
    expect(candidates[0]!.profile).toMatchObject({
      host: 'cache',
      port: 6379,
      redisDatabase: 0,
      ssl: 'disable',
    });
    expect(candidates[1]!.profile).toMatchObject({
      host: 'cache.example.com',
      port: 6380,
      redisDatabase: 2,
      user: 'reader',
      ssl: 'require',
    });
    expect(candidates[1]!.password).toBe('s3cret');
    expect(candidates[2]!.profile).toMatchObject({ redisDatabase: 1 });
  });

  it('reports lines that are not Redis URLs, and skips repeated targets', () => {
    const { candidates, skipped } = fromRedisUris(
      'postgres://db:5432/app redis://cache:6379 redis://cache:6379',
    );
    expect(candidates).toHaveLength(1);
    expect(skipped[0]!.reason).toBe('is not a redis:// URL');
  });

  it('reads an instance list from RESP.app / RedisInsight JSON', () => {
    const { candidates, skipped } = fromRedisInstances(
      JSON.stringify([
        { name: 'Local', host: '127.0.0.1', port: 6379, auth: 'pw', db: 1 },
        { name: 'Acme', host: '203.0.113.5', port: 6380, username: 'app', tls: true },
        { name: 'Cluster', host: '203.0.113.9', port: 7000, cluster: true },
      ]),
    );
    expect(candidates).toHaveLength(2);
    expect(candidates[0]!.profile).toMatchObject({ redisDatabase: 1 });
    expect(candidates[0]!.password).toBe('pw');
    expect(candidates[1]!.profile).toMatchObject({ ssl: 'require', user: 'app', port: 6380 });
    expect(skipped).toEqual([{ name: 'Cluster', reason: 'is a cluster connection' }]);
  });

  it('finds a host wrapped around a nested object', () => {
    const found = extractHostObjects('{"meta":{"x":1},"host":"wrapped","port":6380,"name":"w"}');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ host: 'wrapped', port: 6380 });
  });

  it('finds both a nested record and the wrapper that names a server too', () => {
    const found = extractHostObjects('{"a":{"host":"inner","port":6379},"host":"outer","port":6380}');
    expect(found.map((item) => `${item.host}:${item.port}`).sort()).toEqual(['inner:6379', 'outer:6380']);
  });

  it('accepts connections as an object keyed by id', () => {
    const { candidates } = fromRedisInstances(
      JSON.stringify({ connections: { a: { host: 'one', port: 6379 }, b: { host: 'two', port: 6380 } } }),
    );
    expect(candidates.map((candidate) => candidate.profile.host).sort()).toEqual(['one', 'two']);
  });

  it('scans a LevelDB dump for objects that carry a host and port', () => {
    const dump = [
      'META:file://\u0000connections\n{"a":{"host":"cache","port":6379}}',
      '\u0002\u0001{"host":"other","port":6380,"name":"prod"}',
      '{"host":"nop", "name":"missing port"}',
    ].join('\u0000');
    const found = extractHostObjects(dump);
    expect(found.map((item) => `${item.host}:${item.port}`).sort()).toEqual(['cache:6379', 'other:6380']);
  });
});
describe('JetBrains local data sources', () => {
  const project = `<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="DataSourceManagerImpl">
    <data-source source="LOCAL" name="Local" uuid="a1b2c3d4">
      <driver-ref>postgresql</driver-ref>
      <jdbc-url>jdbc:postgresql://localhost:5432/acme</jdbc-url>
    </data-source>
    <data-source source="LOCAL" name="Preprod" uuid="b2c3d4e5">
      <driver-ref>postgresql</driver-ref>
      <jdbc-url>jdbc:postgresql://203.0.113.30:5432/acme_staging</jdbc-url>
    </data-source>
    <data-source source="LOCAL" name="Prod" uuid="c3d4e5f6">
      <driver-ref>postgresql</driver-ref>
      <jdbc-url>jdbc:postgresql://app@203.0.113.40:5432/acme_prod</jdbc-url>
    </data-source>
  </component>
</project>`;
  const local = `<?xml version="1.0" encoding="UTF-8"?>
<project version="4">
  <component name="dataSourceStorageLocal">
    <data-source name="Local" uuid="a1b2c3d4">
      <auth-provider>pgpass</auth-provider>
      <user-name>appuser</user-name>
    </data-source>
    <data-source name="Preprod" uuid="b2c3d4e5">
      <user-name>acme_staging_user</user-name>
    </data-source>
  </component>
</project>`;

  it('takes the login name from dataSources.local.xml, matched by uuid', () => {
    const { candidates } = fromDataSourcesXml(project, undefined, local);
    expect(candidates[0]!.profile.user).toBe('appuser');
    expect(candidates[1]!.profile.user).toBe('acme_staging_user');
    // No local entry: the URL's own user wins, and nothing is invented.
    expect(candidates[2]!.profile.user).toBe('app');
    expect(candidates[0]!.profile).toMatchObject({ host: 'localhost', database: 'acme' });
  });

  it('falls back to the data source name when the local file lost its uuid', () => {
    const ohneUuid = local.replace(' uuid="a1b2c3d4"', '');
    const { candidates } = fromDataSourcesXml(project, undefined, ohneUuid);
    expect(candidates[0]!.profile.user).toBe('appuser');
  });

  it('takes the password from ~/.pgpass only where the IDE does', () => {
    const entries = parsePgpass('localhost:5432:acme:appuser:s3cret\n*:*:*:*:wild');
    const { candidates } = fromDataSourcesXml(project, undefined, local, entries);
    // `Local` declares auth-provider=pgpass; `Preprod` does not.
    expect(candidates[0]!.password).toBe('s3cret');
    expect(candidates[1]!.password).toBeUndefined();
  });

  it('stays without a user when neither file names one', () => {
    const { candidates } = fromDataSourcesXml(project);
    expect(candidates[0]!.profile.user).toBeUndefined();
  });

  it('decorates the target with the user once it is known', () => {
    const { candidates } = fromDataSourcesXml(project, undefined, local);
    const summary = describeTarget(candidates[0]!.profile);
    expect(summary).toContain('localhost:5432/acme');
    expect(summary).not.toContain('· undefined');
  });
});
