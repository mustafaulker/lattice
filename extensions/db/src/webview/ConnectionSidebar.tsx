import { memo, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import type {
  ConnectionGroup,
  ConnectionProfile,
  ConnectionSummary,
  DbCatalog,
  DbTable,
  RedisDatabaseInfo,
} from '@lattice/protocol';
import { DB_KINDS, qualifiedName, plural } from '@lattice/protocol';
import {
  ContextMenu,
  Icon,
  IconButton,
  SearchInput,
  toggleValue,
  Tree,
  usePersistentState,
  type MenuEntry,
  type TreeNode,
} from '@lattice/ui/core';
import { KIND_ICONS } from './KindIcon';
import { useCatalog, useDb } from './store';

/** Collapse key for the pseudo group that holds connections without one. */
const UNGROUPED = '__ungrouped';

/** Groups above `group`, nearest first; a cycle ends the walk. */
function ancestorsOf(group: ConnectionGroup, groups: ConnectionGroup[]): ConnectionGroup[] {
  const chain: ConnectionGroup[] = [];
  const seen = new Set<string>([group.id]);
  let parent = groups.find((item) => item.id === group.parentId);
  while (parent && !seen.has(parent.id)) {
    chain.push(parent);
    seen.add(parent.id);
    parent = groups.find((item) => item.id === parent!.parentId);
  }
  return chain;
}

/** `Parent · Child`, so a nested group reads apart in a flat menu. */
function groupPath(group: ConnectionGroup, groups: ConnectionGroup[]): string {
  const names = ancestorsOf(group, groups)
    .reverse()
    .map((item) => item.name);
  return [...names, group.name].join(' · ');
}

/** True when `candidate` sits anywhere below `id` (so it cannot become its parent). */
function isGroupInside(id: string, candidate: ConnectionGroup, groups: ConnectionGroup[]): boolean {
  return ancestorsOf(candidate, groups).some((item) => item.id === id);
}

/** Updater that adds `key` to a persisted collapse list, or removes it. */
function toggleKey(key: string): (all: string[]) => string[] {
  return (all) => toggleValue(all, key);
}

const NO_DATABASES: RedisDatabaseInfo[] = [];
/** From this many connections on, the list gets a filter. */
const MANY = 8;

/** Memoized: it has no props, and must not render again for every key typed into a console. */
export const ConnectionSidebar = memo(function ConnectionSidebar() {
  const connections = useDb((state) => state.connections);
  const allGroups = useDb((state) => state.groups);
  const activeId = useDb((state) => state.activeId);
  const states = useDb((state) => state.states);
  const activeState = activeId ? states[activeId] : undefined;
  const catalog = useCatalog(activeId);
  const saved = useDb((state) => state.saved);
  const catalogLoading = useDb((state) => state.catalogLoading !== null && state.catalogLoading === activeId);
  const redisDatabases = useDb((state) => (activeId && state.redisDatabases[activeId]) || NO_DATABASES);
  const redisDatabase = useDb((state) => currentRedisDatabase(state));
  const loadingId = useDb((state) => state.loadingId);
  const profile = connections.find((item) => item.profile.id === activeId)?.profile;
  const [filter, setFilter] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [collapsed, setCollapsed] = usePersistentState<string[]>('lattice.db.collapsedGroups', []);
  const [savedClosed, setSavedClosed] = usePersistentState<boolean>('lattice.db.savedCollapsed', false);
  const [dbsClosed, setDbsClosed] = usePersistentState<boolean>('lattice.db.redisDbsCollapsed', false);
  const [connectionsClosed, setConnectionsClosed] = usePersistentState<boolean>(
    'lattice.db.connectionsCollapsed',
    false,
  );
  const [explorerClosed, setExplorerClosed] = usePersistentState<boolean>(
    'lattice.db.explorerCollapsed',
    false,
  );
  const [connectionFilter, setConnectionFilter] = useState('');
  const workspace = useDb((state) => state.workspace);

  // A filter flattens the list: empty group headers would hide the matches.
  const filtering = connectionFilter.trim().length > 0;
  const ungroupedCollapsed = collapsed.includes(UNGROUPED);
  const matches = useMemo(() => {
    const needle = connectionFilter.trim().toLowerCase();
    return connections.filter(({ profile: item }) => {
      if (!needle) return true;
      const group = allGroups.find((entry) => entry.id === item.groupId)?.name ?? '';
      return [item.name, item.host, item.database, item.file, DB_KINDS[item.kind].label, group].some(
        (value) => (value ?? '').toLowerCase().includes(needle),
      );
    });
  }, [connections, allGroups, connectionFilter]);

  // Project profiles live in this folder's storage, global ones in every
  // window; the sidebar keeps the two apart so the difference stays visible.
  const projectConnections = useMemo(
    () => matches.filter((item) => item.profile.scope === 'workspace'),
    [matches],
  );
  const globalConnections = useMemo(
    () => matches.filter((item) => item.profile.scope !== 'workspace'),
    [matches],
  );

  const ungrouped = useMemo(
    () =>
      globalConnections.filter(
        (item) => !item.profile.groupId || !allGroups.some((group) => group.id === item.profile.groupId),
      ),
    [globalConnections, allGroups],
  );

  const { nodes: tree, tables } = useMemo(
    () => (catalog ? buildTree(catalog, filter) : { nodes: [], tables: new Map<string, DbTable>() }),
    [catalog, filter],
  );
  const defaultExpanded = useMemo(() => {
    if (!catalog) return [];
    const preferred = catalog.schemas.find((schema) => schema.name === 'public') ?? catalog.schemas[0];
    return preferred ? [`schema:${preferred.name}`, `schema:${preferred.name}:tables`] : [];
  }, [catalog]);

  const connectionMenu = (event: MouseEvent, profileItem: ConnectionProfile, hasPassword: boolean) => {
    event.preventDefault();
    event.stopPropagation();
    const connected = !!states[profileItem.id]?.connected;
    const inProject = profileItem.scope === 'workspace';
    setMenu({
      x: event.clientX,
      y: event.clientY,
      entries: [
        loadingId === profileItem.id
          ? {
              label: 'Stop Connecting',
              icon: 'stop',
              onSelect: () => void useDb.getState().cancelConnect(profileItem.id),
            }
          : {
              label: connected ? 'Reconnect' : 'Connect',
              icon: 'play',
              onSelect: () => {
                const store = useDb.getState();
                void (connected ? store.reconnect(profileItem.id) : store.selectConnection(profileItem.id));
              },
            },
        {
          label: 'Edit Connection…',
          icon: 'edit',
          onSelect: () => useDb.getState().openDialog(profileItem, hasPassword),
        },
        {
          label: inProject ? 'Share with All Projects' : 'Keep in This Project Only',
          icon: inProject ? 'globe' : 'folder',
          disabled: !inProject && !workspace,
          onSelect: () =>
            void useDb.getState().setConnectionScope(profileItem.id, inProject ? 'global' : 'workspace'),
        },
        {
          label: 'Disconnect',
          icon: 'stop',
          disabled: !connected,
          onSelect: () => void useDb.getState().disconnect(profileItem.id),
        },
        { separator: true },
        {
          label: 'Move to Group',
          icon: 'folder',
          disabled: inProject || allGroups.length === 0,
          children: allGroups.map<MenuEntry>((group) => ({
            label: groupPath(group, allGroups),
            icon: group.icon,
            disabled: profileItem.groupId === group.id,
            onSelect: () => void useDb.getState().moveConnection(profileItem.id, group.id),
          })),
        },
        // Only a grouped connection can leave a group; an ungrouped one has no
        // move to offer.
        ...(inProject || !profileItem.groupId
          ? []
          : ([
              {
                label: 'Remove from Group',
                icon: 'close',
                onSelect: () => void useDb.getState().moveConnection(profileItem.id, null),
              },
            ] as MenuEntry[])),
        {
          label: 'New Group…',
          icon: 'plus',
          disabled: inProject,
          onSelect: () => useDb.getState().openGroupDialog(undefined, false, profileItem.id),
        },
        { separator: true },
        {
          label: 'Delete Connection…',
          icon: 'trash',
          danger: true,
          onSelect: () => void useDb.getState().deleteConnection(profileItem.id),
        },
      ],
    });
  };

  const groupMenu = (event: MouseEvent, group: ConnectionGroup) => {
    event.preventDefault();
    event.stopPropagation();
    // Ordering and nesting work among siblings, never across levels.
    const siblings = allGroups.filter((item) => (item.parentId ?? null) === (group.parentId ?? null));
    const index = siblings.findIndex((item) => item.id === group.id);
    const move = (delta: number) => {
      const next = [...siblings];
      const [item] = next.splice(index, 1);
      if (!item) return;
      next.splice(Math.max(0, index + delta), 0, item);
      void useDb.getState().reorderGroups(next.map((entry) => entry.id));
    };
    const targets = allGroups.filter(
      (item) => item.id !== group.id && !isGroupInside(group.id, item, allGroups),
    );
    setMenu({
      x: event.clientX,
      y: event.clientY,
      entries: [
        {
          label: 'New Connection',
          icon: 'plus',
          onSelect: () => useDb.getState().newConnection(undefined, group.id),
        },
        {
          label: 'New Subgroup…',
          icon: 'folder-plus',
          onSelect: () => useDb.getState().openGroupDialog(undefined, false, undefined, group.id),
        },
        {
          label: 'Edit Group…',
          icon: 'edit',
          onSelect: () => useDb.getState().openGroupDialog(group),
        },
        { separator: true },
        { label: 'Move Up', icon: 'arrow-up', disabled: index <= 0, onSelect: () => move(-1) },
        {
          label: 'Move Down',
          icon: 'arrow-down',
          disabled: index >= siblings.length - 1,
          onSelect: () => move(1),
        },
        {
          label: 'Move into Group',
          icon: 'folder',
          children: [
            {
              label: 'Top level',
              icon: 'globe',
              disabled: !group.parentId,
              onSelect: () => void useDb.getState().moveGroup(group.id, null),
            },
            ...targets.map<MenuEntry>((target) => ({
              label: groupPath(target, allGroups),
              icon: target.icon,
              onSelect: () => void useDb.getState().moveGroup(group.id, target.id),
            })),
          ],
        },
        { separator: true },
        {
          label: 'Delete Group',
          icon: 'trash',
          danger: true,
          onSelect: () => void useDb.getState().deleteGroup(group),
        },
      ],
    });
  };

  /** Connections in a group and everything below it, for the row count. */
  const subtreeCount = (id: string): number => {
    const own = globalConnections.filter((item) => item.profile.groupId === id).length;
    const children = allGroups.filter((group) => group.parentId === id);
    return own + children.reduce((sum, child) => sum + subtreeCount(child.id), 0);
  };

  const renderGroups = (parentId: string | null, depth: number): ReactNode =>
    allGroups
      .filter((group) => (group.parentId ?? null) === parentId)
      .map((group) => {
        const items = globalConnections.filter((item) => item.profile.groupId === group.id);
        const children = allGroups.filter((item) => item.parentId === group.id);
        const isCollapsed = collapsed.includes(group.id);
        return (
          <div className="db-conn-group" key={group.id}>
            <div
              className="db-conn-group-head"
              style={{ paddingLeft: 8 + depth * 14 }}
              onContextMenu={(event) => groupMenu(event, group)}
            >
              <button
                type="button"
                className="db-group-toggle"
                aria-expanded={!isCollapsed}
                title={
                  group.description
                    ? `${group.name} — ${group.description}`
                    : `${isCollapsed ? 'Expand' : 'Collapse'} ${group.name}`
                }
                onClick={() => setCollapsed(toggleKey(group.id))}
              >
                <Icon name={isCollapsed ? 'chevron-right' : 'chevron-down'} size={11} />
                <span
                  className="db-group-icon"
                  style={
                    group.color
                      ? {
                          color: group.color,
                          borderColor: `color-mix(in srgb, ${group.color} 45%, transparent)`,
                          background: `color-mix(in srgb, ${group.color} 14%, transparent)`,
                        }
                      : undefined
                  }
                >
                  <Icon name={group.icon} size={11} />
                </span>
                <span className="db-group-name">{group.name}</span>
              </button>
              <span className="db-group-actions">
                <IconButton
                  icon="plus"
                  label={`New connection in ${group.name}`}
                  size={11}
                  onClick={() => useDb.getState().newConnection(undefined, group.id)}
                />
                <IconButton
                  icon="edit"
                  label={`Edit group ${group.name}`}
                  size={11}
                  onClick={() => useDb.getState().openGroupDialog(group)}
                />
              </span>
              <span className="count">{subtreeCount(group.id)}</span>
            </div>
            {!isCollapsed && (
              <>
                {items.map((item) => renderConnection(item))}
                {renderGroups(group.id, depth + 1)}
                {items.length === 0 && children.length === 0 && (
                  <div className="db-group-empty">
                    <span>No connections yet</span>
                  </div>
                )}
              </>
            )}
          </div>
        );
      });

  const renderConnection = ({ profile: item, hasPassword }: ConnectionSummary) => {
    const active = activeId === item.id;
    const connected = !!states[item.id]?.connected;
    return (
      <div
        key={item.id}
        className={`db-conn-row ${active ? 'active' : ''}`}
        title={[
          item.file ?? `${item.host}:${item.port}`,
          item.scope === 'workspace' && 'In this project only',
          !hasPassword && !item.file && 'No saved password',
        ]
          .filter(Boolean)
          .join('\n')}
        role="button"
        tabIndex={0}
        onClick={() => void useDb.getState().selectConnection(item.id)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') void useDb.getState().selectConnection(item.id);
        }}
        onContextMenu={(event) => connectionMenu(event, item, hasPassword)}
      >
        <span
          className={`db-conn-dot ${connected ? 'on' : ''}`}
          style={item.color ? { background: item.color } : undefined}
        />
        <Icon
          name={item.icon ?? KIND_ICONS[item.kind]}
          size={14}
          className={`db-kind-${item.kind}`}
          style={item.icon && item.color ? { color: item.color } : undefined}
        />
        <span className="name">{item.name}</span>
        {loadingId === item.id ? (
          <span className="db-conn-connecting">
            <span className="lat-spinner small" />
            <IconButton
              icon="stop"
              className="danger"
              label={`Stop connecting to ${item.name}`}
              size={10}
              onClick={(event) => {
                event.stopPropagation();
                void useDb.getState().cancelConnect(item.id);
              }}
              onKeyDown={(event) => event.stopPropagation()}
            />
          </span>
        ) : (
          <span className="sub">{item.kind === 'redis' ? `:${item.port}` : (item.database ?? '')}</span>
        )}
        {item.readOnly && <Icon name="lock" size={10} className="lock" aria-label="Read-only" />}
      </div>
    );
  };

  const refresh = () => {
    if (activeId) void useDb.getState().refreshCatalog(activeId);
  };

  const nodeMenu = (node: TreeNode, event: MouseEvent) => {
    const table = tables.get(node.id);
    if (!activeId) return;
    if (!table) {
      setMenu({
        x: event.clientX,
        y: event.clientY,
        entries: [
          {
            label: 'New Console',
            icon: 'terminal',
            onSelect: () => useDb.getState().openConsole(),
          },
          {
            label: 'Refresh Catalog',
            icon: 'refresh',
            onSelect: refresh,
          },
        ],
      });
      return;
    }
    const { schema, name } = table;
    const qualified = qualifiedName(schema, name);
    setMenu({
      x: event.clientX,
      y: event.clientY,
      entries: [
        {
          label: 'Open Data',
          icon: 'table',
          onSelect: () => useDb.getState().openTable(activeId, schema, name),
        },
        {
          label: 'New Console',
          icon: 'terminal',
          onSelect: () => useDb.getState().openConsole(`select * from ${qualified} limit 100;`),
        },
        { separator: true },
        {
          label: 'Show DDL',
          icon: 'code',
          onSelect: () => void useDb.getState().openDdl(activeId, schema, name),
        },
        {
          label: 'Copy Qualified Name',
          icon: 'copy',
          onSelect: () => void useDb.getState().copy(qualified),
        },
        { separator: true },
        {
          label: 'Refresh Catalog',
          icon: 'refresh',
          onSelect: refresh,
        },
      ],
    });
  };

  return (
    <>
      <aside className="db-sidebar">
        <div className="lat-side-head">
          <button
            type="button"
            className="db-section-toggle"
            aria-expanded={!connectionsClosed}
            title={`${connectionsClosed ? 'Expand' : 'Collapse'} the connection list`}
            onClick={() => setConnectionsClosed(!connectionsClosed)}
          >
            <Icon name={connectionsClosed ? 'chevron-right' : 'chevron-down'} size={11} />
            <span>Connections</span>
          </button>
          <span className="grow" />
          <IconButton
            icon="import"
            label="Import from another client"
            size={13}
            onClick={() => void useDb.getState().openImport()}
          />
          <IconButton
            icon="folder-plus"
            label="New group"
            size={13}
            onClick={() => useDb.getState().openGroupDialog()}
          />
          <IconButton
            icon="plus"
            label="New connection"
            size={13}
            onClick={() => useDb.getState().openDialog()}
          />
        </div>
        {!connectionsClosed && (connections.length >= MANY || connectionFilter) && (
          <div className="db-connections-filter">
            <SearchInput
              value={connectionFilter}
              onChange={setConnectionFilter}
              placeholder="Filter connections"
            />
          </div>
        )}
        {!connectionsClosed && (
          <div className="db-connections">
            {filtering && matches.length > 0 && matches.map((item) => renderConnection(item))}
            {filtering && matches.length === 0 && (
              <div className="db-connections-empty">No connection matches this filter.</div>
            )}

            {!filtering && projectConnections.length > 0 && (
              <div className="db-conn-group">
                <div className="db-conn-group-head">
                  <span
                    className="db-group-toggle static"
                    title={`Saved in this project only${workspace ? ` (${workspace})` : ''}`}
                  >
                    <Icon name="folder" size={11} />
                    <span className="db-group-name">{workspace ?? 'This project'}</span>
                  </span>
                  <span className="count">{projectConnections.length}</span>
                </div>
                {projectConnections.map((item) => renderConnection(item))}
              </div>
            )}

            {!filtering && allGroups.length === 0 && globalConnections.map((item) => renderConnection(item))}

            {!filtering && renderGroups(null, 0)}

            {!filtering && allGroups.length > 0 && ungrouped.length > 0 && (
              <div className="db-conn-group">
                <div className="db-conn-group-head">
                  <button
                    type="button"
                    className="db-group-toggle"
                    aria-expanded={!ungroupedCollapsed}
                    title={`${ungroupedCollapsed ? 'Expand' : 'Collapse'} ungrouped connections`}
                    onClick={() => setCollapsed(toggleKey(UNGROUPED))}
                  >
                    <Icon name={ungroupedCollapsed ? 'chevron-right' : 'chevron-down'} size={11} />
                    <span className="db-group-name">Ungrouped</span>
                  </button>
                  <span className="count">{ungrouped.length}</span>
                </div>
                {!ungroupedCollapsed && ungrouped.map((item) => renderConnection(item))}
              </div>
            )}

            {connections.length === 0 && (
              <button
                type="button"
                className="lat-btn primary db-first-connection"
                onClick={() => useDb.getState().openDialog()}
              >
                <Icon name="plus" size={13} /> New Connection
              </button>
            )}
          </div>
        )}

        {saved.length > 0 && (
          <>
            <button
              type="button"
              className="lat-side-head db-saved-head collapsible"
              aria-expanded={!savedClosed}
              title={`${savedClosed ? 'Expand' : 'Collapse'} saved queries`}
              onClick={() => setSavedClosed(!savedClosed)}
            >
              <Icon name={savedClosed ? 'chevron-right' : 'chevron-down'} size={11} />
              <span>Saved queries</span>
              <span className="grow" />
              <span className="count">{saved.length}</span>
            </button>
            {!savedClosed && (
              <div className="db-saved-list">
                {saved.map((query) => (
                  <div
                    key={query.id}
                    className="db-saved-row"
                    title={`${query.name}\n${query.sql}\n${savedOwner(query.connectionId, connections)}\nSaved ${savedAge(query.createdAt)}`}
                    role="button"
                    tabIndex={0}
                    onClick={(event) => {
                      // The second click of a double click must not open a second console.
                      if (event.detail <= 1) useDb.getState().openSaved(query);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') useDb.getState().openSaved(query);
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault();
                      setMenu({
                        x: event.clientX,
                        y: event.clientY,
                        entries: [
                          {
                            label: 'Open in New Console',
                            icon: 'terminal',
                            onSelect: () => useDb.getState().openSaved(query),
                          },
                          {
                            label: 'Rename…',
                            icon: 'edit',
                            onSelect: () => void useDb.getState().renameSaved(query),
                          },
                          {
                            label: 'Copy SQL',
                            icon: 'copy',
                            onSelect: () => void useDb.getState().copy(query.sql),
                          },
                          { separator: true },
                          {
                            label: 'Delete',
                            icon: 'trash',
                            danger: true,
                            onSelect: () => void useDb.getState().deleteSaved(query),
                          },
                        ],
                      });
                    }}
                  >
                    <span className="db-saved-icon">
                      <Icon name="code" size={11} />
                    </span>
                    <span className="db-saved-body">
                      <span className="db-saved-name">{query.name}</span>
                      <span className="db-saved-sql">{sqlPreview(query.sql)}</span>
                      <span className="db-saved-sub">
                        {savedOwner(query.connectionId, connections)}
                        <span className="dot">·</span>
                        {savedAge(query.createdAt)}
                      </span>
                    </span>
                    <span className="db-saved-run" title="Open in a new console">
                      <Icon name="terminal" size={10} />
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {profile && DB_KINDS[profile.kind].family === 'sql' && activeState?.connected && (
          <>
            <div className="lat-side-head db-explorer-head">
              <button
                type="button"
                className="db-section-toggle"
                aria-expanded={!explorerClosed}
                title={`${explorerClosed ? 'Expand' : 'Collapse'} the catalog explorer`}
                onClick={() => setExplorerClosed(!explorerClosed)}
              >
                <Icon name={explorerClosed ? 'chevron-right' : 'chevron-down'} size={11} />
                <span>Explorer</span>
              </button>
              <span className="grow" />
              {catalogLoading && <span className="lat-spinner small" />}
              <IconButton icon="refresh" label="Refresh catalog" size={12} onClick={refresh} />
            </div>
            {!explorerClosed && (
              <div className="db-explorer-filter">
                <SearchInput value={filter} onChange={setFilter} placeholder="Filter objects" />
              </div>
            )}
            {!explorerClosed && (
              <div className="db-explorer">
                <Tree
                  key={activeId ?? 'no-connection'}
                  nodes={tree}
                  selectedId={selectedNode}
                  onSelect={(node) => setSelectedNode(node.id)}
                  onDoubleClick={(node) => {
                    const table = tables.get(node.id);
                    if (table && activeId) {
                      useDb.getState().openTable(activeId, table.schema, table.name);
                    }
                  }}
                  onContextMenu={nodeMenu}
                  defaultExpanded={defaultExpanded}
                  emptyLabel={catalogLoading ? 'Loading catalog…' : 'No matching objects'}
                />
              </div>
            )}
          </>
        )}

        {profile?.kind === 'redis' && activeState?.connected && (
          <>
            <div className="lat-side-head db-explorer-head">
              <button
                type="button"
                className="db-dbs-toggle"
                aria-expanded={!dbsClosed}
                title={`${dbsClosed ? 'Expand' : 'Collapse'} the Redis databases`}
                onClick={() => setDbsClosed(!dbsClosed)}
              >
                <Icon name={dbsClosed ? 'chevron-right' : 'chevron-down'} size={11} />
                <span>Databases</span>
              </button>
              <span className="grow" />
              <IconButton
                icon="refresh"
                label="Refresh databases"
                size={12}
                onClick={() => activeId && void useDb.getState().refreshRedisDatabases(activeId)}
              />
            </div>
            {!dbsClosed && (
              <div className="lat-side-body db-redis-dbs">
                {redisDatabases.map((db) => (
                  <div
                    key={db.index}
                    className={`db-redis-db ${db.index === redisDatabase ? 'active' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => activeId && void useDb.getState().openRedis(activeId, db.index)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && activeId)
                        void useDb.getState().openRedis(activeId, db.index);
                    }}
                  >
                    <Icon name="layers" size={13} />
                    <span>db{db.index}</span>
                    <span className="count">{db.keys}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </aside>
      {menu && <ContextMenu x={menu.x} y={menu.y} entries={menu.entries} onClose={() => setMenu(null)} />}
    </>
  );
});

/** The database of the key browser on screen, or the one the connection starts in. */
export function currentRedisDatabase(state: ReturnType<typeof useDb.getState>): number {
  const tab = state.tabs.find((item) => item.id === state.activeTabId);
  if (tab && 'db' in tab && tab.connectionId === state.activeId) return tab.db;
  const browser = state.tabs.find((item) => item.kind === 'redis' && item.connectionId === state.activeId);
  if (browser?.kind === 'redis') return browser.db;
  return state.connections.find((item) => item.profile.id === state.activeId)?.profile.redisDatabase ?? 0;
}

const estimate = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

/** Tree nodes of a catalog, with the table behind each node; names may hold any character. */
function buildTree(catalog: DbCatalog, filter: string): { nodes: TreeNode[]; tables: Map<string, DbTable> } {
  const byNode = new Map<string, DbTable>();
  const tableNodeId = (table: DbTable): string => {
    const id = `table:${JSON.stringify([table.schema, table.name])}`;
    byNode.set(id, table);
    return id;
  };
  const needle = filter.trim().toLowerCase();
  const match = (name: string) => !needle || name.toLowerCase().includes(needle);
  const nodes = catalog.schemas.map((schema): TreeNode => {
    const tables = schema.tables.filter(
      (table) =>
        table.kind === 'table' || table.kind === 'partitioned-table' || table.kind === 'foreign-table',
    );
    const views = schema.tables.filter(
      (table) => table.kind === 'view' || table.kind === 'materialized-view',
    );
    const functions = schema.functions;
    const visibleTables = tables.filter((table) => match(table.name));
    const visibleViews = views.filter((table) => match(table.name));
    const visibleFunctions = functions.filter((fn) => match(fn.name));
    const tableNodes: TreeNode[] = visibleTables.map((table) => ({
      id: tableNodeId(table),
      label: table.name,
      icon: 'table',
      iconColor: 'var(--lat-blue)',
      desc: table.columns.some((column) => column.isPrimaryKey)
        ? plural(table.columns.length, 'column')
        : 'no key',
      meta: table.rowEstimate && table.rowEstimate > 0 ? estimate.format(table.rowEstimate) : undefined,
      title: table.comment ?? table.name,
    }));
    const viewNodes: TreeNode[] = visibleViews.map((view) => ({
      id: tableNodeId(view),
      label: view.name,
      icon: 'eye',
      iconColor: 'var(--lat-purple)',
      desc: plural(view.columns.length, 'column'),
      meta: 'view',
    }));
    const functionNodes: TreeNode[] = visibleFunctions.map((fn) => ({
      // Overloads share a name.
      id: `fn:${JSON.stringify([schema.name, fn.name, fn.signature])}`,
      label: fn.name,
      icon: 'code',
      iconColor: 'var(--lat-amber)',
      desc: fn.kind,
      meta: fn.signature ? `(${fn.signature})` : undefined,
    }));
    const children: TreeNode[] = [];
    if (tableNodes.length > 0) {
      children.push({
        id: `schema:${schema.name}:tables`,
        label: 'Tables',
        icon: 'table',
        meta: String(tableNodes.length),
        children: tableNodes,
      });
    }
    if (viewNodes.length > 0) {
      children.push({
        id: `schema:${schema.name}:views`,
        label: 'Views',
        icon: 'eye',
        meta: String(viewNodes.length),
        children: viewNodes,
      });
    }
    if (functionNodes.length > 0) {
      children.push({
        id: `schema:${schema.name}:functions`,
        label: 'Functions',
        icon: 'code',
        meta: String(functionNodes.length),
        children: functionNodes,
      });
    }
    return {
      id: `schema:${schema.name}`,
      label: schema.name,
      icon: 'folder',
      desc: schema.name === 'public' ? 'default' : undefined,
      children,
    };
  });
  return { nodes, tables: byNode };
}

/** One-line SQL preview, safe for the 268px sidebar. */
function sqlPreview(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().slice(0, 72);
}

function savedOwner(connectionId: string | undefined, connections: ConnectionSummary[]): string {
  if (!connectionId) return 'Any connection';
  return connections.find((item) => item.profile.id === connectionId)?.profile.name ?? 'Any connection';
}

function savedAge(createdAt: number): string {
  const days = Math.floor((Date.now() - createdAt) / 86_400_000);
  if (days <= 0) return 'saved today';
  if (days === 1) return '1d ago';
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return months <= 1 ? '1mo ago' : `${months}mo ago`;
}
