import { useState } from 'react';
import { DB_KINDS, type ImportEntry, type ImportSource } from '@lattice/protocol';
import { Button, Checkbox, EmptyState, Icon, IconButton, Loading, useEscapeKey } from '@lattice/ui/core';
import { KindIcon } from './KindIcon';
import { useDb } from './store';

/** Everything found in other clients in one list; the user only unticks what is not wanted. */
export function ImportDialog() {
  const state = useDb((store) => store.importing);
  const workspace = useDb((store) => store.workspace);
  const [pasting, setPasting] = useState(false);
  const [text, setText] = useState('');
  const { closeImport, readImport, toggleImport, setImportScope, applyImport } = useDb.getState();
  useEscapeKey(state !== null, closeImport);
  if (!state) return null;

  const { sources, selected, loading, scope } = state;
  const entries = sources.flatMap((source) => source.entries);
  const open = entries.filter((entry) => !entry.exists);
  const chosen = selected.length;
  const missing = open.filter(
    (entry) => selected.includes(entry.key) && !entry.hasPassword && DB_KINDS[entry.kind].port,
  ).length;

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
            <Button icon="folder-open" disabled={loading} onClick={() => void readImport('files')}>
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
            <span className="grow" />
            {open.length > 0 && (
              <button
                type="button"
                className="lat-link"
                onClick={() => toggleImport(chosen === open.length ? [] : open.map((entry) => entry.key))}
              >
                {chosen === open.length ? 'Select none' : 'Select all'}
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
                  void readImport('text', text).then((read) => {
                    if (!read) return;
                    setText('');
                    setPasting(false);
                  });
                }}
              >
                Add to the list
              </Button>
            </div>
          )}

          {sources.map((source, index) => (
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
          {loading && <Loading label="Looking for other database clients…" />}
          {!loading && sources.length === 0 && !pasting && (
            <EmptyState
              icon="search"
              title="No other client found on this computer"
              hint="Pick an export file, or paste connection addresses."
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
