import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { DbSearchHit } from '@lattice/protocol';
import { ContextMenu, EmptyState, Icon, SearchInput, useDelayedFlag, type MenuEntry } from '@lattice/ui/core';
import { useDb, type SearchTab } from './store';

/**
 * Full-database value search: one `ilike` scan per table over the text-ish
 * columns. Results group by table and open the matching row in the data grid.
 */
export function SearchView({ tab }: { tab: SearchTab }) {
  const [text, setText] = useState(tab.query);
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showSpinner = useDelayedFlag(tab.loading);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void useDb.getState().searchData(tab.id, text);
    }, 260);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [tab.id, text]);

  const groups = useMemo(() => {
    const map = new Map<string, DbSearchHit[]>();
    for (const hit of tab.result?.hits ?? []) {
      const key = `${hit.schema}.${hit.table}`;
      map.set(key, [...(map.get(key) ?? []), hit]);
    }
    return [...map.entries()];
  }, [tab.result]);

  const openHit = (hit: DbSearchHit) => {
    // The key finds exactly this row, also when the matched text is long or not unique.
    const match = hit.key ?? { [hit.column]: hit.value };
    useDb.getState().openTable(
      tab.connectionId,
      hit.schema,
      hit.table,
      Object.entries(match).map(([column, value]) => ({ column, op: 'eq', value })),
    );
  };
  const openWhole = (hit: DbSearchHit) => useDb.getState().openTable(tab.connectionId, hit.schema, hit.table);

  const rowMenu = (hit: DbSearchHit): MenuEntry[] => [
    { label: 'Open Row', icon: 'table', onSelect: () => openHit(hit) },
    {
      label: 'Open Table',
      icon: 'folder-open',
      onSelect: () => openWhole(hit),
    },
    { separator: true },
    {
      label: 'Copy Row as JSON',
      icon: 'copy',
      onSelect: () =>
        void useDb
          .getState()
          .copy(
            JSON.stringify(
              Object.fromEntries(hit.preview.map((entry) => [entry.column, entry.value])),
              null,
              2,
            ),
          ),
    },
    {
      label: 'Copy Matched Value',
      icon: 'copy',
      onSelect: () => void useDb.getState().copy(hit.value),
    },
  ];

  return (
    <div className="db-search">
      <div className="db-search-bar">
        <SearchInput value={text} onChange={setText} placeholder="Search every table for a value" autoFocus />
        {showSpinner && <span className="lat-spinner small" />}
        {tab.result && !tab.loading && (
          <span className="db-search-stats">
            {tab.result.hits.length} {tab.result.hits.length === 1 ? 'row' : 'rows'} in {groups.length}{' '}
            {groups.length === 1 ? 'table' : 'tables'} · scanned {tab.result.tablesScanned}/
            {tab.result.tablesTotal} · {tab.result.durationMs} ms
            {tab.result.truncated ? ' · stopped early' : ''}
          </span>
        )}
      </div>

      {tab.error && (
        <div className="db-search-error">
          <Icon name="error" size={13} /> {tab.error}
        </div>
      )}

      {!tab.result && !tab.loading && !tab.error && (
        <EmptyState
          icon="search"
          title="Search across the database"
          hint="Type at least two characters; text, uuid and json columns are scanned table by table."
        />
      )}

      {tab.result && tab.result.hits.length === 0 && !tab.loading && (
        <EmptyState
          icon="search"
          title="No matches"
          hint={`Nothing in ${tab.result.tablesTotal} tables contains “${tab.query}”.`}
        />
      )}

      <div className="db-search-results">
        {groups.map(([qualified, hits]) => (
          <section className="db-search-group" key={qualified}>
            <div className="db-search-group-head">
              <Icon name="table" size={12} />
              <span className="mono">{qualified}</span>
              <span className="db-search-count">{hits.length}</span>
              <span className="grow" />
              <button
                type="button"
                className="lat-btn"
                onClick={() => {
                  const first = hits[0];
                  if (first) openWhole(first);
                }}
              >
                Open table
              </button>
            </div>
            {hits.map((hit, index) => (
              <div
                className="db-search-row"
                key={`${qualified}:${hit.column}:${index}`}
                onClick={() => openHit(hit)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setMenu({ x: event.clientX, y: event.clientY, entries: rowMenu(hit) });
                }}
                title="Open the matching row"
              >
                <span className="db-search-column mono">{hit.column}</span>
                <span className="db-search-value">{highlight(hit.value, tab.query)}</span>
                <span className="db-search-key">
                  {hit.key
                    ? Object.entries(hit.key)
                        .map(([column, value]) => `${column}=${value}`)
                        .join(' · ')
                    : 'no key'}
                </span>
              </div>
            ))}
          </section>
        ))}
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} entries={menu.entries} onClose={() => setMenu(null)} />}
    </div>
  );
}

/** Wrap every case-insensitive occurrence of `query` in a mark element. */
function highlight(value: string, query: string) {
  const needle = query.trim();
  if (!needle) return value;
  const text = value.length > 400 ? `${value.slice(0, 400)}…` : value;
  const lower = text.toLowerCase();
  const target = needle.toLowerCase();
  const parts: ReactNode[] = [];
  let index = 0;
  let found = lower.indexOf(target);
  while (found !== -1 && parts.length < 40) {
    if (found > index) parts.push(text.slice(index, found));
    parts.push(<mark key={`${found}:${parts.length}`}>{text.slice(found, found + needle.length)}</mark>);
    index = found + needle.length;
    found = lower.indexOf(target, index);
  }
  if (index < text.length) parts.push(text.slice(index));
  return parts;
}
