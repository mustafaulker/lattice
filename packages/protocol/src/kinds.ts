import type { SqlDialect } from './sql';

export type DbKind = 'postgres' | 'sqlite' | 'redis';

/** Decides which views a connection gets: tables or keys. */
export type DbFamily = 'sql' | 'keys';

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
  sqlite: { label: 'SQLite', family: 'sql', dialect: 'sqlite', schemes: ['sqlite', 'file'] },
  redis: { label: 'Redis', family: 'keys', port: 6379, schemes: ['redis', 'rediss'] },
};

export const DB_KIND_LIST = Object.keys(DB_KINDS) as DbKind[];

export function isDbKind(value: unknown): value is DbKind {
  return typeof value === 'string' && Object.hasOwn(DB_KINDS, value);
}
