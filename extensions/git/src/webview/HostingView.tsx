import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import type {
  GitHostingProject,
  GitHostingResult,
  GitMergeRequest,
  GitPipeline,
  GitPipelineJob,
  GitPipelineStatus,
  GitReviewFetchResult,
  GitReviewParams,
  GitReviewState,
} from '@lattice/protocol';
import { GIT_METHODS } from '@lattice/protocol';
import {
  Button,
  EmptyState,
  Icon,
  IconButton,
  Loading,
  bridge,
  errorDetail,
  type IconName,
  type MenuEntry,
} from '@lattice/ui/core';
import { useMenu, useRowList } from './rowList';
import { useGit } from './store';
import { displayTime, hostingNouns, shortSha } from './format';

type Section = 'reviews' | 'pipelines';

const REVIEW_STATES: Array<[GitReviewState | 'all', string]> = [
  ['open', 'Open'],
  ['merged', 'Merged'],
  ['closed', 'Closed'],
  ['all', 'All'],
];

const STATUS: Record<GitPipelineStatus, { icon: IconName | null; label: string }> = {
  running: { icon: null, label: 'Running' },
  pending: { icon: 'clock', label: 'Waiting' },
  success: { icon: 'success', label: 'Passed' },
  failed: { icon: 'error', label: 'Failed' },
  canceled: { icon: 'stop', label: 'Canceled' },
  skipped: { icon: 'minus', label: 'Skipped' },
  manual: { icon: 'play', label: 'Waiting for a manual action' },
};

/** A list read this recently is shown again as it is; an older one is read again behind it. */
const FRESH_MS = 60_000;

/** Jobs of finished pipelines, which do not change; opening one again shows them at once. */
const finishedJobs = new Map<string, GitPipelineJob[]>();

function isGoing(status: GitPipelineStatus): boolean {
  return status === 'running' || status === 'pending';
}

