import type { SqlDialect } from './sql';

export type DbKind = 'postgres' | 'mysql' | 'sqlite' | 'redis' | 'mongodb' | 'couchbase';

/** Decides which views a connection gets: tables, keys or documents. */
export type DbFamily = 'sql' | 'keys' | 'documents';

export interface DbKindInfo {
  label: string;
  family: DbFamily;
  /** Language of the query console; unset when the kind has none. */
  dialect?: SqlDialect;
  /** Default port; unset for a database that is a file. */
  port?: number;
  /** What a new connection starts with. */
  user?: string;
  database?: string;
  /** Whether it lists running sessions and can stop them. */
  activity?: boolean;
  /** URL schemes a pasted address may have. */
  schemes: string[];
}

export const DB_KINDS: Record<DbKind, DbKindInfo> = {
  postgres: {
    label: 'PostgreSQL',
    family: 'sql',
    dialect: 'postgres',
    port: 5432,
    user: 'postgres',
    database: 'postgres',
    activity: true,
    schemes: ['postgres', 'postgresql'],
  },
  mysql: {
    label: 'MySQL / MariaDB',
    family: 'sql',
    dialect: 'mysql',
    port: 3306,
    user: 'root',
    activity: true,
    schemes: ['mysql', 'mariadb'],
  },
  sqlite: { label: 'SQLite', family: 'sql', dialect: 'sqlite', schemes: ['sqlite', 'file'] },
  redis: { label: 'Redis', family: 'keys', port: 6379, schemes: ['redis', 'rediss'] },
  mongodb: { label: 'MongoDB', family: 'documents', port: 27017, schemes: ['mongodb', 'mongodb+srv'] },
  couchbase: {
    label: 'Couchbase',
    family: 'documents',
    dialect: 'sqlpp',
    port: 8091,
    user: 'Administrator',
    schemes: ['couchbase', 'couchbases'],
  },
};

export const DB_KIND_LIST = Object.keys(DB_KINDS) as DbKind[];

export function isDbKind(value: unknown): value is DbKind {
  return typeof value === 'string' && Object.hasOwn(DB_KINDS, value);
}
