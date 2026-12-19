import { useEffect, useMemo, useState } from 'react';
import { GROUP_COLORS, type RedisEdit, type TextDraft, plural } from '@lattice/protocol';
import {
  Button,
  ContextMenu,
  EmptyState,
  Icon,
  IconButton,
  Loading,
  SearchInput,
  SegmentBar,
  TextInput,
  toggleValue,
  uiMetrics,
  useNarrowPanel,
  usePersistentState,
  VirtualList,
  type MenuEntry,
} from '@lattice/ui/core';
import { formatJson } from './json';
import { useDb, type RedisTab } from './store';
import { applyTextEdit } from './textEdit';
import { buildKeyTree, visibleRows, type KeyRow } from './keyTree';

/** A stable swatch per key prefix, from the palette the sidebar groups share. */
function groupColor(prefix: string): string {
  let hash = 0;
  for (let index = 0; index < prefix.length; index++) hash = (hash * 31 + prefix.charCodeAt(index)) % 997;
  return GROUP_COLORS[hash % GROUP_COLORS.length]!;
}

export function RedisView({ tab }: { tab: RedisTab }) {
  const [asJson, setAsJson] = usePersistentState('lattice.db.redisJson', false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [separator, setSeparator] = usePersistentState('lattice.db.redisGroupSeparator', ':');
  const [expanded, setExpanded] = usePersistentState<string[]>('lattice.db.redisExpanded', []);
  const [ttlFilter, setTtlFilter] = useState<'any' | 'expiring' | 'persistent'>('any');
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null);
  const value = tab.value;
  const { ref: panesRef, narrow } = useNarrowPanel();

  useEffect(() => {
    setNewKey(null);
  }, [tab.selectedKey]);

  const selected = tab.selectedKey;
  const visible = useMemo(() => {
    return tab.keys.filter((key) => {
      if (ttlFilter === 'expiring' && key.ttl < 0) return false;
      if (ttlFilter === 'persistent' && key.ttl >= 0) return false;
      return true;
    });
  }, [tab.keys, ttlFilter]);
  // Keys become a tree on the separator: folders first, leaves only when the
  // branch is opened, so a million-key database does not dump every key.
  const tree = useMemo(() => buildKeyTree(visible, separator), [visible, separator]);
  // While a filter is active every branch opens, otherwise a match could hide
  // inside a collapsed folder and the list would look empty.
  const forceOpen = tab.filter !== '*' || ttlFilter !== 'any';
  const rows = useMemo(() => {
    const open = new Set(expanded);
    return visibleRows(tree, separator, (path) => forceOpen || open.has(path));
  }, [tree, separator, expanded, forceOpen]);
  const types = useMemo(() => {
    const counts = new Map<string, number>();
    for (const key of tab.keys) counts.set(key.type, (counts.get(key.type) ?? 0) + 1);
    return [...counts]
      .sort(([, a], [, b]) => b - a)
      .map(([name, count]) => ({
        name,
        value: count,
        color: `var(--lat-type-${name}, var(--lat-fg-faint))`,
      }));
  }, [tab.keys]);
  const toggleBranch = (path: string) => setExpanded((all) => toggleValue(all, path));
  const edit = (change: RedisEdit) => useDb.getState().redisEdit(tab.id, change);
  const remove = async (name: string, change: RedisEdit) => {
    const short = name.length > 60 ? `${name.slice(0, 60)}…` : name;
    if (await useDb.getState().confirm(`Remove “${short}”?`, '', 'Remove')) await edit(change);
  };
  const string = value?.data.kind === 'string' ? (tab.draft?.text ?? value.data.value) : '';
  const json = useMemo(() => formatJson(string), [string]);
  const lockedReason = value?.truncated
    ? 'Only a part of this value is loaded, so it cannot be edited here.'
    : value?.binary
      ? 'This value is binary; editing it as text would corrupt it.'
      : undefined;
  const applyTtl = () => {
    const draft = tab.ttlDraft.trim();
    if (!draft) return;
    const ttl = Number(draft);
    if (!Number.isFinite(ttl) || ttl < 0) {
      useDb.getState().toast('warning', 'Enter the seconds until the key expires.');
      return;
    }
    void useDb.getState().redisSetTtl(tab.id, Math.floor(ttl));
  };

  return (
    <div className={`db-redis ${narrow ? 'narrow' : ''}`} ref={panesRef}>
      <div className="db-redis-keys">
        <div className="db-redis-filter">
          <SearchInput
            value={filterText(tab.filter)}
            onChange={(text) => useDb.getState().setRedisFilter(tab.id, filterPattern(text))}
            placeholder="Find keys; * and ? work too"
          />
          <IconButton
            icon="refresh"
            label="Scan again"
            disabled={tab.loading}
            onClick={() => void useDb.getState().redisLoad(tab.id, true)}
          />
        </div>
        <div className="db-redis-options">
          <select
            className="lat-select"
            value={ttlFilter}
            aria-label="Expiry"
            onChange={(event) => setTtlFilter(event.target.value as typeof ttlFilter)}
          >
            <option value="any">Any expiry</option>
            <option value="expiring">Will expire</option>
            <option value="persistent">Never expires</option>
          </select>
          <select
            className="lat-select"
            value={separator}
            aria-label="Group keys by"
            onChange={(event) => setSeparator(event.target.value)}
          >
            <option value=":">Folders at “:”</option>
            <option value="/">Folders at “/”</option>
            <option value=".">Folders at “.”</option>
            <option value="-">Folders at “-”</option>
            <option value="">No folders</option>
          </select>
          <span className="count">
            {visible.length < tab.keys.length && `${visible.length} of `}
            {tab.keys.length}
            {!tab.done && '+'} keys
          </span>
        </div>
        {tab.filter !== '*' && !tab.dbSearch && (
          <button
            type="button"
            className="lat-link db-redis-everywhere"
            onClick={() => void useDb.getState().redisSearchAll(tab.id)}
          >
            Look in every database
          </button>
        )}
        {tab.dbSearch && (
          <div className="db-key-search">
            <div className="db-key-search-head">
              <Icon name="search" size={12} />
              <span className="pattern">{tab.dbSearch.pattern}</span>
              <span className="grow" />
              <span className="count">
                {tab.dbSearch.loading
                  ? 'Searching…'
                  : `${plural(tab.dbSearch.hits.length, 'key')} · ${plural(tab.dbSearch.databasesScanned, 'database')}`}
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
                  hint="Try a broader pattern."
                />
              )}
              {tab.dbSearch.truncated && (
                <div className="db-key-search-note">Stopped early — narrow the pattern to see the rest.</div>
              )}
            </div>
          </div>
        )}
        {!tab.dbSearch && types.length > 0 && (
          <div className="db-key-types">
            <SegmentBar
              segments={types}
              selected={tab.typeFilter}
              onSelect={(name) => useDb.getState().setRedisType(tab.id, tab.typeFilter === name ? '' : name)}
            />
          </div>
        )}
        {!tab.dbSearch && (
          <VirtualList
            className="db-key-list"
            items={rows}
            rowHeight={uiMetrics().row}
            rowKey={(row) => (row.kind === 'folder' ? `folder:${row.node.path}` : `key:${row.entry.key}`)}
            renderRow={(row) => (
              <KeyTreeRow
                row={row}
                separator={separator}
                selected={row.kind === 'key' && row.entry.key === selected}
                onToggle={toggleBranch}
                onSelect={(key) => void useDb.getState().redisSelectKey(tab.id, key)}
                onMenu={(event, key) => {
                  event.preventDefault();
                  setMenu({ x: event.clientX, y: event.clientY, entries: keyMenuEntries(tab.id, key) });
                }}
              />
            )}
            footer={
              <>
                {visible.length === 0 && !tab.loading && (
                  <EmptyState
                    icon="key"
                    title={
                      tab.filter === '*' && tab.keys.length === 0
                        ? 'This database is empty'
                        : 'No key matches'
                    }
                    hint={
                      tab.filter === '*' && tab.keys.length === 0
                        ? 'Pick another database on the left, or add a key in the console.'
                        : 'Change the filter to see other keys.'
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
              </>
            }
          />
        )}
      </div>

      <div className="db-redis-value">
        {!selected ? (
          <EmptyState icon="key" title="Select a key" />
        ) : tab.valueLoading && !value ? (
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
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      setNewKey(null);
                    }
                  }}
                />
              )}
              <span className={`db-redis-type ${value.type}`}>{value.type}</span>
              <span className="grow" />
              <IconButton
                icon="refresh"
                label="Reload key"
                onClick={() => void useDb.getState().redisReloadKey(tab.id)}
              />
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
                Expires in
                <TextInput
                  className="db-ttl-input"
                  value={tab.ttlDraft}
                  placeholder="never"
                  aria-label="Seconds until the key expires"
                  onChange={(event) => useDb.getState().setRedisTtlDraft(tab.id, event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') applyTtl();
                  }}
                />
                s
                <button type="button" className="lat-btn" onClick={applyTtl}>
                  Set
                </button>
                <button
                  type="button"
                  className="lat-btn"
                  onClick={() => void useDb.getState().redisSetTtl(tab.id, 0)}
                >
                  Never expire
                </button>
              </span>
              {value.memoryBytes !== undefined && <span>Memory {formatBytes(value.memoryBytes)}</span>}
              {value.encoding && <span>Encoding {value.encoding}</span>}
              {value.truncated && <span className="db-warning">Only a part is loaded</span>}
            </div>

            <div className="db-redis-data">
              {value.data.kind === 'string' && (
                <>
                  {json !== null && (
                    <div
                      className="lat-segmented db-redis-format"
                      role="group"
                      aria-label="Show the value as"
                    >
                      <button type="button" className={asJson ? '' : 'on'} onClick={() => setAsJson(false)}>
                        Text
                      </button>
                      <button type="button" className={asJson ? 'on' : ''} onClick={() => setAsJson(true)}>
                        JSON
                      </button>
                    </div>
                  )}
                  {asJson && json !== null ? (
                    <pre className="db-redis-string json">{json}</pre>
                  ) : (
                    <textarea
                      className="lat-textarea db-redis-string"
                      value={string}
                      readOnly={lockedReason !== undefined}
                      title={lockedReason}
                      onChange={(event) => useDb.getState().setRedisDraft(tab.id, event.target.value)}
                      spellCheck={false}
                    />
                  )}
                  <div className="db-redis-save">
                    <Button
                      variant="primary"
                      icon="check"
                      disabled={!tab.draft || lockedReason !== undefined}
                      title={lockedReason}
                      onClick={() => void useDb.getState().redisSave(tab.id)}
                    >
                      Save
                    </Button>
                    {tab.draft && (
                      <Button icon="discard" onClick={() => useDb.getState().setRedisDraft(tab.id, null)}>
                        Revert
                      </Button>
                    )}
                  </div>
                </>
              )}
              {value.data.kind === 'hash' && (
                <div className="db-kv-table">
                  {value.data.entries.map(([field, fieldValue]) => (
                    <div className="db-kv-row" key={field}>
                      <span className="field">{field}</span>
                      <EditableValue
                        tab={tab}
                        name={`value:${field}`}
                        value={fieldValue}
                        onSave={(next, expected) =>
                          edit({ op: 'hashSet', key: value.key, field, value: next, expected })
                        }
                        onRemove={() => void remove(field, { op: 'hashDelete', key: value.key, field })}
                      />
                    </div>
                  ))}
                  <AddRow
                    tab={tab}
                    one="field"
                    two="value"
                    onAdd={(field, next) => edit({ op: 'hashAdd', key: value.key, field, value: next })}
                  />
                </div>
              )}
              {value.data.kind === 'list' && (
                <div className="db-kv-table">
                  {value.data.values.map((item, index) => (
                    <div className="db-kv-row" key={index}>
                      <span className="field">{index}</span>
                      <EditableValue
                        tab={tab}
                        name={`value:${index}`}
                        value={item}
                        onSave={(next, expected) =>
                          edit({ op: 'listSet', key: value.key, index, value: next, expected })
                        }
                        onRemove={() =>
                          void remove(item, { op: 'listRemove', key: value.key, index, expected: item })
                        }
                      />
                    </div>
                  ))}
                  <AddRow
                    tab={tab}
                    one="push to tail"
                    onAdd={(item) => edit({ op: 'listPush', key: value.key, value: item, position: 'tail' })}
                  />
                </div>
              )}
              {value.data.kind === 'set' && (
                <div className="db-kv-table">
                  {value.data.values.map((item) => (
                    <div className="db-kv-row" key={item}>
                      <span className="field">member</span>
                      <EditableValue
                        tab={tab}
                        name={`value:${item}`}
                        value={item}
                        onSave={(next) => edit({ op: 'setReplace', key: value.key, member: item, next })}
                        onRemove={() => void remove(item, { op: 'setRemove', key: value.key, member: item })}
                      />
                    </div>
                  ))}
                  <AddRow
                    tab={tab}
                    one="new member"
                    onAdd={(member) => edit({ op: 'setAdd', key: value.key, member })}
                  />
                </div>
              )}
              {value.data.kind === 'zset' && (
                <div className="db-kv-table">
                  {value.data.values.map((item) => (
                    <div className="db-kv-row" key={item.value}>
                      <EditableValue
                        className="field score"
                        tab={tab}
                        name={`value:${item.value}`}
                        value={item.score}
                        onSave={async (next, expected) => {
                          const score = parseScore(next);
                          return (
                            score !== null &&
                            edit({
                              op: 'zsetSet',
                              key: value.key,
                              member: item.value,
                              score,
                              expected,
                            })
                          );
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
                          onClick={() =>
                            void remove(item.value, { op: 'zsetRemove', key: value.key, member: item.value })
                          }
                        >
                          <Icon name="trash" size={11} />
                        </button>
                      </span>
                    </div>
                  ))}
                  <AddRow
                    tab={tab}
                    one="member"
                    two="score"
                    onAdd={async (member, text) => {
                      const score = parseScore(text);
                      return score !== null && edit({ op: 'zsetAdd', key: value.key, member, score });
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

/** A plain word finds every key that contains it; with wildcards the text is the pattern itself. */
function filterPattern(text: string): string {
  if (!text.trim()) return '*';
  return /[*?[\]]/.test(text) ? text : `*${text}*`;
}

function filterText(pattern: string): string {
  if (pattern === '*') return '';
  const word = pattern.slice(1, -1);
  return pattern === `*${word}*` && !/[*?[\]]/.test(word) ? word : pattern;
}

function KeyTreeRow({
  row,
  separator,
  selected,
  onToggle,
  onSelect,
  onMenu,
}: {
  row: KeyRow;
  separator: string;
  selected: boolean;
  onToggle: (path: string) => void;
  onSelect: (key: string) => void;
  onMenu: (event: React.MouseEvent, key: string) => void;
}) {
  const style = { paddingLeft: 8 + row.depth * 14 };
  if (row.kind === 'folder') {
    const { path, name, count } = row.node;
    return (
      <button
        type="button"
        className="db-key-group-head"
        aria-expanded={row.open}
        style={style}
        title={`${path}${separator}…`}
        onClick={() => onToggle(path)}
      >
        <Icon name={row.open ? 'chevron-down' : 'chevron-right'} size={11} />
        <Icon name={row.open ? 'folder-open' : 'folder'} size={13} style={{ color: groupColor(path) }} />
        <span className="name">{name || '(empty)'}</span>
        <span className="count">{count}</span>
      </button>
    );
  }
  const { key, type, ttl } = row.entry;
  return (
    <div
      role="button"
      tabIndex={0}
      className={`db-key-row ${selected ? 'selected' : ''}`}
      style={style}
      title={key}
      onClick={() => onSelect(key)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') onSelect(key);
      }}
      onContextMenu={(event) => onMenu(event, key)}
    >
      <span className={`db-key-badge ${type}`}>{TYPE_SIGNS[type] ?? '?'}</span>
      <span className="name">{row.label}</span>
      {ttl >= 0 && (
        <span className="ttl" title={`Expires in ${shortTime(ttl)}`}>
          {shortTime(ttl)}
        </span>
      )}
    </div>
  );
}

/** One letter per type; the full name stands in the bar above the list. */
const TYPE_SIGNS: Record<string, string> = {
  string: 'S',
  hash: 'H',
  list: 'L',
  set: 'E',
  zset: 'Z',
  stream: 'X',
};

function shortTime(seconds: number): string {
  if (seconds < 90) return `${seconds} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  return seconds < 129_600 ? `${Math.round(seconds / 3600)} h` : `${Math.round(seconds / 86_400)} d`;
}

/** A finite score, or null after telling the user what is missing. */
function parseScore(text: string): number | null {
  const score = text.trim() === '' ? NaN : Number(text);
  if (Number.isFinite(score)) return score;
  useDb.getState().toast('warning', 'The score must be a number.');
  return null;
}

/** Context menu for one key row; actions resolve through the store at click time. */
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

/**
 * A value that turns into a field on double click. The text is kept in the store until it is saved,
 * together with the value it replaces: reloading the key must not point it at another one.
 */
function EditableValue({
  tab,
  name,
  value,
  className,
  onSave,
  onRemove,
}: {
  tab: RedisTab;
  name: string;
  value: string;
  className?: string;
  /** Resolves to false when nothing was saved. */
  onSave: (next: string, expected: string) => Promise<boolean>;
  onRemove?: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const draft = tab.fields[name];
  const setDraft = (next: TextDraft | null) => useDb.getState().setRedisField(tab.id, name, next);
  const open = () => setDraft({ text: value, original: value });

  const save = async () => {
    if (saving || !draft) return;
    const next = applyTextEdit(draft.original, draft.text);
    if (next === draft.original) return setDraft(null);
    setSaving(true);
    const saved = await onSave(next, draft.original);
    setSaving(false);
    if (saved) setDraft(null);
  };

  return (
    <span className={`value row-value ${className ?? ''}`}>
      {!draft ? (
        <span
          className="db-kv-text"
          role="button"
          tabIndex={0}
          title="Double-click to edit"
          onDoubleClick={open}
          onKeyDown={(event) => {
            if (event.key === 'Enter') open();
          }}
        >
          {value}
        </span>
      ) : (
        <>
          <textarea
            className="db-kv-input"
            autoFocus
            rows={Math.min(10, draft.text.split('\n').length)}
            value={draft.text}
            readOnly={saving}
            title="Enter saves, Shift+Enter adds a line, Escape cancels"
            onChange={(event) => setDraft({ ...draft, text: event.target.value })}
            onBlur={() => {
              if (applyTextEdit(draft.original, draft.text) === draft.original) setDraft(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setDraft(null);
              } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void save();
              }
            }}
          />
          <button
            type="button"
            className="lat-iconbtn"
            title="Save"
            disabled={saving}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void save()}
          >
            <Icon name="check" size={11} />
          </button>
        </>
      )}
      {onRemove && !draft && (
        <button type="button" className="lat-iconbtn db-kv-remove" title="Remove" onClick={onRemove}>
          <Icon name="trash" size={11} />
        </button>
      )}
    </span>
  );
}

function AddRow({
  tab,
  one,
  two,
  onAdd,
}: {
  tab: RedisTab;
  one: string;
  two?: string;
  /** Resolves to false when nothing was added. */
  onAdd: (first: string, second: string) => Promise<boolean>;
}) {
  const first = tab.fields['add:1']?.text ?? '';
  const second = tab.fields['add:2']?.text ?? '';
  const setText = (name: string, text: string) =>
    useDb.getState().setRedisField(tab.id, name, text ? { text, original: '' } : null);
  const submit = async () => {
    if (!first || !(await onAdd(first, second))) return;
    setText('add:1', '');
    setText('add:2', '');
  };
  const field = (name: string, text: string, placeholder: string) => (
    <textarea
      className="db-kv-input"
      rows={Math.min(10, text.split('\n').length)}
      value={text}
      placeholder={placeholder}
      onChange={(event) => setText(name, event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
        event.preventDefault();
        void submit();
      }}
    />
  );
  return (
    <div className="db-kv-row db-kv-add">
      {field('add:1', first, one)}
      {two && field('add:2', second, two)}
      <button type="button" className="lat-btn" onClick={() => void submit()} disabled={!first}>
        <Icon name="plus" size={12} /> Add
      </button>
    </div>
  );
}
