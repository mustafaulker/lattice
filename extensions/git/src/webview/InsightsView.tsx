import { plural } from '@lattice/protocol';
import { useMemo } from 'react';
import type { GitInsights } from '@lattice/protocol';
import { Chart, EmptyState, Heatmap, IconButton, Loading, Ranking, StatTile } from '@lattice/ui/core';
import { useGit } from './store';

const DAY = 86_400_000;
const WEEKS = 53;

/** How the current branch came to be: when, by whom, and where most of the work goes. */
export function InsightsView() {
  const insights = useGit((state) => state.insights);
  const loading = useGit((state) => state.insightsLoading);
  const branch = useGit((state) => state.repo?.branch);
  const figures = useMemo(() => (insights ? summarize(insights) : null), [insights]);

  if (!insights || !figures) return loading ? <Loading label="Reading the history…" /> : null;
  if (insights.commits.length === 0) {
    return (
      <EmptyState icon="chart" title="No commits in the last year" hint="There is nothing to draw yet." />
    );
  }
  const { counts, start, weeks, weekLabels, people, recent, before, weekday } = figures;
  const change = recent - before;

  return (
    <div className="git-insights">
      <header>
        <h2>{branch ?? 'This commit'}</h2>
        <span className="lat-faint">
          The last twelve months{insights.truncated ? ', newest 20,000 commits' : ''}
        </span>
        <span className="grow" />
        <IconButton
          icon="refresh"
          label="Read again"
          disabled={loading}
          onClick={() => void useGit.getState().loadInsights()}
        />
      </header>
      <div className="tiles">
        <StatTile
          label="Commits in 30 days"
          value={String(recent)}
          hint={
            change === 0
              ? 'As many as in the 30 days before'
              : `${Math.abs(change)} ${change > 0 ? 'more' : 'fewer'} than in the 30 days before`
          }
        />
        <StatTile
          label="Commits in a year"
          value={insights.commits.length.toLocaleString()}
          history={weeks}
        />
        <StatTile
          label="People"
          value={String(people.length)}
          hint={people[0] && `${people[0].name} most often`}
        />
        <StatTile label="Busiest day" value={weekday} />
      </div>
      <section>
        <h3>Commits per day</h3>
        <Heatmap
          start={start}
          counts={counts}
          unit={['commit', 'commits']}
          label={`${plural(insights.commits.length, 'commit')} in the last year`}
        />
      </section>
      <section>
        <h3>Commits per week</h3>
        <Chart
          type="area"
          labels={weekLabels}
          series={[{ name: 'Commits', values: weeks }]}
          height={170}
          label="Commits per week in the last year"
        />
      </section>
      <div className="columns">
        <section>
          <h3>Who commits</h3>
          <Ranking
            items={people
              .slice(0, 8)
              .map(({ name, email, commits }) => ({ name, title: `${name} <${email}>`, value: commits }))}
            onSelect={(index) => void useGit.getState().showAuthor(people[index]!.email)}
          />
        </section>
        <section>
          <h3>Files that change most, 90 days</h3>
          {insights.files.length > 0 ? (
            <Ranking
              items={insights.files
                .slice(0, 8)
                .map(({ path, commits }) => ({ name: shortPath(path), title: path, value: commits }))}
              onSelect={(index) => void useGit.getState().openHistory(insights.files[index]!.path)}
            />
          ) : (
            <p className="lat-faint">No file changed in this time.</p>
          )}
        </section>
      </div>
    </div>
  );
}

/** The file with its folder, because many projects have several files of one name. */
function shortPath(path: string): string {
  return path.split('/').slice(-2).join('/');
}

function summarize({ commits, authors }: GitInsights) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(today);
  // Weeks begin on Monday, and the last column is the current week.
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7) - (WEEKS - 1) * 7);
  const days = Math.round((today.getTime() - start.getTime()) / DAY) + 1;
  const counts = Array.from({ length: days }, () => 0);
  const weekdays = Array.from({ length: 7 }, () => 0);
  const perAuthor = authors.map(() => 0);
  let recent = 0;
  let before = 0;
  for (const [time, author] of commits) {
    const date = new Date(time * 1000);
    perAuthor[author]!++;
    weekdays[(date.getDay() + 6) % 7]!++;
    const age = (Date.now() - date.getTime()) / DAY;
    if (age < 30) recent++;
    else if (age < 60) before++;
    date.setHours(0, 0, 0, 0);
    // Rounded, because a day is 23 or 25 hours long when the clock changes.
    const index = Math.round((date.getTime() - start.getTime()) / DAY);
    if (index >= 0 && index < days) counts[index]!++;
  }
  const weeks = Array.from({ length: WEEKS }, (_, week) =>
    counts.slice(week * 7, week * 7 + 7).reduce((sum, count) => sum + count, 0),
  );
  const dateOf = (index: number) => {
    const date = new Date(start);
    date.setDate(date.getDate() + index);
    return date;
  };
  return {
    start,
    counts,
    weeks,
    weekLabels: weeks.map((_, week) =>
      dateOf(week * 7).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
    ),
    people: authors
      .map((author, index) => ({ ...author, commits: perAuthor[index]! }))
      .sort((a, b) => b.commits - a.commits),
    recent,
    before,
    weekday: dateOf(weekdays.indexOf(Math.max(...weekdays))).toLocaleDateString(undefined, {
      weekday: 'long',
    }),
  };
}
