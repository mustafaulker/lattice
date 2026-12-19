import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';
import type { ConnectionProfile } from '@lattice/protocol';
import { ConnectionStore } from './connectionStore';

function makeStore(workspace = true, state = new Map<string, unknown>()) {
  const workspaceState = new Map<string, unknown>();
  const memento = (store: Map<string, unknown>) => ({
    keys: () => [...store.keys()],
    get: (key: string) => store.get(key),
    update: async (key: string, value: unknown) => {
      if (value === undefined) store.delete(key);
      else store.set(key, value);
    },
  });
  const context = {
    globalState: memento(state),
    workspaceState: memento(workspaceState),
    secrets: {
      get: async () => undefined,
      store: async () => undefined,
      delete: async () => undefined,
    },
  } as unknown as vscode.ExtensionContext;
  const store = new ConnectionStore(context);
  store.setWorkspaceAvailable(workspace);
  return { store, state, workspaceState };
}

function profile(overrides: Partial<ConnectionProfile> = {}): ConnectionProfile {
  return {
    id: crypto.randomUUID(),
    kind: 'postgres',
    name: 'analytics',
    host: 'localhost',
    port: 5432,
    database: 'app',
    user: 'postgres',
    ssl: 'disable',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe('ConnectionStore sessions', () => {
  it('keep the queries of every window without a folder', async () => {
    const tab = (id: string, sql: string) =>
      ({ kind: 'console', id, title: id, connectionId: 'pg', sql, mode: 'auto' }) as const;
    const first = makeStore(false);
    await first.store.setSession({ tabs: [tab('a', 'one')], activeTabId: 'a', closed: [] });
    // Opened while the first window is still there, so it goes on from the same tab.
    const second = makeStore(false, first.state);
    const { tabs } = second.store.session()!;
    await second.store.setSession({ tabs: [...tabs, tab('b', 'two')], activeTabId: 'b', closed: [] });
    await first.store.setSession({ tabs: [tab('a', 'three')], activeTabId: 'a', closed: [] });

    const restored = makeStore(false, first.state).store.session()!;
    const consoles = [...restored.tabs, ...restored.closed];
    expect(consoles.map((item) => item.kind === 'console' && item.sql).sort()).toEqual([
      'one',
      'three',
      'two',
    ]);
    expect(new Set(consoles.map(({ id }) => id)).size).toBe(3);
  });
});

describe('ConnectionStore groups', () => {
  it('turns a legacy free-text group into a real group once', async () => {
    const { store, state } = makeStore();
    const legacy = profile({ group: 'Staging' });
    state.set('lattice.db.connections', [legacy]);

    await store.syncGroups();
    const groups = store.listGroups();
    expect(groups).toHaveLength(1);
    expect(groups[0]!.name).toBe('Staging');
    const stored = state.get('lattice.db.connections') as ConnectionProfile[];
    expect(stored[0]!.groupId).toBe(groups[0]!.id);

    // A second pass is a no-op, not a duplicate group.
    await store.syncGroups();
    expect(store.listGroups()).toHaveLength(1);
  });

  it('does not resurrect a migrated group after it is deleted', async () => {
    const { store, state } = makeStore();
    state.set('lattice.db.connections', [profile({ group: 'Staging' })]);
    await store.syncGroups();
    const [group] = store.listGroups();

    await store.deleteGroup(group!.id);
    await store.summaries();
    expect(store.listGroups()).toHaveLength(0);
    const stored = state.get('lattice.db.connections') as ConnectionProfile[];
    expect(stored[0]!.groupId).toBeUndefined();
    expect(stored[0]!.group).toBeUndefined();
  });

  it('rejects duplicate group names but allows editing the same group', async () => {
    const { store } = makeStore();
    const [first] = await store.saveGroup({ name: 'Production', icon: 'database' });
    await expect(store.saveGroup({ name: 'production' })).rejects.toThrow(/already exists/i);
    const renamed = await store.saveGroup({ id: first!.id, name: 'Production EU', icon: 'globe' });
    expect(renamed[0]).toMatchObject({ name: 'Production EU', icon: 'globe' });
  });

  it('keeps connections when their group is deleted', async () => {
    const { store, state } = makeStore();
    const [group] = await store.saveGroup({ name: 'Cache', icon: 'layers' });
    const cache = profile({ kind: 'redis', name: 'cache', port: 6379, groupId: group!.id });
    state.set('lattice.db.connections', [cache]);

    await store.deleteGroup(group!.id);
    expect(store.listGroups()).toHaveLength(0);
    const stored = state.get('lattice.db.connections') as ConnectionProfile[];
    expect(stored[0]!.groupId).toBeUndefined();
    expect(stored[0]!.name).toBe('cache');
  });

  it('reorders groups and moves a connection between them', async () => {
    const { store, state } = makeStore();
    const [a] = await store.saveGroup({ name: 'A' });
    const [_, b] = await store.saveGroup({ name: 'B' });
    const ordered = await store.reorderGroups([b!.id, a!.id]);
    expect(ordered.map((group) => group.name)).toEqual(['B', 'A']);

    const item = profile();
    state.set('lattice.db.connections', [item]);
    await store.moveConnection(item.id, b!.id);
    let stored = state.get('lattice.db.connections') as ConnectionProfile[];
    expect(stored[0]!.groupId).toBe(b!.id);

    await store.moveConnection(item.id, null);
    stored = state.get('lattice.db.connections') as ConnectionProfile[];
    expect(stored[0]!.groupId).toBeUndefined();
  });
});

describe('ConnectionStore scope', () => {
  const names = (stored: unknown) => (stored as ConnectionProfile[]).map((item) => item.name);

  it('writes a project profile to workspaceState and a shared one to globalState', async () => {
    const { store, state, workspaceState } = makeStore();
    await store.save({ profile: profile({ name: 'project-db', scope: 'workspace' }) });
    await store.save({ profile: profile({ name: 'shared-db' }) });

    expect(names(workspaceState.get('lattice.db.connections'))).toEqual(['project-db']);
    expect(names(state.get('lattice.db.connections'))).toEqual(['shared-db']);
    expect(store.list().map((item) => [item.name, item.scope])).toEqual([
      ['project-db', 'workspace'],
      ['shared-db', 'global'],
    ]);
  });

  it('moves a profile between scopes without leaving a copy behind', async () => {
    const { store, state, workspaceState } = makeStore();
    const saved = await store.save({ profile: profile({ name: 'movable' }) });
    expect(names(state.get('lattice.db.connections'))).toEqual(['movable']);

    await store.save({ profile: { ...saved, scope: 'workspace' } });
    expect(names(state.get('lattice.db.connections'))).toEqual([]);
    expect(names(workspaceState.get('lattice.db.connections'))).toEqual(['movable']);
    expect(store.get(saved.id)?.scope).toBe('workspace');
  });

  it('refuses a project profile when the window has no folder', async () => {
    const { store } = makeStore(false);
    await expect(store.save({ profile: profile({ scope: 'workspace' }) })).rejects.toThrow(/open a folder/i);
  });

  it('deletes a profile from whichever scope holds it', async () => {
    const { store, workspaceState } = makeStore();
    const project = await store.save({ profile: profile({ name: 'project-db', scope: 'workspace' }) });
    await store.delete(project.id);
    expect(names(workspaceState.get('lattice.db.connections'))).toEqual([]);
  });

  it('clears a deleted group on project profiles too', async () => {
    const { store, workspaceState } = makeStore();
    const [group] = await store.saveGroup({ name: 'Cache', icon: 'layers' });
    await store.save({
      profile: profile({ kind: 'redis', port: 6379, groupId: group!.id, scope: 'workspace' }),
    });

    await store.deleteGroup(group!.id);
    const [stored] = workspaceState.get('lattice.db.connections') as ConnectionProfile[];
    expect(stored!.groupId).toBeUndefined();
  });
});

describe('ConnectionStore nested groups', () => {
  it('nests a group under another and re-parents its children when deleted', async () => {
    const { store } = makeStore();
    const [parent] = await store.saveGroup({ name: 'Environments' });
    const withChild = await store.saveGroup({ name: 'Production', parentId: parent!.id });
    const child = withChild.find((group) => group.name === 'Production')!;
    expect(child.parentId).toBe(parent!.id);

    await store.deleteGroup(parent!.id);
    const groups = store.listGroups();
    expect(groups.find((group) => group.id === child.id)?.parentId).toBeUndefined();
  });

  it('refuses to move a group inside its own child', async () => {
    const { store } = makeStore();
    const [parent] = await store.saveGroup({ name: 'Parent' });
    const withChild = await store.saveGroup({ name: 'Child', parentId: parent!.id });
    const child = withChild.find((group) => group.name === 'Child')!;
    await expect(store.moveGroup(parent!.id, child.id)).rejects.toThrow(/inside itself/i);
    expect(store.listGroups().find((group) => group.id === parent!.id)?.parentId).toBeUndefined();
  });

  it('orders groups among their siblings only', async () => {
    const { store } = makeStore();
    await store.saveGroup({ name: 'A' });
    const listed = await store.saveGroup({ name: 'B' });
    const a = listed.find((group) => group.name === 'A')!;
    const b = listed.find((group) => group.name === 'B')!;
    const nested = await store.saveGroup({ name: 'Nested', parentId: a.id });
    const child = nested.find((group) => group.name === 'Nested')!;
    const reordered = await store.reorderGroups([b.id, a.id]);
    expect(reordered.find((group) => group.id === child.id)?.parentId).toBe(a.id);
    expect(reordered.filter((group) => !group.parentId).map((group) => group.name)).toEqual(['B', 'A']);
  });
});

describe('ConnectionStore group order', () => {
  it('appends a new group after the largest sibling order, even with gaps', async () => {
    const { store } = makeStore();
    const created = await store.saveGroup({ name: 'A' });
    const b = created.find((group) => group.name === 'A')!;
    await store.saveGroup({ name: 'B' });
    await store.saveGroup({ name: 'C' });
    await store.deleteGroup(b.id);
    const after = await store.saveGroup({ name: 'Beta' });
    const names = after.map((group) => group.name);
    expect(names.indexOf('Beta')).toBeGreaterThan(names.indexOf('C'));
  });

  it('leaves a group alone when it is moved into its current parent', async () => {
    const { store } = makeStore();
    await store.saveGroup({ name: 'Parent' });
    const listed = await store.saveGroup({ name: 'Child' });
    const parent = listed.find((group) => group.name === 'Parent')!;
    const nested = await store.saveGroup({ name: 'Leaf', parentId: parent.id });
    const leaf = nested.find((group) => group.name === 'Leaf')!;
    const before = nested.find((group) => group.id === leaf.id)!.order;
    const after = await store.moveGroup(leaf.id, parent.id);
    expect(after.find((group) => group.id === leaf.id)!.order).toBe(before);
  });
});
