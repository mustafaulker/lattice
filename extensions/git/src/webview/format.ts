import {
  formatAutoFetchInterval,
  type GitAutoFetchConfig,
  type GitAutoFetchStatus,
  type GitChangeStatus,
  type GitStatusEntry,
} from '@lattice/protocol';

export function fileName(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? path : path.slice(index + 1);
}

/** Directory part with its trailing slash, ready to print in front of `fileName`. */
export function dirPrefix(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : `${path.slice(0, index)}/`;
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function relativeTime(seconds: number, now = Date.now()): string {
  if (!seconds) return '';
  const diff = Math.max(0, Math.floor(now / 1000) - seconds);
  if (diff < 60) return 'now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / (86400 * 7))}w ago`;
  if (diff < 86400 * 365) return `${Math.floor(diff / (86400 * 30))}mo ago`;
  return `${Math.floor(diff / (86400 * 365))}y ago`;
}

export function absoluteTime(seconds: number): string {
  if (!seconds) return '';
  return new Date(seconds * 1000).toLocaleString();
}

let preferRelative = true;

/** Follows the "relative dates" appearance setting. */
export function configureDates(relative: boolean): void {
  preferRelative = relative;
}

export function displayTime(seconds: number): string {
  return preferRelative ? relativeTime(seconds) : absoluteTime(seconds);
}

/** Status letter for a changed working-tree file; two states are Git-specific. */
export function statusLetter(entry: GitStatusEntry): string {
  if (entry.status === 'untracked') return 'U';
  if (entry.status === 'unmerged') return '!';
  return statusFromDiff(entry.status);
}

/** Status letter for a file inside a diff or a commit. */
export function statusFromDiff(status: GitChangeStatus): string {
  switch (status) {
    case 'added':
      return 'A';
    case 'deleted':
      return 'D';
    case 'renamed':
      return 'R';
    case 'copied':
      return 'C';
    case 'type-changed':
      return 'T';
    default:
      return 'M';
  }
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Compact "2 min ago" label for epoch-millisecond timestamps. */
export function relativeAge(ms: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - ms) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} hr ago`;
  return new Date(ms).toLocaleDateString();
}

/** One-line auto fetch description for tooltips and the status line. */
export function autoFetchSummary(
  config: GitAutoFetchConfig,
  status: GitAutoFetchStatus,
  now = Date.now(),
): string {
  if (config.mode === 'off') return 'Auto fetch is off';
  const scope = config.mode === 'all' ? 'all remotes' : 'default remote';
  if (status.running) return `Auto fetching ${scope}…`;
  const cadence = `${scope} every ${formatAutoFetchInterval(config.interval)}`;
  if (status.lastError) {
    const retry =
      status.nextRunAt !== null
        ? ` · next try in ${formatAutoFetchInterval(Math.max(1, Math.round((status.nextRunAt - now) / 1000)))}`
        : '';
    return `Auto fetch failed (${cadence}): ${status.lastError}${retry}`;
  }
  if (status.lastSuccessAt !== null) {
    return `Auto fetch: ${cadence} · last fetch ${relativeAge(status.lastSuccessAt, now)}`;
  }
  return `Auto fetch: ${cadence}`;
}

/** GitHub and GitLab name the same things differently. */
export function hostingNouns(kind: 'github' | 'gitlab' | undefined) {
  return kind === 'github'
    ? { reviews: 'Pull Requests', review: 'pull request', pipelines: 'Actions', mark: '#' }
    : { reviews: 'Merge Requests', review: 'merge request', pipelines: 'Pipelines', mark: '!' };
}
