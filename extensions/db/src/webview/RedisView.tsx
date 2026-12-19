import { useEffect, useMemo, useState } from 'react';
import { GROUP_COLORS, type RedisEdit } from '@lattice/protocol';
import {
  Button,
  ContextMenu,
  EmptyState,
  Icon,
  IconButton,
  Loading,
  SearchInput,
  TextInput,
  toggleValue,
  useNarrowPanel,
  usePersistentState,
  type MenuEntry,
} from '@lattice/ui/core';
import type { RedisTab } from './store';
import { useDb } from './store';

/** A stable swatch per key prefix, from the palette the sidebar groups share. */
function groupColor(prefix: string): string {
  let hash = 0;
  for (let index = 0; index < prefix.length; index++) hash = (hash * 31 + prefix.charCodeAt(index)) % 997;
  return GROUP_COLORS[hash % GROUP_COLORS.length]!;
}

export function RedisView({ tab }: { tab: RedisTab }) {
  const [stringValue, setStringValue] = useState('');
  const [newKey, setNewKey] = useState<string | null>(null);
  const [separator, setSeparator] = usePersistentState('lattice.db.redisGroupSeparator', ':');
  const [expanded, setExpanded] = usePersistentState<string[]>('lattice.db.redisExpanded', []);
  // Filtering a million scanned keys per keystroke stutters; settle first.
  const [containsInput, setContainsInput] = useState('');
  const contains = useDelayedValue(containsInput, 150);
  const [ttlFilter, setTtlFilter] = useState<'any' | 'expiring' | 'persistent'>('any');
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null);
  const value = tab.value;
  const { ref: panesRef, narrow } = useNarrowPanel();

  useEffect(() => {
    setStringValue(value?.data.kind === 'string' ? value.data.value : '');
    setNewKey(null);
  }, [value?.key, value?.data]);

  const selected = tab.selectedKey;
  const visible = useMemo(() => {
    const needle = contains.trim().toLowerCase();
    return tab.keys.filter((key) => {
      if (needle && !key.key.toLowerCase().includes(needle)) return false;
      if (ttlFilter === 'expiring' && key.ttl < 0) return false;
      if (ttlFilter === 'persistent' && key.ttl >= 0) return false;
      return true;
    });
  }, [tab.keys, contains, ttlFilter]);
  // Keys become a tree on the separator: folders first, leaves only when the
  // branch is opened, so a million-key database does not dump every key.
  const tree = useMemo(() => buildKeyTree(visible, separator), [visible, separator]);
  // While a filter is active every branch opens, otherwise a match could hide
  // inside a collapsed folder and the list would look empty.
  const forceOpen = contains.trim().length > 0 || ttlFilter !== 'any';
  const toggleBranch = (path: string) => setExpanded((all) => toggleValue(all, path));
  const edit = (change: RedisEdit) => void useDb.getState().redisEdit(tab.id, change);
  const applyTtl = () => {
    const draft = tab.ttlDraft.trim();
    if (!draft) return;
    const ttl = Number(draft);
    if (!Number.isFinite(ttl) || ttl < 0) {
      useDb.getState().toast('warning', 'Enter a TTL in seconds, or use Persist.');
      return;
    }
    void useDb.getState().redisSetTtl(tab.id, Math.floor(ttl));
  };

  return (
    <div className={`db-redis ${narrow ? 'narrow' : ''}`} ref={panesRef}>
      <div className="db-redis-keys">
        <div className="db-redis-filter">
          <SearchInput
            value={tab.filter === '*' ? '' : tab.filter}
            onChange={(filter) => useDb.getState().setRedisFilter(tab.id, filter || '*')}
            placeholder="MATCH pattern, e.g. svc:*:cache"
          />
        </div>
        <div className="db-redis-typebar">
          <div className="db-redis-typebar-row">
            <select
              className="lat-select"
              value={tab.typeFilter}
              title="Only keys of this type"
              onChange={(event) => useDb.getState().setRedisType(tab.id, event.target.value)}
            >
              <option value="">All types</option>
              <option value="string">string</option>
              <option value="hash">hash</option>
              <option value="list">list</option>
              <option value="set">set</option>
              <option value="zset">zset</option>
              <option value="stream">stream</option>
            </select>
            <select
              className="lat-select"
              value={ttlFilter}
              title="Only keys with or without an expiry"
              onChange={(event) => setTtlFilter(event.target.value as 'any' | 'expiring' | 'persistent')}
            >
              <option value="any">Any TTL</option>
              <option value="expiring">Expiring</option>
              <option value="persistent">Persistent</option>
            </select>
            <select
              className="lat-select db-group-sep"
              value={separator}
              title="Separator the key tree splits on"
              onChange={(event) => setSeparator(event.target.value)}
            >
              <option value=":">Tree :</option>
              <option value="/">Tree /</option>
              <option value=".">Tree .</option>
              <option value="-">Tree -</option>
              <option value="">Flat</option>
            </select>
          </div>
          <div className="db-redis-typebar-row">
            <input
              className="db-kv-input db-key-contains"
              value={containsInput}
              placeholder="Keys containing…"
              onChange={(event) => setContainsInput(event.target.value)}
            />
            <button
              type="button"
              className="lat-btn"
              disabled={tab.loading}
              title="Run the scan again"
              onClick={() => void useDb.getState().redisLoad(tab.id, true)}
            >
              {tab.loading ? 'Scanning…' : 'Scan'}
            </button>
            <button
              type="button"
              className="lat-btn"
              disabled={tab.filter.trim() === '' || tab.filter.trim() === '*' || tab.dbSearch?.loading}
              title="Run this MATCH pattern against every Redis database"
              onClick={() => void useDb.getState().redisSearchAll(tab.id)}
            >
              <Icon name="search" size={12} /> All DBs
            </button>
          </div>
          <div className="db-redis-typebar-row">
            <span className="db-key-count">
              {visible.length} of {tab.keys.length} keys
            </span>
            {(contains || ttlFilter !== 'any' || (tab.filter && tab.filter !== '*')) && (
              <button
                type="button"
                className="lat-btn"
                title="Clear the filters"
                onClick={() => {
                  setContainsInput('');
                  setTtlFilter('any');
                  useDb.getState().setRedisFilter(tab.id, '*');
                }}
              >
                <Icon name="close" size={11} /> Clear
              </button>
            )}
          </div>
        </div>
        {tab.dbSearch && (
          <div className="db-key-search">
            <div className="db-key-search-head">
              <Icon name="search" size={12} />
              <span className="pattern">{tab.dbSearch.pattern}</span>
              <span className="grow" />
              <span className="count">
                {tab.dbSearch.loading
                  ? 'Searching…'
                  : `${tab.dbSearch.hits.length} keys · ${tab.dbSearch.databasesScanned} dbs`}
              </span>
              <IconButton
                icon="close"
                label="Back to this database"
                size={11}
                onClick={() => useDb.getState().closeRedisSearch(tab.id)}
              />
            </div>
            <div className="db-key-list">
              {tab.dbSearch.hits.map((hit) => (
                <div
                  key={`${hit.db}:${hit.key}`}
                  className="db-key-row"
                  title={`db${hit.db} · ${hit.key}`}
                  onClick={() => void useDb.getState().openKeyInDatabase(tab.id, hit.db, hit.key)}
                >
                  <span className="db-key-db">db{hit.db}</span>
                  <Icon name="key" size={11} className={`db-key-type ${hit.type}`} />
                  <span className="name">{hit.key}</span>
                  <span className="type">{hit.type}</span>
                  {hit.ttl >= 0 && <span className="ttl">{hit.ttl}s</span>}
                </div>
              ))}
              {!tab.dbSearch.loading && tab.dbSearch.hits.length === 0 && (
                <EmptyState
                  icon="search"
                  title="No key matches in any database"
                  hint="The pattern is matched with SCAN, which sees only the keys it walked; try a broader one."
                />
              )}
              {tab.dbSearch.truncated && (
                <div className="db-key-search-note">Stopped early — narrow the pattern to see the rest.</div>
              )}
            </div>
          </div>
        )}
        <div className="db-key-list" hidden={!!tab.dbSearch}>
          {tree.map((node) => (
            <KeyBranch
              key={node.path}
              node={node}
              depth={0}
              separator={separator}
              expanded={expanded}
              forceOpen={forceOpen}
              onToggle={toggleBranch}
              selected={selected}
              onSelect={(key) => void useDb.getState().redisSelectKey(tab.id, key)}
              onMenu={(event, key) => {
                event.preventDefault();
                setMenu({ x: event.clientX, y: event.clientY, entries: keyMenuEntries(tab.id, key) });
              }}
            />
          ))}
          {visible.length === 0 && !tab.loading && (
            <EmptyState
              icon="key"
              title={tab.keys.length === 0 ? 'No keys in this database' : 'No key matches the filters'}
              hint={
                tab.keys.length === 0
                  ? 'Create a key, or point this connection at another Redis database.'
                  : 'The MATCH pattern and the filters apply to the keys already scanned; clear them or scan again.'
              }
              action={
                <button
                  type="button"
                  className="lat-btn secondary"
                  title="Scan this database again"
                  onClick={() => void useDb.getState().redisLoad(tab.id, true)}
                >
                  Scan again
                </button>
              }
            />
          )}
          {!tab.done && (
            <button
              type="button"
              className="db-load-more"
              disabled={tab.loading}
              onClick={() => void useDb.getState().redisLoad(tab.id)}
            >
              {tab.loading ? 'Scanning…' : 'Load more keys'}
            </button>
          )}
        </div>
      </div>

      <div className="db-redis-value">
        {!selected ? (
          <EmptyState icon="key" title="Select a key" hint="Its type, TTL and value will appear here." />
        ) : tab.valueLoading ? (
          <Loading label="Loading key…" />
        ) : value ? (
          <>
            <div className="db-redis-value-head">
              <Icon name="key" size={14} />
              {newKey === null ? (
                <span className="db-redis-key" title={value.key}>
                  {value.key}
                </span>
              ) : (
                <TextInput
                  autoFocus
                  value={newKey}
                  onChange={(event) => setNewKey(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      void useDb.getState().redisRename(tab.id, value.key, newKey);
                      setNewKey(null);
                    } else if (event.key === 'Escape') setNewKey(null);
                  }}
                />
              )}
              <span className={`db-redis-type ${value.type}`}>{value.type}</span>
              <span className="grow" />
              <IconButton icon="edit" label="Rename key" onClick={() => setNewKey(value.key)} />
              <IconButton
                icon="trash"
                label="Delete key"
                className="danger"
                onClick={() => void useDb.getState().redisDelete(tab.id, value.key)}
              />
            </div>

            <div className="db-redis-meta">
              <span>
                TTL
                <TextInput
                  className="db-ttl-input"
                  value={tab.ttlDraft}
                  placeholder="no expiry"
                  onChange={(event) =>
                    useDb.getState().updateTab(tab.id, { ttlDraft: event.target.value } as never)
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') applyTtl();
                  }}
                />
                <button type="button" className="lat-btn" onClick={applyTtl}>
                  Set
                </button>
                <button
                  type="button"
                  className="lat-btn"
                  onClick={() => {
                    useDb.getState().updateTab(tab.id, { ttlDraft: '' } as never);
                    void useDb.getState().redisSetTtl(tab.id, 0);
                  }}
                >
                  Persist
                </button>
              </span>
              {value.memoryBytes !== undefined && <span>Memory {formatBytes(value.memoryBytes)}</span>}
              {value.encoding && <span>Encoding {value.encoding}</span>}
              {value.truncated && <span className="db-warning">truncated</span>}
            </div>

            <div className="db-redis-data">
              {value.data.kind === 'string' && (
                <>
                  <textarea
                    className="lat-textarea db-redis-string"
                    value={stringValue}
                    onChange={(event) => setStringValue(event.target.value)}
                    spellCheck={false}
                  />
                  <div className="db-redis-save">
                    <Button
                      variant="primary"
                      icon="check"
                      disabled={value.truncated || value.binary}
                      title={
                        value.truncated
                          ? 'The value is truncated; saving would drop the rest.'
                          : value.binary
                            ? 'The value is binary; saving it as text would corrupt it.'
                            : undefined
                      }
                      onClick={() =>
                        void useDb.getState().redisSave(tab.id, { kind: 'string', value: stringValue })
                      }
                    >
                      Save String
                    </Button>
                  </div>
                </>
              )}
              {value.data.kind === 'hash' && (
                <div className="db-kv-table">
                  {value.data.entries.map(([field, fieldValue]) => (
                    <div className="db-kv-row" key={field}>
                      <span className="field">{field}</span>
                      <EditableValue
                        value={fieldValue}
                        onSave={(next) => edit({ op: 'hashSet', key: value.key, field, value: next })}
                        onRemove={() => edit({ op: 'hashDelete', key: value.key, field })}
                      />
                    </div>
                  ))}
                  <AddRow
                    one="field"
                    two="value"
                    onAdd={(field, next) => {
                      if (field.trim())
                        edit({ op: 'hashSet', key: value.key, field: field.trim(), value: next });
                    }}
                  />
                </div>
              )}
              {value.data.kind === 'list' && (
                <div className="db-kv-table">
                  {value.data.values.map((item, index) => (
                    <div className="db-kv-row" key={index}>
                      <span className="field">{index}</span>
                      <EditableValue
                        value={item}
                        onSave={(next) =>
                          edit({ op: 'listSet', key: value.key, index, value: next, expected: item })
                        }
                        onRemove={() => edit({ op: 'listRemove', key: value.key, index, expected: item })}
                      />
                    </div>
                  ))}
                  <AddRow
                    one="push to tail"
                    onAdd={(item) => {
                      if (item) edit({ op: 'listPush', key: value.key, value: item, position: 'tail' });
                    }}
                  />
                </div>
              )}
              {value.data.kind === 'set' && (
                <div className="db-kv-table">
                  {value.data.values.map((item) => (
                    <div className="db-kv-row" key={item}>
                      <span className="field">member</span>
                      <EditableValue
                        value={item}
                        onSave={(next) => {
                          if (!next || next === item) return;
                          void (async () => {
                            await useDb.getState().redisEdit(tab.id, {
                              op: 'setAdd',
                              key: value.key,
                              member: next,
                            });
                            await useDb.getState().redisEdit(tab.id, {
                              op: 'setRemove',
                              key: value.key,
                              member: item,
                            });
                          })();
                        }}
                        onRemove={() => edit({ op: 'setRemove', key: value.key, member: item })}
                      />
                    </div>
                  ))}
                  <AddRow
                    one="new member"
                    onAdd={(member) => {
                      if (member) edit({ op: 'setAdd', key: value.key, member });
                    }}
                  />
                </div>
              )}
              {value.data.kind === 'zset' && (
                <div className="db-kv-table">
                  {value.data.values.map((item) => (
                    <div className="db-kv-row" key={item.value}>
                      <EditableValue
                        className="field score"
                        value={item.score}
                        onSave={(next) => {
                          const raw = next.trim();
                          if (!raw) return;
                          const score = Number(raw);
                          if (!Number.isFinite(score)) {
                            useDb.getState().toast('warning', 'Score must be a number.');
                            return;
                          }
                          edit({ op: 'zsetSet', key: value.key, member: item.value, score });
                        }}
                      />
                      <span className="value row-value">
                        <span className="db-kv-text" title={item.value}>
                          {item.value}
                        </span>
                        <button
                          type="button"
                          className="lat-iconbtn db-kv-remove"
                          title="Remove member"
                          onClick={() => edit({ op: 'zsetRemove', key: value.key, member: item.value })}
                        >
                          <Icon name="trash" size={11} />
                        </button>
                      </span>
                    </div>
                  ))}
                  <AddRow
                    one="member"
                    two="score"
                    onAdd={(member, score) => {
                      const raw = score.trim();
                      const scoreValue = Number(raw);
                      if (!member || !raw) {
                        useDb.getState().toast('warning', 'A member and a numeric score are required.');
                        return;
                      }
                      if (!Number.isFinite(scoreValue)) {
                        useDb.getState().toast('warning', 'Score must be a number.');
                        return;
                      }
                      edit({ op: 'zsetSet', key: value.key, member, score: scoreValue });
                    }}
                  />
                </div>
              )}
              {value.data.kind === 'stream' && (
                <div className="db-kv-table">
                  {value.data.entries.map((entry) => (
                    <div className="db-stream-entry" key={entry.id}>
                      <div className="db-kv-row db-stream-id">
                        <span className="field">id</span>
                        <span className="value">{entry.id}</span>
                      </div>
                      {entry.fields.map(([field, fieldValue]) => (
                        <div className="db-kv-row" key={`${entry.id}:${field}`}>
                          <span className="field">{field}</span>
                          <span className="value">{fieldValue}</span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
              {value.data.kind === 'none' && <EmptyState icon="key" title="Key no longer exists" />}
            </div>
          </>
        ) : (
          <EmptyState icon="key" title="Key not found" />
        )}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} entries={menu.entries} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** Context menu for one key row; actions resolve through the store at click time. */
/** A value that trails the input by `delay` ms. */
function useDelayedValue<T>(value: T, delay: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

export interface RedisKeyNode {
  /** Last separator segment, the label this node shows. */
  name: string;
  /** Full prefix path, the key for the expanded set. */
  path: string;
  folders: RedisKeyNode[];
  /** Keys that end exactly at this prefix. */
  keys: Array<{ key: string; type: string; ttl: number }>;
  count: number;
}

/** Splits keys on the separator into a folder tree, sorted folders first. */
export function buildKeyTree(
  keys: Array<{ key: string; type: string; ttl: number }>,
  separator: string,
): RedisKeyNode[] {
  const root: RedisKeyNode = { name: '', path: '', folders: [], keys: [], count: 0 };
  for (const entry of keys) {
    const parts = separator ? entry.key.split(separator) : [entry.key];
    let node = root;
    node.count += 1;
    for (let index = 0; index < parts.length - 1; index += 1) {
      const name = parts[index]!;
      const path = node.path ? `${node.path}${separator}${name}` : name;
      let next = node.folders.find((folder) => folder.path === path);
      if (!next) {
        next = { name, path, folders: [], keys: [], count: 0 };
        node.folders.push(next);
      }
      next.count += 1;
      node = next;
    }
    node.keys.push(entry);
  }
  const sort = (node: RedisKeyNode): void => {
    node.folders.sort((a, b) => a.name.localeCompare(b.name));
    node.keys.sort((a, b) => a.key.localeCompare(b.key));
    node.folders.forEach(sort);
  };
  sort(root);
  return root.folders;
}

function KeyBranch({
  node,
  depth,
  separator,
  expanded,
  forceOpen,
  onToggle,
  selected,
  onSelect,
  onMenu,
}: {
  node: RedisKeyNode;
  depth: number;
  separator: string;
  expanded: string[];
  forceOpen?: boolean;
  onToggle: (path: string) => void;
  selected: string | null;
  onSelect: (key: string) => void;
  onMenu: (event: React.MouseEvent, key: string) => void;
}) {
  const open = forceOpen || expanded.includes(node.path);
  return (
    <>
      <div className="db-key-group">
        <button
          type="button"
          className="db-key-group-head"
          aria-expanded={open}
          style={{ paddingLeft: 6 + depth * 14 }}
          title={`${node.path}${separator}…`}
          onClick={() => onToggle(node.path)}
        >
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={11} />
          <span className="db-key-group-dot" style={{ background: groupColor(node.path) }} />
          <span className="name">{node.name}</span>
          <span className="count">{node.count}</span>
        </button>
        {open && (
          <>
            {node.folders.map((folder) => (
              <KeyBranch
                key={folder.path}
                node={folder}
                depth={depth + 1}
                separator={separator}
                expanded={expanded}
                forceOpen={forceOpen}
                onToggle={onToggle}
                selected={selected}
                onSelect={onSelect}
                onMenu={onMenu}
              />
            ))}
            {node.keys.map((key) => (
              <div
                key={key.key}
                className={`db-key-row ${selected === key.key ? 'selected' : ''}`}
                style={{ paddingLeft: 22 + (depth + 1) * 14 }}
                onClick={() => onSelect(key.key)}
                onContextMenu={(event) => onMenu(event, key.key)}
                title={key.key}
              >
                <Icon name="key" size={11} className={`db-key-type ${key.type}`} />
                <span className="name">
                  {key.key.slice(node.path ? node.path.length + separator.length : 0)}
                </span>
                <span className="type">{key.type}</span>
                {key.ttl >= 0 && <span className="ttl">{key.ttl}s</span>}
              </div>
            ))}
          </>
        )}
      </div>
    </>
  );
}

function keyMenuEntries(tabId: string, name: string): MenuEntry[] {
  return [
    { label: 'Open', icon: 'key', onSelect: () => void useDb.getState().redisSelectKey(tabId, name) },
    {
      label: 'Open in New Tab',
      icon: 'external',
      onSelect: () => void useDb.getState().openRedisKey(tabId, name),
    },
    { label: 'Duplicate', icon: 'copy', onSelect: () => void useDb.getState().redisDuplicate(tabId, name) },
    { separator: true },
    { label: 'Copy Key Name', icon: 'copy', onSelect: () => void useDb.getState().copy(name) },
    {
      label: 'Delete Key…',
      icon: 'trash',
      danger: true,
      onSelect: () => void useDb.getState().redisDelete(tabId, name),
    },
  ];
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function EditableValue({
  value,
  className,
  onSave,
  onRemove,
}: {
  value: string;
  className?: string;
  onSave: (next: string) => void;
  onRemove?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  useEffect(() => {
    setDraft(value);
  }, [value]);

  return (
    <span className={`value row-value ${className ?? ''}`}>
      {editing ? (
        <input
          className="db-kv-input"
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            setEditing(false);
            setDraft(value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              onSave(draft);
              setEditing(false);
            } else if (event.key === 'Escape') {
              setDraft(value);
              setEditing(false);
            }
          }}
        />
      ) : (
        <span className="db-kv-text" title="Double-click to edit" onDoubleClick={() => setEditing(true)}>
          {value}
        </span>
      )}
      {onRemove && (
        <button type="button" className="lat-iconbtn db-kv-remove" title="Remove" onClick={onRemove}>
          <Icon name="trash" size={11} />
        </button>
      )}
    </span>
  );
}

function AddRow({
  one,
  two,
  onAdd,
}: {
  one: string;
  two?: string;
  onAdd: (first: string, second: string) => void;
}) {
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const submit = () => {
    if (!first.trim()) return;
    onAdd(first, second);
    setFirst('');
    setSecond('');
  };
  return (
    <div className="db-kv-row db-kv-add">
      <input
        className="db-kv-input"
        value={first}
        placeholder={one}
        onChange={(event) => setFirst(event.target.value)}
        onKeyDown={(event) => event.key === 'Enter' && submit()}
      />
      {two && (
        <input
          className="db-kv-input"
          value={second}
          placeholder={two}
          onChange={(event) => setSecond(event.target.value)}
          onKeyDown={(event) => event.key === 'Enter' && submit()}
        />
      )}
      <button type="button" className="lat-btn" onClick={submit} disabled={!first.trim()}>
        <Icon name="plus" size={12} /> Add
      </button>
    </div>
  );
}
