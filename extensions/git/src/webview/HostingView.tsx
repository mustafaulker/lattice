import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import type {
  GitHostingProject,
  GitHostingResult,
  GitMergeRequest,
  GitPipeline,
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
import { displayTime, shortSha } from './format';

type Section = 'reviews' | 'pipelines';

/** GitHub and GitLab name the same things differently. */
function nouns(project: GitHostingProject | null) {
  return project?.kind === 'github'
    ? { reviews: 'Pull Requests', review: 'pull request', pipelines: 'Actions', mark: '#' }
    : { reviews: 'Merge Requests', review: 'merge request', pipelines: 'Pipelines', mark: '!' };
}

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

/** Open merge requests and recent pipelines of the repository's GitHub or GitLab remote. */
export function HostingView() {
  const settings = useGit((state) => state.config.hosting);
  const branch = useGit((state) => state.repo?.branch ?? null);
  const [section, setSection] = useState<Section>('reviews');
  const [remote, setRemote] = useState<string | undefined>();
  const [onlyMine, setOnlyMine] = useState(settings.reviewFilter === 'mine');
  const [reviewState, setReviewState] = useState<GitReviewState | 'all'>(settings.reviewState);
  const [currentBranch, setCurrentBranch] = useState(settings.pipelineBranch === 'current');
  const [result, setResult] = useState<GitHostingResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const { menu, openMenu } = useMenu();
  const list = useRowList();

  const pipelineBranch = section === 'pipelines' && currentBranch ? (branch ?? undefined) : undefined;
  const load = useCallback(
    async (quiet = false) => {
      const requestId = ++requestSeq.current;
      if (!quiet) setLoading(true);
      try {
        const value = await bridge.request<GitHostingResult>(GIT_METHODS.hosting, {
          remote,
          list: section,
          state: section === 'reviews' ? reviewState : undefined,
          branch: pipelineBranch,
        });
        if (requestId !== requestSeq.current) return;
        setResult(value);
        setError(null);
      } catch (reason) {
        // A failed background refresh keeps the list; the next one may get through.
        if (requestId === requestSeq.current && !quiet) setError(errorDetail(reason) ?? String(reason));
      } finally {
        if (requestId === requestSeq.current) setLoading(false);
      }
    },
    [remote, section, reviewState, pipelineBranch],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const project = result?.project ?? null;
  const words = nouns(project);
  useEffect(() => {
    if (project) useGit.getState().setTabTitle('hosting', nouns(project).reviews);
  }, [project]);

  // Follow pipelines that are still going; the tab only exists here while it is open.
  const pipelines = section === 'pipelines' ? (result?.pipelines ?? null) : null;
  const going = pipelines?.some((item) => item.status === 'running' || item.status === 'pending') ?? false;
  useEffect(() => {
    if (!going || settings.refreshInterval === 0) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load(true);
    }, settings.refreshInterval * 1000);
    return () => clearInterval(timer);
  }, [going, settings.refreshInterval, load]);

  const reviews = section === 'reviews' ? (result?.reviews ?? null) : null;
  const shownReviews = reviews && onlyMine ? reviews.filter((item) => item.mine) : reviews;
  const signedIn = Boolean(result?.user);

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
              void bridge
                .request(GIT_METHODS.hostingSignOut, { remote: project.remote })
                .then(() => void load()),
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
    (result?.projects ?? []).map((item) => ({
      label: `${item.remote === project?.remote ? '● ' : ''}${item.remote} — ${item.host}/${item.path}`,
      icon: 'globe',
      onSelect: () => setRemote(item.remote),
    }));

  const signIn = async () => {
    if (!project) return;
    const done = await bridge
      .request<boolean>(GIT_METHODS.hostingSignIn, { remote: project.remote })
      .catch(() => false);
    if (done) void load();
  };

  let body;
  if (loading && !(reviews ?? pipelines)) {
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
        title={`Sign in to ${project.host}`}
        hint={
          project.tokenUrl
            ? `Lattice reads ${words.reviews.toLowerCase()} and ${words.pipelines.toLowerCase()} with a personal access token${project.kind === 'gitlab' ? ' that has the read_api scope' : ''}. It is kept in the editor's secret storage.`
            : `Lattice reads ${words.reviews.toLowerCase()} and ${words.pipelines.toLowerCase()} with the editor's GitHub account.`
        }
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
              onMenu={openMenu}
            />
          ))}
        </div>
      );
  } else if (project && pipelines) {
    body =
      pipelines.length === 0 ? (
        <EmptyState icon="play" title={`No ${words.pipelines.toLowerCase()}`} />
      ) : (
        <div className="git-hosting-list" {...list}>
          {pipelines.map((pipeline, index) => (
            <PipelineRow key={pipeline.id} first={index === 0} pipeline={pipeline} onMenu={openMenu} />
          ))}
        </div>
      );
  }

  return (
    <div className="git-hosting">
      <div className="git-hosting-bar">
        <div className="lat-segmented" role="group" aria-label="List">
          <button
            type="button"
            className={section === 'reviews' ? 'on' : ''}
            aria-pressed={section === 'reviews'}
            onClick={() => setSection('reviews')}
          >
            <Icon name="git-pull-request" size={11} /> {words.reviews}
            {reviews && <span className="lat-faint">{shownReviews?.length}</span>}
          </button>
          <button
            type="button"
            className={section === 'pipelines' ? 'on' : ''}
            aria-pressed={section === 'pipelines'}
            onClick={() => setSection('pipelines')}
          >
            <Icon name="play" size={11} /> {words.pipelines}
          </button>
        </div>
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
              All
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
              (result?.projects.length ?? 0) > 1
                ? `${project.webUrl} — choose another remote`
                : `${project.remote}: ${project.webUrl}`
            }
            disabled={(result?.projects.length ?? 0) < 2}
            onClick={(event) => openMenu(event, remoteEntries())}
          >
            <Icon name="globe" size={12} />
            <span className="name">
              {project.host}/{project.path}
            </span>
            {(result?.projects.length ?? 0) > 1 && <Icon name="chevron-down" size={10} />}
          </button>
        )}
        {section === 'reviews' && project && branch && result?.state === 'ok' && (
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
  onMenu,
}: {
  first: boolean;
  review: GitMergeRequest;
  project: GitHostingProject;
  mark: string;
  current: boolean;
  onMenu: OpenMenu;
}) {
  const params: GitReviewParams = {
    remote: project.remote,
    number: review.number,
    sourceBranch: review.sourceBranch,
    targetBranch: review.targetBranch,
    fork: review.fork,
  };
  // A merged or closed one usually lost its branch; the server's page still shows it.
  const open = review.state === 'open';
  const entries: MenuEntry[] = [
    { label: 'Open in Browser', icon: 'external', onSelect: () => openUrl(review.url) },
    ...(open
      ? ([
          { label: 'Show Changes', icon: 'columns', onSelect: () => void showChanges(params) },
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
      className={`git-hosting-row state-${review.state} ${review.draft ? 'draft' : ''}`}
      data-row={review.number}
      tabIndex={first ? 0 : -1}
      title={`${review.title}\n${review.url}`}
      onClick={() => openUrl(review.url)}
      onContextMenu={(event) => onMenu(event, entries)}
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
      <span className="git-hosting-time">{displayTime(review.updated)}</span>
      {open && (
        <span className="git-hosting-actions">
          <IconButton
            icon="columns"
            label="Show changes"
            onClick={(event) => {
              event.stopPropagation();
              void showChanges(params);
            }}
          />
          <IconButton
            icon="git-branch"
            label={current ? 'Already checked out' : 'Check out'}
            disabled={current}
            onClick={(event) => {
              event.stopPropagation();
              void checkOut(params, project);
            }}
          />
        </span>
      )}
    </div>
  );
}

function PipelineRow({
  first,
  pipeline,
  onMenu,
}: {
  first: boolean;
  pipeline: GitPipeline;
  onMenu: OpenMenu;
}) {
  const status = STATUS[pipeline.status];
  const entries: MenuEntry[] = [
    { label: 'Open in Browser', icon: 'external', onSelect: () => openUrl(pipeline.url) },
    { separator: true },
    { label: 'Copy Link', icon: 'link', onSelect: () => void useGit.getState().copy(pipeline.url) },
    { label: 'Copy Commit Hash', icon: 'copy', onSelect: () => void useGit.getState().copy(pipeline.sha) },
  ];
  return (
    <div
      className={`git-hosting-row status-${pipeline.status}`}
      data-row={pipeline.id}
      tabIndex={first ? 0 : -1}
      title={`${status.label}\n${pipeline.url}`}
      onClick={() => openUrl(pipeline.url)}
      onContextMenu={(event) => onMenu(event, entries)}
    >
      <span className="git-hosting-icon" aria-label={status.label}>
        {status.icon ? <Icon name={status.icon} size={14} /> : <span className="lat-spinner small" />}
      </span>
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
    </div>
  );
}

/** GitLab runs merge request pipelines on `refs/merge-requests/<n>/head`; `!<n>` says the same. */
function shortRef(ref: string): string {
  const review = /^refs\/merge-requests\/(\d+)\/(?:head|merge|train)$/.exec(ref);
  return review ? `!${review[1]}` : ref;
}

function openUrl(url: string): void {
  void bridge.request(GIT_METHODS.openUrl, { url }).catch((error) => {
    useGit.getState().toast('error', 'Could not open the link.', errorDetail(error));
  });
}

/** Fetches both sides, then compares them as the merge request does: since the branches split. */
async function showChanges(params: GitReviewParams): Promise<void> {
  const store = useGit.getState();
  const result = (await store.runAction(GIT_METHODS.reviewFetch, params)) as GitReviewFetchResult;
  if (result.ok && result.base && result.head) {
    store.openCompare({ base: result.base, head: result.head, mergeBase: true });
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
