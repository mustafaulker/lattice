import { useState } from 'react';
import { DB_KINDS, type ImportEntry, type ImportSource } from '@lattice/protocol';
import {
  Button,
  Checkbox,
  EmptyState,
  Icon,
  IconButton,
  Loading,
  SearchInput,
  useEscapeKey,
} from '@lattice/ui/core';
import { KindIcon } from './KindIcon';
import { useDb, type ImportState } from './store';

/** Everything found in other clients in one list; the user only unticks what is not wanted. */
export function ImportDialog() {
  const state = useDb((store) => store.importing);
  // Mounted per opening, so a search or pasted addresses do not outlive the window.
  return state ? <ImportWindow state={state} /> : null;
}

function ImportWindow({ state }: { state: ImportState }) {
  const workspace = useDb((store) => store.workspace);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const { closeImport, readImport, toggleImport, setImportScope, applyImport } = useDb.getState();
  useEscapeKey(true, closeImport);

  const { sources, selected, loading, scope } = state;
  const entries = sources.flatMap((source) => source.entries);
  const open = entries.filter((entry) => !entry.exists);
  const chosen = selected.length;
  const missing = open.filter(
    (entry) => selected.includes(entry.key) && !entry.hasPassword && DB_KINDS[entry.kind].port,
  ).length;
  const needle = query.trim().toLowerCase();
  // The index stays the key, so a source keeps its open details while the search changes.
  const shown = sources
    .map((source, index) => ({ source: matching(source, needle), index }))
    .filter(({ source }) => !needle || source.entries.length > 0 || source.skipped.length > 0);
  // Select all and none act on what the search shows; ticks outside it stay.
  const visible = shown.flatMap(({ source }) => source.entries.filter((entry) => !entry.exists));
  const allVisible = visible.length > 0 && visible.every((entry) => selected.includes(entry.key));
  const visibleKeys = new Set(visible.map((entry) => entry.key));
  const read = (from: 'files' | 'text', value?: string) =>
    readImport(from, value).then((found) => {
      // New entries must not hide behind an old search.
      if (found) setQuery('');
      return found;
    });

  return (
    <div className="db-modal-backdrop">
      <div className="db-modal db-import" role="dialog" aria-modal="true" aria-label="Import connections">
        <div className="db-modal-head">
          <Icon name="import" size={15} />
          <span>Import connections</span>
          <span className="grow" />
          <IconButton icon="close" label="Close" size={12} onClick={closeImport} />
        </div>

        <div className="db-modal-body">
          <div className="db-import-more">
            <Button icon="folder-open" disabled={loading} onClick={() => void read('files')}>
              From a file
            </Button>
            <Button
              icon="link"
              aria-expanded={pasting}
              disabled={loading}
              onClick={() => setPasting((value) => !value)}
            >
              From addresses
            </Button>
            {entries.length > 0 ? (
              <SearchInput value={query} onChange={setQuery} placeholder="Search connections" />
            ) : (
              <span className="grow" />
            )}
            {visible.length > 0 && (
              <button
                type="button"
                className="lat-link"
                onClick={() =>
                  toggleImport(
                    allVisible
                      ? selected.filter((key) => !visibleKeys.has(key))
                      : [...new Set([...selected, ...visibleKeys])],
                  )
                }
              >
                {allVisible ? 'Select none' : 'Select all'}
              </button>
            )}
          </div>

          {pasting && (
            <div className="db-import-paste">
              <textarea
                className="lat-textarea"
                autoFocus
                rows={4}
                value={text}
                spellCheck={false}
                placeholder={
                  'postgres://user:password@host:5432/database\nredis://host:6379/0\n\nA whole .env or docker-compose file works too.'
                }
                onChange={(event) => setText(event.target.value)}
              />
              <Button
                variant="secondary"
                icon="check"
                disabled={!text.trim()}
                onClick={() => {
                  void read('text', text).then((found) => {
                    if (!found) return;
                    setText('');
                    setPasting(false);
                  });
                }}
              >
                Add to the list
              </Button>
            </div>
          )}

          {shown.map(({ source, index }) => (
            <Source
              key={index}
              source={source}
              selected={selected}
              onToggle={(key) =>
                toggleImport(
                  selected.includes(key) ? selected.filter((item) => item !== key) : [...selected, key],
                )
              }
            />
          ))}
          {needle && shown.length === 0 && (
            <EmptyState icon="search" title="No connection matches this search" />
          )}
          {loading && <Loading label="Looking for other database clients…" />}
          {!loading && sources.length === 0 && !pasting && (
            <EmptyState
              icon="search"
              title="No other client found on this computer"
              hint="Pick a file or paste addresses."
            />
          )}
        </div>

        <div className="db-modal-footer">
          {workspace && (
            <div className="lat-segmented" role="group" aria-label="Show the connections in">
              <button
                type="button"
                className={scope === 'global' ? 'on' : ''}
                onClick={() => setImportScope('global')}
              >
                All projects
              </button>
              <button
                type="button"
                className={scope === 'workspace' ? 'on' : ''}
                title={`Only in ${workspace}`}
                onClick={() => setImportScope('workspace')}
              >
                This project
              </button>
            </div>
          )}
          <span className="db-import-note">
            {missing > 0 && `${missing} without a password; you can add it later.`}
          </span>
          <span className="grow" />
          <Button onClick={closeImport}>Cancel</Button>
          <Button variant="primary" disabled={chosen === 0 || loading} onClick={() => void applyImport()}>
            Import{chosen > 0 ? ` ${chosen}` : ''}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Source({
  source,
  selected,
  onToggle,
}: {
  source: ImportSource;
  selected: string[];
  onToggle: (key: string) => void;
}) {
  return (
    <section className="db-import-source">
      <h3>
        {source.label}
        <span className="count">{source.entries.length}</span>
      </h3>
      {source.entries.map((entry) => (
        <Entry key={entry.key} entry={entry} on={selected.includes(entry.key)} onToggle={onToggle} />
      ))}
      {source.skipped.length > 0 && (
        <details>
          <summary>{source.skipped.length} cannot be imported</summary>
          {source.skipped.map((item, index) => (
            <div key={index} className="skipped">
              <span>{item.name}</span> {item.reason}
            </div>
          ))}
        </details>
      )}
    </section>
  );
}

function Entry({
  entry,
  on,
  onToggle,
}: {
  entry: ImportEntry;
  on: boolean;
  onToggle: (key: string) => void;
}) {
  return (
    <label className={`db-import-row ${entry.exists ? 'exists' : ''}`}>
      {entry.exists ? (
        <Icon name="check" size={12} />
      ) : (
        <Checkbox checked={on} onChange={() => onToggle(entry.key)} label={`Import ${entry.name}`} />
      )}
      <KindIcon kind={entry.kind} size={14} />
      <span className="name">{entry.name}</span>
      <span className="target">{entry.target}</span>
      {entry.exists ? (
        <span className="badge">Already here</span>
      ) : (
        entry.hasPassword && <Icon name="key" size={11} aria-label="With its password" />
      )}
    </label>
  );
}

/** The part of a source that matches the search; all of it when its own name matches. */
function matching(source: ImportSource, needle: string): ImportSource {
  if (!needle || source.label.toLowerCase().includes(needle)) return source;
  const hit = (...values: string[]) => values.some((value) => value.toLowerCase().includes(needle));
  return {
    ...source,
    entries: source.entries.filter((entry) => hit(entry.name, entry.target, DB_KINDS[entry.kind].label)),
    skipped: source.skipped.filter((item) => hit(item.name)),
  };
}
