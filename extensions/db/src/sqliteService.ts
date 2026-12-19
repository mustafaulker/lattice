import type { ConnectionProfile } from '@lattice/protocol';
import type { SqlService } from './services';

/** Placeholder until the driver is written. */
export class SqliteService {
  constructor(
    readonly profile: ConnectionProfile,
    private readonly password?: string,
  ) {}

  async connect(): Promise<void> {
    throw new Error(this.password === undefined ? 'Not available yet.' : 'Not available yet.');
  }

  async version(): Promise<string> {
    return '';
  }

  async dispose(): Promise<void> {}
}

export type SqliteContract = SqlService;
