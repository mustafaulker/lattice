import { useMemo } from 'react';
import type { QueryResult } from '@lattice/protocol';
import { formatNumber, IconButton } from '@lattice/ui/core';
import { summarizeColumn } from './chartData';

/** Figures and the distribution of one column, for the rows that are loaded. */
export function ColumnPanel({
  result,
  index,
  onClose,
  placement = 'side',
}: {
  result: Pick<QueryResult, 'columns' | 'rows' | 'truncated'>;
  index: number;
  onClose: () => void;
  placement?: 'side' | 'bottom';
}) {
  const column = result.columns[index]!;
  const summary = useMemo(() => summarizeColumn(result, index), [result, index]);
  const { range } = summary;
  const largest = Math.max(1, ...summary.bins.map((bin) => bin.count));
  const share = (count: number) => `${Math.round((count / Math.max(1, summary.rows)) * 100)}%`;
  const facts: [string, string][] = [
    ['Distinct', formatNumber(summary.distinct)],
    ['NULL', summary.nulls ? `${formatNumber(summary.nulls)} (${share(summary.nulls)})` : 'None'],
    ...(range
      ? ([
          ['Smallest', formatNumber(range.min)],
          ['Largest', formatNumber(range.max)],
          ['Average', formatNumber(Number(range.average.toPrecision(6)))],
          ['Sum', formatNumber(range.sum)],
        ] satisfies [string, string][])
      : []),
  ];

  return (
    <aside className={`db-inspector ${placement}`} aria-label={`Summary of ${column.name}`}>
      <div className="db-inspector-head">
        <span className="field">{column.name}</span>
        <span className="type">{column.dataType}</span>
        <span className="grow" />
        <IconButton icon="close" label="Close" onClick={onClose} />
      </div>
      <dl className="db-facts">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="db-bins">
        <span className="title">{range && summary.distinct > 12 ? 'Distribution' : 'Values'}</span>
        {summary.bins.map((bin) => (
          <div key={bin.label} className="bin" title={`${bin.label}: ${formatNumber(bin.count)} rows`}>
            <span className="name">{bin.label || '(empty)'}</span>
            <span className="count">{formatNumber(bin.count)}</span>
            <span className="track">
              <span style={{ width: `${(bin.count / largest) * 100}%` }} />
            </span>
          </div>
        ))}
      </div>
      <div className="db-inspector-note">
        {result.truncated
          ? `From the ${formatNumber(summary.rows)} rows that are loaded.`
          : `From ${formatNumber(summary.rows)} rows.`}
      </div>
    </aside>
  );
}
