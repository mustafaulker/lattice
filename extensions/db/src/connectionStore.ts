import type * as vscode from 'vscode';
import {
  DB_KINDS,
  GROUP_COLORS,
  isDbKind,
  type ConnectionGroup,
  type ConnectionGroupIcon,
  type ConnectionProfile,
  type ConnectionScope,
  type ConnectionSummary,
  type DbSession,
  type SaveConnectionParams,
  type SaveGroupParams,
  type SavedQuery,
  type SavedTab,
  type SaveQueryParams,
} from '@lattice/protocol';

const PROFILES_KEY = 'lattice.db.connections';
const SECRET_PREFIX = 'lattice.db.password.';
const SAVED_KEY = 'lattice.db.savedQueries';
const GROUPS_KEY = 'lattice.db.groups';
const SESSION_KEY = 'lattice.db.session';

/** Every profile memento; a profile lives in exactly one of them. */
const SCOPES: ConnectionScope[] = ['workspace', 'global'];

interface StoredSession extends DbSession {
  savedAt?: number;
}

export class ConnectionStore {
  private workspaceAvailable = false;

  constructor(private readonly context: vscode.ExtensionContext) {}

  /** A window without a folder has nowhere durable to keep a project profile. */
  setWorkspaceAvailable(value: boolean): void {
    this.workspaceAvailable = value;
  }

  private memento(scope: ConnectionScope): vscode.Memento {
    return scope === 'workspace' ? this.context.workspaceState : this.context.globalState;
  }

  private read(scope: ConnectionScope): ConnectionProfile[] {
    const stored = this.memento(scope)?.get<ConnectionProfile[]>(PROFILES_KEY) ?? [];
    return stored.map((profile) => ({ ...profile, scope }));
  }

  private async write(scope: ConnectionScope, profiles: ConnectionProfile[]): Promise<void> {
    await this.memento(scope).update(PROFILES_KEY, profiles);
  }

  private rawProfiles(): ConnectionProfile[] {
    return SCOPES.flatMap((scope) => this.read(scope));
  }

