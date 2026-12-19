import type { PgSslMode } from './db';
import { DB_KIND_LIST, DB_KINDS, type DbKind } from './kinds';

/** What a connection address says; unset parts were not in it. */
export interface ParsedAddress {
  kind: DbKind;
  host: string;
  port: number;
  file?: string;
  database?: string;
  redisDatabase?: number;
  user?: string;
  password?: string;
  ssl?: PgSslMode;
}

const SSL_MODES: Record<string, PgSslMode> = {
  disable: 'disable',
  allow: 'disable',
  prefer: 'prefer',
  require: 'require',
  'verify-ca': 'verify-full',
  'verify-full': 'verify-full',
};

/** The encryption mode behind an `sslmode` value as libpq knows it. */
export function parseSslMode(value: string | null | undefined): PgSslMode | undefined {
  return SSL_MODES[(value ?? '').trim().toLowerCase()];
}

/** Reads `postgres://user:password@host:port/database`, `rediss://…`, `sqlite:path` and JDBC forms. */
export function parseAddress(input: string): ParsedAddress | null {
  const address = input.trim().replace(/^jdbc:/i, '');
  const scheme = /^([a-z][a-z0-9+]*):/i.exec(address)?.[1]?.toLowerCase();
  const kind = DB_KIND_LIST.find((item) => scheme && DB_KINDS[item].schemes.includes(scheme));
  if (!scheme || !kind) return null;
  if (DB_KINDS[kind].port === undefined) {
    const file = decode(address.slice(scheme.length + 1).replace(/^\/\/(?=\/|[a-z]:|\.)/i, ''));
    // `file:///C:/data.db` has a slash in front of the drive.
    return file ? { kind, host: '', port: 0, file: file.replace(/^\/(?=[a-z]:)/i, '') } : null;
  }
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) return null;
  const path = decode(url.pathname.replace(/^\//, '')) || undefined;
  return {
    kind,
    host,
    port: Number(url.port) || DB_KINDS[kind].port!,
    user: decode(url.username) || url.searchParams.get('user') || undefined,
    password: decode(url.password) || url.searchParams.get('password') || undefined,
    ...(kind === 'redis'
      ? { redisDatabase: Number.parseInt(path ?? '', 10) || 0 }
      : { database: path, ssl: parseSslMode(url.searchParams.get('sslmode')) }),
    ...(scheme === 'rediss' && { ssl: 'verify-full' }),
  };
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    // A password with a bare percent sign.
    return value;
  }
}
