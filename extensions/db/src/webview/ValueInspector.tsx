import { Icon, IconButton } from '@lattice/ui/core';
import { formatJson } from './json';

/** Delay before a click opens the panel, so it never lands under a double click. */
export const INSPECT_DELAY = 200;

/** The cell a value panel describes. */
export interface InspectedValue {
  field: string;
  type?: string;
  value: string | null;
  relations?: Array<{ label: string; onClick: () => void }>;
}

export function ValueInspector({
  field,
  type,
  value,
  relations,
  onClose,
  onCopy,
  placement = 'side',
}: InspectedValue & {
  onClose: () => void;
  onCopy: (text: string) => void;
  /** `side` docks beside the grid; `bottom` stacks under it in a narrow panel. */
  placement?: 'side' | 'bottom';
}) {
  const text = value === null ? 'NULL' : (formatJson(value) ?? value);
  return (
    <aside className={`db-inspector ${placement}`} aria-label="Cell value">
      <div className="db-inspector-head">
        <span className="field" title={field}>
          {field}
        </span>
        {type && <span className="type">{type}</span>}
        <span className="grow" />
        <IconButton icon="copy" label="Copy value" onClick={() => onCopy(value ?? 'NULL')} />
        <IconButton icon="close" label="Close" onClick={onClose} />
      </div>
      <pre className={`db-inspector-value ${value === null ? 'db-null' : ''}`}>{text}</pre>
      {relations && relations.length > 0 && (
        <div className="db-inspector-relations">
          <span className="title">Referenced by</span>
          {relations.map((relation) => (
            <button type="button" key={relation.label} onClick={relation.onClick} title="Open filtered rows">
              <Icon name="arrow-up" size={10} />
              {relation.label}
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}