  list(): ConnectionProfile[] {
    return [...this.rawProfiles()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Earlier builds stored a free-text group name on each profile; turn those
   * names into real groups once, so colours and order become editable.
   */
  async syncGroups(): Promise<void> {
    const groups = [...this.listGroups()];
    let groupsChanged = false;
    for (const scope of SCOPES) {
      const profiles = this.read(scope);
      let profilesChanged = false;
      for (const profile of profiles) {
        if (profile.groupId || !profile.group?.trim()) continue;
        const name = profile.group.trim();
        let group = groups.find((item) => item.name.toLowerCase() === name.toLowerCase());
        if (!group) {
          group = {
            id: crypto.randomUUID(),
            name,
            icon: 'folder',
            color: GROUP_COLORS[groups.length % GROUP_COLORS.length],
            order: groups.length,
          };
          groups.push(group);
          groupsChanged = true;
        }
        profile.groupId = group.id;
        // Drop the legacy name so deleting the group later cannot recreate it.
        delete profile.group;
        profilesChanged = true;
      }
      if (profilesChanged) await this.write(scope, profiles);
    }
    if (groupsChanged) await this.context.globalState.update(GROUPS_KEY, groups);
  }

  listGroups(): ConnectionGroup[] {
    const groups = this.context.globalState.get<ConnectionGroup[]>(GROUPS_KEY) ?? [];
    return [...groups].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  }

  async saveGroup(input: SaveGroupParams): Promise<ConnectionGroup[]> {
    const name = input.name.trim();
    if (!name) throw new Error('A group name is required.');
    const groups = this.listGroups();
    const existing = input.id ? groups.find((group) => group.id === input.id) : undefined;
    // An edit that says nothing about the parent keeps the current one.
    const parentId = input.parentId === null ? undefined : (input.parentId ?? existing?.parentId);
    // Sibling names have to differ; the same name under another parent is fine.
    if (
      groups.some(
        (group) =>
          group.id !== input.id &&
          (group.parentId ?? undefined) === parentId &&
          group.name.toLowerCase() === name.toLowerCase(),
      )
    ) {
      throw new Error(`A group named “${name}” already exists here.`);
    }
    if (existing && parentId && isDescendant(groups, parentId, existing.id)) {
      throw new Error('A group cannot move inside itself.');
    }
    const icon: ConnectionGroupIcon = input.icon ?? existing?.icon ?? 'folder';
    const siblings = groups.filter((group) => (group.parentId ?? undefined) === parentId);
    const moved = existing !== undefined && (existing.parentId ?? undefined) !== parentId;
    // Deletes leave gaps in `order`, so append after the largest one instead of
    // using the count (which would tie with an existing sibling).
    const nextOrder = siblings.reduce((max, item) => Math.max(max, item.order), -1) + 1;
    const group: ConnectionGroup = {
      id: existing?.id ?? crypto.randomUUID(),
      name,
      icon,
      color: input.color || existing?.color || GROUP_COLORS[groups.length % GROUP_COLORS.length],
      description: input.description?.trim() || undefined,
      parentId,
      order: moved || !existing ? nextOrder : existing.order,
    };
    const next = existing ? groups.map((item) => (item.id === group.id ? group : item)) : [...groups, group];
    await this.context.globalState.update(GROUPS_KEY, next);
    return this.listGroups();
  }

  /** Re-parents a group, appending it to the new parent's children. */
  async moveGroup(id: string, parentId: string | null): Promise<ConnectionGroup[]> {
    const groups = this.listGroups();
    const group = groups.find((item) => item.id === id);
    if (!group) return groups;
    const parent = parentId ?? undefined;
    if (parent && (parent === id || isDescendant(groups, parent, id))) {
      throw new Error('A group cannot move inside itself.');
    }
    // Moving a group into the group it already sits in must not reshuffle it.
    if ((group.parentId ?? undefined) === parent) return groups;
    const siblings = groups.filter((item) => (item.parentId ?? undefined) === parent && item.id !== id);
    const order = siblings.reduce((max, item) => Math.max(max, item.order), -1) + 1;
    const next = groups.map((item) => (item.id === id ? { ...item, parentId: parent, order } : item));
    await this.context.globalState.update(GROUPS_KEY, next);
    return this.listGroups();
  }

  async deleteGroup(id: string): Promise<ConnectionGroup[]> {
    const before = this.listGroups();
    const removed = before.find((group) => group.id === id);
    // Children keep their place one level up instead of disappearing with it.
    const groups = before
      .filter((group) => group.id !== id)
      .map((group) => (group.parentId === id ? { ...group, parentId: removed?.parentId } : group));
    await this.context.globalState.update(GROUPS_KEY, groups);
    for (const scope of SCOPES) {
      const profiles = this.read(scope);
      let changed = false;
      for (const profile of profiles) {
        if (profile.groupId !== id) continue;
        profile.groupId = removed?.parentId;
        changed = true;
      }
      if (changed) await this.write(scope, profiles);
    }
    return this.listGroups();
  }

  /** Reorders one level: the ids share a parent, and keep it. */
  async reorderGroups(ids: string[]): Promise<ConnectionGroup[]> {
    const groups = this.listGroups();
    const next = groups.map((group) => {
      const index = ids.indexOf(group.id);
      return index >= 0 ? { ...group, order: index } : group;
    });
    await this.context.globalState.update(GROUPS_KEY, next);
    return this.listGroups();
  }

  async moveConnection(connectionId: string, groupId: string | null): Promise<ConnectionGroup[]> {
    for (const scope of SCOPES) {
      const profiles = this.read(scope);
      const profile = profiles.find((item) => item.id === connectionId);
      if (!profile) continue;
      profile.groupId = groupId ?? undefined;
      profile.updatedAt = Date.now();
      await this.write(scope, profiles);
      break;
    }
    return this.listGroups();
  }

  get(id: string): ConnectionProfile | undefined {
    return this.list().find((profile) => profile.id === id);
  }

  async summaries(): Promise<ConnectionSummary[]> {
    await this.syncGroups();
    const profiles = this.list();
    return Promise.all(
      profiles.map(async (profile) => ({
        profile,
        hasPassword: !!(await this.context.secrets.get(SECRET_PREFIX + profile.id)),
      })),
    );
  }

  async save(params: SaveConnectionParams): Promise<ConnectionProfile> {
    const input = validateProfile(params.profile);
    const scope: ConnectionScope = input.scope === 'workspace' ? 'workspace' : 'global';
    if (scope === 'workspace' && !this.workspaceAvailable) {
      throw new Error('Open a folder to keep a connection in this project.');
    }
    const existing = this.get(input.id);
    const now = Date.now();
    const profile: ConnectionProfile = {
      ...input,
      scope,
      id: input.id || crypto.randomUUID(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    // One profile lives in one memento: rewriting both drops the copy a scope
    // change left behind and keeps the rest of that list untouched.
    for (const target of SCOPES) {
      const profiles = this.read(target);
      const kept = profiles.filter((item) => item.id !== profile.id);
      if (target === scope) await this.write(target, [...kept, profile]);
      else if (kept.length !== profiles.length) await this.write(target, kept);
    }
    if (params.password !== undefined) {
      if (params.password === null || params.password === '') {
        await this.context.secrets.delete(SECRET_PREFIX + profile.id);
      } else {
        await this.context.secrets.store(SECRET_PREFIX + profile.id, params.password);
      }
    }
    return profile;
  }

  async delete(id: string): Promise<void> {
    for (const scope of SCOPES) {
      const profiles = this.read(scope);
      const kept = profiles.filter((profile) => profile.id !== id);
      if (kept.length !== profiles.length) await this.write(scope, kept);
    }
    await this.context.secrets.delete(SECRET_PREFIX + id);
    if (this.lastConnectionId === id) await this.setLastConnectionId(undefined);
  }

  async forgetPassword(id: string): Promise<void> {
    await this.context.secrets.delete(SECRET_PREFIX + id);
  }

  async password(id: string): Promise<string | undefined> {
    return this.context.secrets.get(SECRET_PREFIX + id);
  }

  get lastConnectionId(): string | undefined {
    return this.context.globalState.get<string>('lattice.db.lastConnection');
  }

  async setLastConnectionId(id: string | undefined): Promise<void> {
    await this.context.globalState.update('lattice.db.lastConnection', id);
  }

  async getHistory<T>(): Promise<T[]> {
    return this.context.globalState.get<T[]>('lattice.db.history') ?? [];
  }

  async setHistory<T>(entries: T[]): Promise<void> {
    await this.context.globalState.update('lattice.db.history', entries);
  }

  /** Windows without a folder cannot be told apart later, so each one keeps an entry of its own. */
  private readonly windowKey = `${SESSION_KEY}.${crypto.randomUUID()}`;
  /** Entries of other windows that are part of the session here, and when they were written. */
  private readonly merged = new Map<string, number | undefined>();

  /** The open tabs with their unsaved work, per folder. */
  session(): DbSession | undefined {
    if (this.workspaceAvailable) return this.context.workspaceState.get<DbSession>(SESSION_KEY);
    const { globalState } = this.context;
    const own = globalState.get<StoredSession>(this.windowKey);
    if (own) return own;
    const entries = globalState
      .keys()
      .filter((key) => key === SESSION_KEY || key.startsWith(`${SESSION_KEY}.`))
      .flatMap((key) => {
        const stored = globalState.get<StoredSession>(key);
        return stored ? [{ key, stored }] : [];
      })
      .sort((a, b) => (b.stored.savedAt ?? 0) - (a.stored.savedAt ?? 0));
    const [latest, ...others] = entries.map(({ stored }) => stored);
    if (!latest) return undefined;
    for (const { key, stored } of entries) this.merged.set(key, stored.savedAt);
    // Two windows may have gone on from the same tab, so the content decides and not only the id.
    const known = new Set<string>();
    const addNew = (tab: SavedTab): SavedTab[] => {
      const content = JSON.stringify({ ...tab, id: '', title: '', target: '' });
      if (known.has(content)) return [];
      known.add(content);
      const isTaken = known.has(tab.id);
      known.add(tab.id);
      return [isTaken ? { ...tab, id: crypto.randomUUID() } : tab];
    };
    for (const tab of [...latest.tabs, ...latest.closed]) addNew(tab);
    const tabs = others.flatMap((other) => other.tabs).flatMap(addNew);
    const closed = others.flatMap((other) => other.closed).flatMap(addNew);
    const consoles = [...tabs, ...closed].filter((tab) => tab.kind === 'console' && tab.sql.trim());
    return {
      ...latest,
      tabs: [...latest.tabs, ...tabs.filter(hasChanges)],
      closed: [...latest.closed, ...consoles],
    };
  }

  async setSession(session: DbSession): Promise<void> {
    if (this.workspaceAvailable) return void (await this.context.workspaceState.update(SESSION_KEY, session));
    const { globalState } = this.context;
    await globalState.update(this.windowKey, { ...session, savedAt: Date.now() } satisfies StoredSession);
    for (const [key, savedAt] of this.merged) {
      this.merged.delete(key);
      // Its window is still open when it was written since.
      if (globalState.get<StoredSession>(key)?.savedAt === savedAt) await globalState.update(key, undefined);
    }
  }

  savedQueries(): SavedQuery[] {
    return this.context.globalState.get<SavedQuery[]>(SAVED_KEY) ?? [];
  }

  async saveQuery(input: SaveQueryParams): Promise<SavedQuery[]> {
    const name = input.name.trim();
    const sql = input.sql.trim();
    if (!name) throw new Error('A name is required.');
    if (!sql) throw new Error('The query is empty.');
    const saved = this.savedQueries();
    const existing = input.id ? saved.find((item) => item.id === input.id) : undefined;
    const entry: SavedQuery = {
      id: existing?.id ?? crypto.randomUUID(),
      name,
      sql,
      connectionId: input.connectionId || undefined,
      createdAt: existing?.createdAt ?? Date.now(),
    };
    const next = existing ? saved.map((item) => (item.id === entry.id ? entry : item)) : [...saved, entry];
    next.sort((a, b) => a.name.localeCompare(b.name));
    await this.context.globalState.update(SAVED_KEY, next);
    return next;
  }

  async deleteQuery(id: string): Promise<SavedQuery[]> {
    const next = this.savedQueries().filter((item) => item.id !== id);
    await this.context.globalState.update(SAVED_KEY, next);
    return next;
  }
}

function hasChanges(tab: SavedTab): boolean {
  if (tab.kind === 'redis') return !!tab.draft || Object.keys(tab.fields).length > 0;
  if (tab.kind !== 'table') return false;
  return (
    tab.inserts.length > 0 || [tab.edits, tab.deletes].some((changes) => Object.keys(changes).length > 0)
  );
}

/** True when `candidate` sits anywhere below `ancestor`. */
function isDescendant(groups: ConnectionGroup[], candidate: string, ancestor: string): boolean {
  let current = groups.find((group) => group.id === candidate);
  const seen = new Set<string>();
  while (current?.parentId) {
    if (current.parentId === ancestor) return true;
    if (seen.has(current.parentId)) return false;
    seen.add(current.parentId);
    current = groups.find((group) => group.id === current!.parentId);
  }
  return false;
}

function validateProfile(profile: ConnectionProfile): ConnectionProfile {
  if (!isDbKind(profile.kind)) throw new Error('Unsupported database kind.');
  const text = (value?: string): string | undefined => value?.trim() || undefined;
  const { label, port: defaultPort } = DB_KINDS[profile.kind];
  const name = text(profile.name);
  const host = text(profile.host) ?? '';
  const file = text(profile.file);
  const port = defaultPort === undefined ? 0 : Number(profile.port);
  if (!name) throw new Error('Enter a name.');
  if (defaultPort === undefined) {
    if (!file) throw new Error(`Choose the ${label} file.`);
  } else {
    if (!host) throw new Error('Enter a host.');
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error('Enter a port between 1 and 65535.');
    }
  }
  if (profile.kind === 'postgres' && !text(profile.user)) throw new Error('Enter a user.');
  const timeout = profile.connectTimeoutMs;
  return {
    ...profile,
    name,
    host,
    port,
    file,
    database: text(profile.database),
    user: text(profile.user),
    sslCaPath: text(profile.sslCaPath),
    group: text(profile.group),
    ssl: profile.ssl ?? 'disable',
    connectTimeoutMs: timeout && Number.isFinite(timeout) && timeout > 0 ? timeout : undefined,
    redisDatabase: profile.kind === 'redis' ? Math.max(0, Number(profile.redisDatabase ?? 0)) : undefined,
  };
}
