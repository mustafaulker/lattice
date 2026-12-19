import { useMemo } from 'react';
import type { QueryResult } from '@lattice/protocol';
import { Chart, Checkbox, EmptyState, toggleValue, type ChartType } from '@lattice/ui/core';
import { buildChart, isNumericColumn, type Aggregate, type ChartConfig } from './chartData';

const TYPES: { type: ChartType; label: string }[] = [
  { type: 'bar', label: 'Bars' },
  { type: 'line', label: 'Lines' },
  { type: 'area', label: 'Area' },
];

const AGGREGATES: Record<Aggregate, string> = {
  sum: 'Sum',
  avg: 'Average',
  count: 'Number of rows',
  min: 'Smallest',
  max: 'Largest',
};

/** Draws a result. The table stays one click away, so no value is reachable only here. */
export function ResultChart({
  result,
  config,
  onChange,
}: {
  result: QueryResult;
  config: ChartConfig;
  onChange: (config: ChartConfig) => void;
}) {
  const model = useMemo(() => buildChart(result, config), [result, config]);
  const columns = result.columns.map((column, index) => ({ name: column.name, index }));
  const numeric = columns.filter(({ index }) => isNumericColumn(result.columns[index]!, result.rows, index));
  const set = (patch: Partial<ChartConfig>) => onChange({ ...config, ...patch });
  const options = (items: typeof columns) =>
    items.map(({ name, index }) => (
      <option key={index} value={index}>
        {name}
      </option>
    ));

  return (
    <div className="db-chart">
      <div className="db-chart-options">
        <div className="lat-segmented" role="group" aria-label="Chart type">
          {TYPES.map(({ type, label }) => (
            <button
              type="button"
              key={type}
              className={config.type === type ? 'on' : ''}
              aria-pressed={config.type === type}
              onClick={() => set({ type })}
            >
              {label}
            </button>
          ))}
        </div>
        <label>
          Along
          <select
            className="lat-select"
            value={config.x}
            onChange={(event) => set({ x: Number(event.target.value) })}
          >
            {options(columns)}
          </select>
        </label>
        <label>
          Split by
          <select
            className="lat-select"
            value={config.split ?? ''}
            onChange={(event) => {
              const split = event.target.value === '' ? null : Number(event.target.value);
              set({ split, y: split === null ? config.y : config.y.slice(0, 1) });
            }}
          >
            <option value="">Nothing</option>
            {options(columns.filter(({ index }) => index !== config.x))}
          </select>
        </label>
        {model.combined && (
          <label title="Several rows share a value on the horizontal axis">
            Combine
            <select
              className="lat-select"
              value={config.aggregate}
              onChange={(event) => set({ aggregate: event.target.value as Aggregate })}
            >
              {Object.entries(AGGREGATES).map(([key, name]) => (
                <option key={key} value={key}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        {config.type !== 'line' && model.series.length > 1 && (
          <label className="lat-checkline">
            <Checkbox checked={config.stacked} onChange={(stacked) => set({ stacked })} label="Stack" />
            Stack
          </label>
        )}
        <div className="db-chart-values" role="group" aria-label="Values">
          {numeric.map(({ name, index }) => (
            <button
              type="button"
              key={index}
              className={`lat-chip ${config.y.includes(index) ? 'on' : ''}`}
              aria-pressed={config.y.includes(index)}
              onClick={() => set({ y: config.split === null ? toggleValue(config.y, index) : [index] })}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      {model.series.length === 0 ? (
        <EmptyState icon="chart" title="Pick a value" hint="Choose at least one number column above." />
      ) : (
        <Chart
          type={config.type}
          labels={model.labels}
          series={model.series.slice(0, 8)}
          stacked={config.stacked}
          height={300}
          label={`${model.series.map((item) => item.name).join(', ')} along ${result.columns[config.x]!.name}`}
        />
      )}
      <div className="db-chart-note">
        {result.truncated && `Based on the first ${result.rows.length} rows. `}
        {model.dropped > 0 && `${model.dropped} more values do not fit.`}
      </div>
    </div>
  );
}
