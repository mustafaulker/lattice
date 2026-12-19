import { DB_KINDS, type SqlDialect } from '@lattice/protocol';
import type { DbUiState } from './state';
import type { DbTab, TabKind, TabOf } from './types';

export type DbSet = (patch: Partial<DbUiState> | ((state: DbUiState) => Partial<DbUiState>)) => void;
export type DbGet = () => DbUiState;
/** A part of the store: its own state and the actions that change it. */
export type Slice<K extends keyof DbUiState> = (set: DbSet, get: DbGet) => Pick<DbUiState, K>;

export function newId(): string {
  return crypto.randomUUID();
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export function findTab<K extends TabKind>(get: DbGet, id: string, kind: K): TabOf<K> | undefined {
  const tab = get().tabs.find((item) => item.id === id);
  return tab?.kind === kind ? (tab as TabOf<K>) : undefined;
}

export function dialectOf(get: DbGet, connectionId: string): SqlDialect {
  const profile = get().connections.find((item) => item.profile.id === connectionId)?.profile;
  return (profile && DB_KINDS[profile.kind].dialect) ?? 'postgres';
}

/** Changes a tab if it still exists; a late response must not bring a closed one back. */
export function patchTab<K extends TabKind>(
  set: DbSet,
  id: string,
  kind: K,
  patch: Partial<TabOf<K>> | ((tab: TabOf<K>) => Partial<TabOf<K>>),
): void {
  set((state) => ({
    tabs: state.tabs.map((tab) =>
      tab.id === id && tab.kind === kind
        ? { ...tab, ...(typeof patch === 'function' ? patch(tab as TabOf<K>) : patch) }
        : tab,
    ),
  }));
}

/** Shows the tab with this id, or adds it. Returns whether it is new and still needs its data. */
export function openTab(set: DbSet, get: DbGet, tab: DbTab): boolean {
  const exists = get().tabs.some((item) => item.id === tab.id);
  if (!exists) set((state) => ({ tabs: [...state.tabs, tab] }));
  get().activateTab(tab.id);
  return !exists;
}

/**
 * Tells the newest request of a kind from older ones that answer late, such as two scans started
 * while the user was still typing.
 */
export class Latest {
  private readonly current = new Map<string, number>();

  start(key: string): () => boolean {
    const turn = (this.current.get(key) ?? 0) + 1;
    this.current.set(key, turn);
    return () => this.current.get(key) === turn;
  }
}
