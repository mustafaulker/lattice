import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { isNumericType } from '@lattice/protocol';
import { applyTextEdit } from './textEdit';

const CLASS = 'db-cell-input';

/**
 * Inline editor of one table cell. A special input is used only when it shows the whole value:
 * a browser field quietly drops what it cannot display, such as line breaks or microseconds.
 */
export function CellEditor({
  value,
  type,
  hasChoices,
  choices,
  onCommit,
  onCancel,
}: {
  value: string | null;
  type: string;
  /** The column refers to another table, so its keys are offered once they have loaded. */
  hasChoices: boolean;
  choices?: string[];
  onCommit: (value: string | null) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value ?? '');
  // Chosen once: swapping the field while the user types would move the cursor.
  const [field] = useState(() => fieldFor(type, value, hasChoices));
  const changed = useRef(false);
  const closed = useRef(false);
  // Kept after the field is gone, because closing may come later.
  const dateInput = useRef<HTMLInputElement | null>(null);

  const change = (next: string) => {
    changed.current = true;
    setDraft(next);
  };
  const close = (save: boolean) => {
    if (closed.current) return;
    closed.current = true;
    // A date that is only half typed reads as empty.
    if (dateInput.current?.validity.badInput) return onCancel();
    const text = draft === '' && (value === null || field === 'date') ? null : draft;
    if (!save || !changed.current || text === value) onCancel();
    else onCommit(text === null ? null : applyTextEdit(value ?? '', text));
  };
  const latest = useRef(close);
  latest.current = close;
  // Scrolling the row out of view removes the editor without a blur event.
  useEffect(() => () => queueMicrotask(() => latest.current(true)), []);

  const shared = {
    className: CLASS,
    autoFocus: true,
    onBlur: () => close(true),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Escape') {
        // Otherwise the same key would also close the panel behind the editor.
        event.preventDefault();
        close(false);
      } else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
        event.preventDefault();
        close(true);
      }
    },
  };

  return (
    <>
      {field === 'boolean' ? (
        <select
          {...shared}
          value={value ?? ''}
          onChange={(event) => {
            closed.current = true;
            onCommit(event.target.value || null);
          }}
        >
          <option value="">NULL</option>
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      ) : field === 'date' ? (
        <input
          {...shared}
          ref={(element) => {
            dateInput.current ??= element;
          }}
          type="date"
          value={draft}
          onChange={(event) => change(event.target.value)}
        />
      ) : field === 'text' ? (
        <textarea
          {...shared}
          rows={Math.min(12, Math.max(draft.length > 60 ? 4 : 1, draft.split('\n').length))}
          spellCheck={false}
          value={draft}
          title="Shift+Enter adds a line"
          onChange={(event) => change(event.target.value)}
        />
      ) : (
        <input
          {...shared}
          inputMode={isNumericType(type) ? 'decimal' : undefined}
          list={hasChoices ? 'db-fk-values' : undefined}
          spellCheck={false}
          value={draft}
          onChange={(event) => change(event.target.value)}
        />
      )}
      <button
        type="button"
        className="db-cell-null"
        title="Set NULL"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          closed.current = true;
          onCommit(null);
        }}
      >
        NULL
      </button>
      {choices && (
        <datalist id="db-fk-values">
          {choices.map((item) => (
            <option key={item} value={item} aria-label={item} />
          ))}
        </datalist>
      )}
    </>
  );
}

type Field = 'boolean' | 'date' | 'line' | 'text';

function fieldFor(type: string, value: string | null, hasChoices: boolean): Field {
  if (/[\r\n]/.test(value ?? '')) return 'text';
  if (/^bool/i.test(type) && /^(?:true|false|)$/.test(value ?? '')) return 'boolean';
  // `infinity` and dates before Christ do not fit a date field.
  if (/^date$/i.test(type) && /^(?:\d{4}-\d{2}-\d{2}|)$/.test(value ?? '')) return 'date';
  // A one-line field would drop the line breaks of pasted text.
  return hasChoices || isNumericType(type) ? 'line' : 'text';
}