/** Merge requests or recent pipelines of the repository's GitHub or GitLab remote. */
export function HostingView({ section }: { section: Section }) {
  const settings = useGit((state) => state.config.hosting);
  const branch = useGit((state) => state.repo?.branch ?? null);
  const [remote, setRemote] = useState<string | undefined>();
  const [onlyMine, setOnlyMine] = useState(settings.reviewFilter === 'mine');
  const [reviewState, setReviewState] = useState<GitReviewState | 'all'>(settings.reviewState);
  const [currentBranch, setCurrentBranch] = useState(settings.pipelineBranch === 'current');
  /** Every list read in this tab by what it shows, so going back to a filter shows it at once. */
  const [lists, setLists] = useState<Readonly<Record<string, GitHostingResult>>>({});
  const [latest, setLatest] = useState<GitHostingResult | null>(null);
  const [loadingKeys, setLoadingKeys] = useState<ReadonlySet<string>>(new Set());
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<number>>(new Set());
  const [refreshed, setRefreshed] = useState(0);
  const requestSeq = useRef(0);
  /** The newest request for each list, and when it was asked for. */
  const reads = useRef(new Map<string, { id: number; at: number }>());
  const { menu, openMenu } = useMenu();
  const list = useRowList();

  const pipelineBranch = section === 'pipelines' && currentBranch ? (branch ?? undefined) : undefined;
  const listKey = [remote ?? '', section, reviewState, pipelineBranch ?? ''].join('\n');
  const result = lists[listKey] ?? null;
  const loading = loadingKeys.has(listKey);
  const error = failure?.key === listKey ? failure.message : null;
  const load = useCallback(
    async (quiet = false) => {
      const key = listKey;
      const id = ++requestSeq.current;
      reads.current.set(key, { id, at: Date.now() });
      const newest = () => reads.current.get(key)?.id === id;
      if (!quiet) setLoadingKeys((keys) => new Set(keys).add(key));
      try {
        const value = await bridge.request<GitHostingResult>(GIT_METHODS.hosting, {
          remote,
          list: section,
          state: section === 'reviews' ? reviewState : undefined,
          branch: pipelineBranch,
        });
        if (!newest()) return;
        setLists((all) => ({ ...all, [key]: value }));
        setLatest(value);
        setFailure((failed) => (failed?.key === key ? null : failed));
        setRefreshed((count) => count + 1);
      } catch (reason) {
        if (!newest()) return;
        // A failed background refresh keeps the list; showing it again retries.
        reads.current.set(key, { id, at: 0 });
        if (!quiet) setFailure({ key, message: errorDetail(reason) ?? String(reason) });
      } finally {
        if (newest()) {
          setLoadingKeys((keys) => {
            if (!keys.has(key)) return keys;
            const next = new Set(keys);
            next.delete(key);
            return next;
          });
        }
      }
    },
    [remote, section, reviewState, pipelineBranch, listKey],
  );
  /** Another account sees other lists: forget every one read so far. */
  const reloadAll = useCallback(() => {
    reads.current.clear();
    setLists({});
    void load();
  }, [load]);

  // The bar keeps the last answer while another filter's list is on its way.
  const shell = result ?? latest;
  const project = shell?.project ?? null;
  const words = hostingNouns(project?.kind);
  // The remote picked here may be on the other service, which names the list differently.
  useEffect(() => {
    if (!project) return;
    const nouns = hostingNouns(project.kind);
    useGit.getState().setTabTitle(section, section === 'reviews' ? nouns.reviews : nouns.pipelines);
  }, [project, section]);

  // Read the list when the tab is shown unless the one on screen is recent, and
  // follow pipelines that are still going. A hidden tab's effects stop, and so does this.
  const pipelines = section === 'pipelines' ? (result?.pipelines ?? null) : null;
  const going = pipelines?.some((item) => isGoing(item.status)) ?? false;
  const every = going && settings.refreshInterval > 0 ? settings.refreshInterval * 1000 : 0;
  const hasList = result !== null;
  useEffect(() => {
    const read = reads.current.get(listKey);
    if (!read || Date.now() - read.at >= (every || FRESH_MS)) void load(hasList);
    if (!every) return;
    const timer = setInterval(() => {
      if (bridge.visible) void load(true);
    }, every);
    return () => clearInterval(timer);
  }, [load, listKey, every, hasList]);

  const reviews = section === 'reviews' ? (result?.reviews ?? null) : null;
  const shownReviews = reviews && onlyMine ? reviews.filter((item) => item.mine) : reviews;
  const signedIn = Boolean(shell?.user);
  const projects = shell?.projects ?? [];

  const moreEntries = (): MenuEntry[] => [
    {
      label: 'Open Project in Browser',
      icon: 'external',
      disabled: !project,
      onSelect: () => project && openUrl(project.webUrl),
    },
    ...(project?.tokenUrl && signedIn
      ? ([
          {
            label: `Forget the Token for ${project.host}`,
            icon: 'key',
            onSelect: () =>
              void bridge.request(GIT_METHODS.hostingSignOut, { remote: project.remote }).then(reloadAll),
          },
        ] as MenuEntry[])
      : []),
    { separator: true },
    {
      label: 'Settings…',
      icon: 'settings',
      onSelect: () => void useGit.getState().openSettings('lattice.git.hosting'),
    },
  ];

  const remoteEntries = (): MenuEntry[] =>
    projects.map((item) => ({
      label: `${item.remote === project?.remote ? '● ' : ''}${item.remote} — ${item.host}/${item.path}`,
      icon: 'globe',
      onSelect: () => setRemote(item.remote),
    }));

  const signIn = async () => {
    if (!project) return;
    const done = await bridge
      .request<boolean>(GIT_METHODS.hostingSignIn, { remote: project.remote })
      .catch(() => false);
    if (done) reloadAll();
  };

  let body;
  if (!(reviews ?? pipelines) && (loading || (!result && !error))) {
    body = <Loading label={section === 'reviews' ? `Loading ${words.reviews.toLowerCase()}…` : 'Loading…'} />;
  } else if (error) {
    body = (
      <EmptyState
        icon="error"
        title={`Could not load the ${section === 'reviews' ? words.reviews.toLowerCase() : words.pipelines.toLowerCase()}`}
        hint={error}
        action={
          <Button variant="secondary" onClick={() => void load()}>
            Retry
          </Button>
        }
      />
    );
  } else if (result?.state === 'none') {
    body = (
      <EmptyState
        icon="git-pull-request"
        title="No GitHub or GitLab remote"
        hint="Add a remote on GitHub or GitLab. Name self-hosted GitHub servers in the lattice.git.hosting.servers setting."
      />
    );
  } else if (result?.state === 'signin' && project) {
    body = (
      <EmptyState
        icon="lock"
        title={
          result.reason === 'limit' ? `${project.host} needs a sign-in for now` : `Sign in to ${project.host}`
        }
        hint={signInHint(result, project, words)}
        action={
          <span className="lat-row" style={{ gap: 8 }}>
            {project.tokenUrl && (
              <Button variant="secondary" icon="external" onClick={() => openUrl(project.tokenUrl!)}>
                Create a Token
              </Button>
            )}
            <Button variant="primary" icon="key" onClick={() => void signIn()}>
              {project.tokenUrl ? 'Enter Token…' : 'Sign in with GitHub'}
            </Button>
          </span>
        }
      />
    );
  } else if (project && shownReviews) {
    body =
      shownReviews.length === 0 ? (
        <EmptyState
          icon="git-pull-request"
          title={`No ${reviewState === 'all' ? '' : `${reviewState} `}${words.review}s${onlyMine ? ' of yours' : ''}`}
        />
      ) : (
        <div className="git-hosting-list" {...list}>
          {shownReviews.map((review, index) => (
            <ReviewRow
              key={review.number}
              first={index === 0}
              review={review}
              project={project}
              mark={words.mark}
              current={review.state === 'open' && !review.fork && review.sourceBranch === branch}
              selected={selected === review.number}
              onSelect={() => setSelected(review.number)}
              onMenu={openMenu}
            />
          ))}
        </div>
      );
  } else if (project && pipelines) {
    body =
      pipelines.length === 0 ? (
        <EmptyState icon="pipeline" title={`No ${words.pipelines.toLowerCase()}`} />
      ) : (
        <div className="git-hosting-list" {...list}>
          {pipelines.map((pipeline, index) => (
            <PipelineRow
              key={pipeline.id}
              first={index === 0}
              pipeline={pipeline}
              remote={project.remote}
              expanded={expanded.has(pipeline.id)}
              refreshed={refreshed}
              onToggle={() =>
                setExpanded((current) => {
                  const next = new Set(current);
                  if (!next.delete(pipeline.id)) next.add(pipeline.id);
                  return next;
                })
              }
              onMenu={openMenu}
            />
          ))}
        </div>
      );
  }

  return (
    <div className="git-hosting">
      <div className="git-hosting-bar">
        {section === 'reviews' && (
          <div className="lat-segmented" role="group" aria-label="State">
            {REVIEW_STATES.map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={reviewState === value ? 'on' : ''}
                aria-pressed={reviewState === value}
                onClick={() => setReviewState(value)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {section === 'reviews' ? (
          <div className="lat-segmented" role="group" aria-label="Whose">
            <button type="button" className={onlyMine ? '' : 'on'} onClick={() => setOnlyMine(false)}>
              Everyone
            </button>
            <button
              type="button"
              className={onlyMine ? 'on' : ''}
              disabled={!signedIn}
              title={
                signedIn
                  ? `Yours, assigned to you or waiting for your review`
                  : `Sign in to ${project?.host ?? 'the server'} to see yours`
              }
              onClick={() => setOnlyMine(true)}
            >
              Mine
            </button>
          </div>
        ) : (
          <div className="lat-segmented" role="group" aria-label="Branches">
            <button
              type="button"
              className={currentBranch ? '' : 'on'}
              onClick={() => setCurrentBranch(false)}
            >
              All branches
            </button>
            <button
              type="button"
              className={currentBranch ? 'on' : ''}
              disabled={!branch}
              title={branch ? `Only ${branch}` : 'Check out a branch first'}
              onClick={() => setCurrentBranch(true)}
            >
              Current branch
            </button>
          </div>
        )}
        {loading && (reviews ?? pipelines) && <span className="lat-spinner small" />}
        <span className="grow" />
        {project && (
          <button
            type="button"
            className="lat-btn git-hosting-project"
            title={
              projects.length > 1
                ? `${project.webUrl} — choose another remote`
                : `${project.remote}: ${project.webUrl}`
            }
            disabled={projects.length < 2}
            onClick={(event) => openMenu(event, remoteEntries())}
          >
            <Icon name="globe" size={12} />
            <span className="name">
              {project.host}/{project.path}
            </span>
            {projects.length > 1 && <Icon name="chevron-down" size={10} />}
          </button>
        )}
        {section === 'reviews' && project && branch && shell?.state === 'ok' && (
          <Button
            icon="plus"
            title={`Open a new ${words.review} for ${branch} in the browser`}
            onClick={() => openUrl(newReviewUrl(project, branch))}
          >
            New
          </Button>
        )}
        <IconButton icon="refresh" label="Refresh" onClick={() => void load()} />
        <IconButton icon="more" label="More" onClick={(event) => openMenu(event, moreEntries())} />
      </div>
      <div className="git-hosting-body">{body}</div>
      {menu}
    </div>
  );
}

type OpenMenu = (event: MouseEvent<HTMLElement>, entries: MenuEntry[]) => void;

function ReviewRow({
  first,
  review,
  project,
  mark,
  current,
  selected,
  onSelect,
  onMenu,
}: {
  first: boolean;
  review: GitMergeRequest;
  project: GitHostingProject;
  mark: string;
  current: boolean;
  selected: boolean;
  onSelect: () => void;
  onMenu: OpenMenu;
}) {
  const params: GitReviewParams = {
    remote: project.remote,
    number: review.number,
    sourceBranch: review.sourceBranch,
    targetBranch: review.targetBranch,
    fork: review.fork,
    state: review.state,
  };
  const shown = () => void showChanges(params, review, mark);
  // A merged or closed one usually lost its branch, but the server keeps its changes.
  const open = review.state === 'open';
  const entries: MenuEntry[] = [
    { label: 'Open in Browser', icon: 'external', onSelect: () => openUrl(review.url) },
    { label: 'Show Changes', icon: 'columns', onSelect: shown },
    ...(open
      ? ([
          {
            label: 'Check Out',
            icon: 'git-branch',
            disabled: current,
            onSelect: () => void checkOut(params, project),
          },
        ] as MenuEntry[])
      : []),
    { separator: true },
    { label: 'Copy Link', icon: 'link', onSelect: () => void useGit.getState().copy(review.url) },
    {
      label: 'Copy Branch Name',
      icon: 'copy',
      onSelect: () => void useGit.getState().copy(review.sourceBranch),
    },
  ];
  return (
    <div
      className={`git-hosting-row state-${review.state} ${review.draft ? 'draft' : ''} ${selected ? 'selected' : ''}`}
      data-row={review.number}
      tabIndex={first ? 0 : -1}
      title="Double-click or press Enter to show the changes"
      onClick={onSelect}
      onDoubleClick={shown}
      onKeyDown={(event) => {
        // Enter shows the changes here; the list would only click the row.
        if (event.key !== 'Enter' || event.target !== event.currentTarget) return;
        event.preventDefault();
        event.stopPropagation();
        shown();
      }}
      onContextMenu={(event) => {
        onSelect();
        onMenu(event, entries);
      }}
    >
      <Icon name="git-pull-request" size={14} className="git-hosting-icon" />
      <div className="git-hosting-main">
        <div className="git-hosting-title">
          <span className="text">{review.title}</span>
          {!open && <span className={`git-ref-badge remote state-${review.state}`}>{review.state}</span>}
          {review.draft && <span className="git-ref-badge remote">Draft</span>}
          {review.fork && (
            <span className="git-ref-badge remote" title="The branch lives in another repository">
              fork
            </span>
          )}
          {current && <span className="git-ref-badge local">current branch</span>}
        </div>
        <div className="git-hosting-meta">
          <span>
            {mark}
            {review.number}
          </span>
          <span>{review.author}</span>
          <span className="mono">
            {review.sourceBranch} → {review.targetBranch}
          </span>
          {review.labels.slice(0, 3).map((label) => (
            <span key={label} className="git-hosting-label">
              {label}
            </span>
          ))}
        </div>
      </div>
      <span className="git-hosting-actions">
        <IconButton
          icon="columns"
          label="Show changes"
          onClick={(event) => {
            event.stopPropagation();
            shown();
          }}
        />
        {open && (
          <IconButton
            icon="git-branch"
            label={current ? 'Already checked out' : 'Check out'}
            disabled={current}
            onClick={(event) => {
              event.stopPropagation();
              void checkOut(params, project);
            }}
          />
        )}
      </span>
      <span className="git-hosting-time">{displayTime(review.updated)}</span>
      <OpenButton url={review.url} label={`Open ${mark}${review.number} in the browser`} />
    </div>
  );
}

function PipelineRow({
  first,
  pipeline,
  remote,
  expanded,
  refreshed,
  onToggle,
  onMenu,
}: {
  first: boolean;
  pipeline: GitPipeline;
  remote: string;
  expanded: boolean;
  /** Changes each time the list reloads, so open jobs follow it. */
  refreshed: number;
  onToggle: () => void;
  onMenu: OpenMenu;
}) {
  const entries: MenuEntry[] = [
    { label: 'Open in Browser', icon: 'external', onSelect: () => openUrl(pipeline.url) },
    { separator: true },
    { label: 'Copy Link', icon: 'link', onSelect: () => void useGit.getState().copy(pipeline.url) },
    { label: 'Copy Commit Hash', icon: 'copy', onSelect: () => void useGit.getState().copy(pipeline.sha) },
  ];
  return (
    <>
      <div
        className={`git-hosting-row status-${pipeline.status} ${expanded ? 'expanded' : ''}`}
        data-row={pipeline.id}
        tabIndex={first ? 0 : -1}
        aria-expanded={expanded}
        title={expanded ? 'Hide the jobs' : 'Show the jobs'}
        onClick={onToggle}
        onContextMenu={(event) => onMenu(event, entries)}
      >
        <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={11} className="git-hosting-chevron" />
        <StatusIcon status={pipeline.status} />
        <div className="git-hosting-main">
          <div className="git-hosting-title">
            <span className="text">{pipeline.title || shortSha(pipeline.sha)}</span>
          </div>
          <div className="git-hosting-meta">
            <span>#{pipeline.id}</span>
            <span className="mono">{shortRef(pipeline.ref)}</span>
            <span className="mono">{shortSha(pipeline.sha)}</span>
            {pipeline.source && <span>{pipeline.source.replaceAll('_', ' ')}</span>}
            {pipeline.user && <span>{pipeline.user}</span>}
          </div>
        </div>
        <span className="git-hosting-time">{displayTime(pipeline.created)}</span>
        <OpenButton url={pipeline.url} label={`Open #${pipeline.id} in the browser`} />
      </div>
      {expanded && <PipelineJobs remote={remote} pipeline={pipeline} refreshed={refreshed} />}
    </>
  );
}

/** The way to the server's page; the row itself opens nothing. */
function OpenButton({ url, label }: { url: string; label: string }) {
  return (
    <IconButton
      icon="external"
      label={label}
      className="git-hosting-open"
      size={13}
      onClick={(event) => {
        event.stopPropagation();
        openUrl(url);
      }}
    />
  );
}

function StatusIcon({ status, allowFailure }: { status: GitPipelineStatus; allowFailure?: boolean }) {
  const shown = STATUS[status];
  const tone = status === 'failed' && allowFailure ? 'warning' : status;
  return (
    <span
      className={`git-status-icon status-${tone}`}
      aria-label={allowFailure && status === 'failed' ? 'Failed, allowed to fail' : shown.label}
    >
      {shown.icon ? (
        <Icon name={allowFailure && status === 'failed' ? 'warning' : shown.icon} size={14} />
      ) : (
        <span className="lat-spinner small" />
      )}
    </span>
  );
}

/** The jobs of a pipeline in columns by stage, as the server's pipeline page lays them out. */
function PipelineJobs({
  remote,
  pipeline,
  refreshed,
}: {
  remote: string;
  pipeline: GitPipeline;
  refreshed: number;
}) {
  // A finished pipeline's jobs stay as they are; a going one's are read with each list.
  const going = isGoing(pipeline.status);
  // The pipeline's address tells it apart across remotes and repositories.
  const key = [pipeline.url, pipeline.status, going ? refreshed : ''].join('\n');
  const kept = going ? undefined : finishedJobs.get(key);
  const [jobs, setJobs] = useState<GitPipelineJob[] | null>(kept ?? null);
  const [error, setError] = useState<string | null>(null);
  const readKey = useRef<string | null>(kept ? key : null);
  useEffect(() => {
    if (readKey.current === key) return;
    let live = true;
    bridge
      .request<GitPipelineJob[]>(GIT_METHODS.pipelineJobs, { remote, id: pipeline.id })
      .then((value) => {
        if (!live) return;
        readKey.current = key;
        if (!going) {
          finishedJobs.set(key, value);
          if (finishedJobs.size > 50) finishedJobs.delete(finishedJobs.keys().next().value!);
        }
        setJobs(value);
        setError(null);
      })
      .catch((reason) => live && setError(errorDetail(reason) ?? String(reason)));
    return () => {
      live = false;
    };
  }, [key, remote, pipeline.id, going]);

  if (error) return <div className="git-pipeline-jobs empty">{error}</div>;
  if (!jobs) {
    return (
      <div className="git-pipeline-jobs empty">
        <span className="lat-spinner small" /> Loading jobs…
      </div>
    );
  }
  if (jobs.length === 0) return <div className="git-pipeline-jobs empty">No jobs.</div>;
  const stages = [...new Set(jobs.map((job) => job.stage))].map((stage) => ({
    stage,
    jobs: jobs.filter((job) => job.stage === stage),
  }));
  return (
    <div className="git-pipeline-jobs">
      {stages.map(({ stage, jobs: stageJobs }) => (
        <div key={stage} className="git-pipeline-stage">
          <div className="git-pipeline-stage-name">{stage}</div>
          <div className="git-pipeline-stage-jobs">
            {stageJobs.map((job) => (
              <button
                key={job.id}
                type="button"
                className="git-pipeline-job"
                title={`${job.name} — ${STATUS[job.status].label}${job.allowFailure && job.status === 'failed' ? ', allowed to fail' : ''}. Open its log in the browser.`}
                onClick={() => openUrl(job.url)}
              >
                <StatusIcon status={job.status} allowFailure={job.allowFailure} />
                <span className="name">{job.name}</span>
                {job.duration !== undefined && <span className="duration">{duration(job.duration)}</span>}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** "45s", "3m 12s", "1h 4m". */
function duration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  if (total < 3600) return `${Math.floor(total / 60)}m ${total % 60}s`;
  return `${Math.floor(total / 3600)}h ${Math.floor((total % 3600) / 60)}m`;
}

/** GitLab runs merge request pipelines on `refs/merge-requests/<n>/head`; `!<n>` says the same. */
function shortRef(ref: string): string {
  const review = /^refs\/merge-requests\/(\d+)\/(?:head|merge|train)$/.exec(ref);
  return review ? `!${review[1]}` : ref;
}

/** Why the server wants a sign-in, and what it is used for. */
function signInHint(
  result: GitHostingResult,
  project: GitHostingProject,
  words: ReturnType<typeof hostingNouns>,
): string {
  const what = `${words.reviews.toLowerCase()} and ${words.pipelines.toLowerCase()}`;
  const how = project.tokenUrl
    ? `a personal access token${project.kind === 'gitlab' ? ' with the read_api scope' : ''}, kept in the editor's secret storage`
    : "the editor's GitHub account";
  if (result.reason === 'limit') {
    const until = result.resetAt
      ? ` until ${new Date(result.resetAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
      : '';
    return `${project.host} answers only 60 requests an hour without a sign-in, and this network has used them${until}. Signed in, Lattice reads ${what} with ${how}.`;
  }
  if (result.reason === 'refused')
    return `${project.host} refused the saved token. Lattice reads ${what} with ${how}.`;
  return `${project.path} is private or does not exist without a sign-in. Lattice reads ${what} with ${how}.`;
}

function openUrl(url: string): void {
  void bridge.request(GIT_METHODS.openUrl, { url }).catch((error) => {
    useGit.getState().toast('error', 'Could not open the link.', errorDetail(error));
  });
}

/** Fetches both sides, then compares them as the merge request does: since the branches split. */
async function showChanges(params: GitReviewParams, review: GitMergeRequest, mark: string): Promise<void> {
  const store = useGit.getState();
  // A merged or closed one no longer moves, so its open comparison is still right.
  const open = store.tabs.find((tab) => tab.kind === 'compare' && tab.review?.url === review.url);
  if (open && review.state !== 'open') {
    store.activateTab(open.id);
    return;
  }
  const result = (await store.runAction(GIT_METHODS.reviewFetch, params)) as GitReviewFetchResult;
  if (result.ok && result.base && result.head) {
    store.openCompare({
      base: result.base,
      head: result.head,
      mergeBase: true,
      review: {
        label: `${mark}${review.number}`,
        title: review.title,
        url: review.url,
        state: review.state,
        draft: review.draft,
        author: review.author,
        sourceBranch: review.sourceBranch,
        targetBranch: review.targetBranch,
      },
    });
  }
}

async function checkOut(params: GitReviewParams, project: GitHostingProject): Promise<void> {
  const name = params.fork
    ? `${project.kind === 'github' ? 'pr' : 'mr'}-${params.number}`
    : params.sourceBranch;
  await useGit.getState().runAction(GIT_METHODS.reviewCheckout, params, `Checked out ${name}.`);
}

function newReviewUrl(project: GitHostingProject, branch: string): string {
  if (project.kind === 'gitlab') {
    return `${project.webUrl}/-/merge_requests/new?${new URLSearchParams({ 'merge_request[source_branch]': branch })}`;
  }
  return `${project.webUrl}/compare/${branch.split('/').map(encodeURIComponent).join('/')}?expand=1`;
}
