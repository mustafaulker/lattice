import { CodeEditor, Icon, IconButton } from '@lattice/ui';
import { useDb, type DdlTab } from './store';

export function DdlView({ tab }: { tab: DdlTab }) {
  return (
    <div className="db-ddl">
      <div className="db-table-toolbar">
        <Icon name="code" size={13} />
        <span className="db-console-title">
          {tab.schema}.{tab.table}
        </span>
        <span className="grow" />
        {tab.loading && <span className="lat-spinner small" />}
        <IconButton icon="copy" label="Copy DDL" onClick={() => void useDb.getState().copy(tab.sql)} />
        <IconButton
          icon="table"
          label="Open data"
          onClick={() => useDb.getState().openTable(tab.connectionId, tab.schema, tab.table)}
        />
      </div>
      <CodeEditor value={tab.sql} readOnly language="sql" ariaLabel="DDL" />
    </div>
  );
}
