import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import type {
  GitHostingKind,
  GitHostingProject,
  GitHostingResult,
  GitMergeRequest,
  GitPipeline,
  GitPipelineJob,
  GitPipelineStatus,
  GitReviewState,
  GitRemote,
} from '@lattice/protocol';

/** Host and project of a remote URL, before an SSH alias is resolved. */
export interface RemoteAddress {
  host: string;
  path: string;
  ssh: boolean;
}

/** Reads `https://host/group/project.git`, `ssh://git@host:22/…` and `git@host:group/project.git`. */
export function parseRemoteUrl(url: string): RemoteAddress | null {
  const value = url.trim();
  const scp = /^(?:[^@/\s]+@)?([\w.-]+):(?!\/\/)([^\\\s]+?)(?:\.git)?\/?$/.exec(value);
  if (scp && !/^[a-z]:$/i.test(`${scp[1]}:`)) {
    return projectPath(scp[2]!)
      ? { host: scp[1]!.toLowerCase(), path: projectPath(scp[2]!)!, ssh: true }
      : null;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  const ssh = parsed.protocol === 'ssh:' || parsed.protocol === 'git+ssh:';
  if (!ssh && parsed.protocol !== 'https:' && parsed.protocol !== 'http:' && parsed.protocol !== 'git:')
    return null;
  const path = projectPath(decodeURIComponent(parsed.pathname));
  if (!path || !parsed.hostname) return null;
  // The SSH port is not the web server's; an HTTPS port is.
  const host = ssh || parsed.protocol === 'git:' ? parsed.hostname : parsed.host;
  return { host: host.toLowerCase(), path, ssh };
}

function projectPath(raw: string): string | null {
  const path = raw.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  return path.includes('/') && !path.split('/').some((part) => !part || part === '.' || part === '..')
    ? path
    : null;
}

/**
 * The kind of server behind a host. `servers` names self-hosted ones; any other host is
 * read as GitLab unless its name says GitHub, because most self-hosted servers are GitLab.
 */
export function hostingKind(host: string, servers: Record<string, unknown> = {}): GitHostingKind | null {
  const configured = servers[host];
  if (configured === 'github' || configured === 'gitlab') return configured;
  if (host === 'github.com' || /(^|[.-])github([.-]|$)/.test(host)) return 'github';
  if (/bitbucket|dev\.azure\.com|visualstudio\.com|codeberg|gitea|sourceforge/.test(host)) return null;
  return 'gitlab';
}

const SSH_HOSTS = new Map<string, Promise<string>>();

/** The host name behind an `~/.ssh/config` alias, as `ssh -G` resolves it; the alias itself otherwise. */
function resolveSshHost(alias: string): Promise<string> {
  if (!/^[\w][\w.-]*$/.test(alias)) return Promise.resolve(alias);
  let pending = SSH_HOSTS.get(alias);
  if (!pending) {
    pending = new Promise((resolve) => {
      execFile('ssh', ['-G', alias], { timeout: 3000, windowsHide: true }, (error, stdout) => {
        const line = error ? undefined : /^hostname\s+(\S+)$/m.exec(stdout)?.[1];
        resolve(line ? line.toLowerCase() : alias);
      });
    });
    SSH_HOSTS.set(alias, pending);
  }
  return pending;
}

export async function hostingProjects(
  remotes: GitRemote[],
  servers: Record<string, unknown>,
): Promise<GitHostingProject[]> {
  const projects = await Promise.all(
    remotes.map(async (remote): Promise<GitHostingProject | null> => {
      const address = parseRemoteUrl(remote.url);
      if (!address) return null;
      const host = address.ssh ? await resolveSshHost(address.host) : address.host;
      const kind = hostingKind(host, servers);
      if (!kind) return null;
      const webUrl = `https://${host}/${address.path}`;
      return { remote: remote.name, kind, host, path: address.path, webUrl, tokenUrl: tokenUrl(kind, host) };
    }),
  );
  return projects.filter((project) => project !== null);
}

function tokenUrl(kind: GitHostingKind, host: string): string | undefined {
  if (kind === 'gitlab') {
    return `https://${host}/-/user_settings/personal_access_tokens?name=Lattice&scopes=read_api`;
  }
  return host === 'github.com'
    ? undefined
    : `https://${host}/settings/tokens/new?description=Lattice&scopes=repo`;
}

/** How long a project whose schedules could not be read keeps its scheduled pipelines untitled. */
const SCHEDULE_RETRY_MS = 10 * 60_000;

/** The server's answer when it refused the request; the list then asks for a sign-in. */
class SignInNeeded extends Error {
  constructor(
    readonly reason: 'limit' | 'private' | 'refused',
    readonly resetAt?: number,
  ) {
    super(reason);
  }
}

type Fetch = typeof fetch;

/**
 * Reads merge requests and pipelines from GitHub and GitLab. github.com uses the editor's
 * GitHub sign-in; other servers use a personal access token kept in SecretStorage.
 */
export class Hosting {
  private readonly users = new Map<string, string>();
  /** Each GitLab project's schedule descriptions by pipeline id, and when reading them last failed. */
  private readonly schedules = new Map<string, { names: Map<number, string>; failedAt: number }>();

  constructor(
    private readonly secrets: vscode.SecretStorage,
    private readonly request: Fetch = fetch,
  ) {}

  async list(
    projects: GitHostingProject[],
    project: GitHostingProject | null,
    list: 'reviews' | 'pipelines',
    options: { limit: number; state?: GitReviewState | 'all'; branch?: string },
  ): Promise<GitHostingResult> {
    if (!project) return { projects, project: null, state: 'none' };
    const token = await this.token(project, false);
    try {
      const user = token ? await this.user(project, token) : undefined;
      if (list === 'reviews') {
        const reviews = await this.reviews(project, token, options.limit, options.state ?? 'open', user);
        return { projects, project, state: 'ok', user, reviews };
      }
      const pipelines = await this.pipelines(project, token, options.limit, options.branch);
      return { projects, project, state: 'ok', user, pipelines };
    } catch (error) {
      if (error instanceof SignInNeeded) {
        return { projects, project, state: 'signin', reason: error.reason, resetAt: error.resetAt };
      }
      throw error;
    }
  }

  /**
   * The commits a merge request compares: where it starts and its head. The server keeps them
   * after a merge or a close, when the branch is often gone.
   */
  async reviewCommits(project: GitHostingProject, number: number): Promise<{ base: string; head: string }> {
    const token = await this.token(project, false);
    const id = Math.trunc(number);
    try {
      if (project.kind === 'gitlab') {
        const review = await this.get<{
          sha?: string;
          diff_refs?: { base_sha?: string; head_sha?: string } | null;
        }>(project, token, `/projects/${encodeURIComponent(project.path)}/merge_requests/${id}`);
        const base = review.diff_refs?.base_sha;
        const head = review.diff_refs?.head_sha ?? review.sha;
        if (!base || !head) throw new Error(`Merge request !${id} has no changes to show yet.`);
        return { base, head };
      }
      const review = await this.get<{ base: { sha: string }; head: { sha: string } }>(
        project,
        token,
        `/repos/${project.path}/pulls/${id}`,
      );
      return { base: review.base.sha, head: review.head.sha };
    } catch (error) {
      if (error instanceof SignInNeeded) throw new Error(`Sign in to ${project.host} first.`);
      throw error;
    }
  }

  /** The jobs of one pipeline, in the order their stages run. */
  async jobs(project: GitHostingProject, pipeline: number): Promise<GitPipelineJob[]> {
    const token = await this.token(project, false);
    const id = Math.trunc(pipeline);
    try {
      if (project.kind === 'gitlab') {
        const items = await this.get<GitLabJob[]>(
          project,
          token,
          `/projects/${encodeURIComponent(project.path)}/pipelines/${id}/jobs`,
          { per_page: '100' },
        );
        // Jobs are created stage by stage, so the order of their ids is the order the stages run.
        return [...items]
          .sort((a, b) => a.id - b.id)
          .map((job) => ({
            id: job.id,
            name: job.name,
            stage: job.stage,
            status: gitLabStatus(job.status),
            url: job.web_url,
            duration: job.duration ?? undefined,
            allowFailure: job.allow_failure,
          }));
      }
      const result = await this.get<{ jobs: GitHubJob[] }>(
        project,
        token,
        `/repos/${project.path}/actions/runs/${id}/jobs`,
        { per_page: '100' },
      );
      return result.jobs.map((job) => ({
        id: job.id,
        name: job.name,
        stage: 'Jobs',
        status: gitHubStatus(job.status, job.conclusion),
        url: job.html_url,
        duration:
          job.started_at && job.completed_at
            ? seconds(job.completed_at) - seconds(job.started_at)
            : undefined,
      }));
    } catch (error) {
      if (error instanceof SignInNeeded) throw new Error(`Sign in to ${project.host} first.`);
      throw error;
    }
  }

  /** Asks for a sign-in or a token; false when the user gave up or the server refused it. */
  async signIn(project: GitHostingProject): Promise<boolean> {
    if (usesEditorSignIn(project)) return Boolean(await this.token(project, true));
    const value = await vscode.window.showInputBox({
      title: `Lattice Git: token for ${project.host}`,
      prompt:
        project.kind === 'gitlab'
          ? 'A personal access token with the read_api scope.'
          : 'A personal access token that can read the repository.',
      password: true,
      ignoreFocusOut: true,
      validateInput: (text) => (text.trim() ? undefined : 'Enter a token.'),
    });
    const token = value?.trim();
    if (!token) return false;
    try {
      await this.user(project, token);
    } catch (error) {
      const reason = error instanceof SignInNeeded ? 'The server refused the token.' : errorText(error);
      void vscode.window.showErrorMessage(`Lattice Git: could not sign in to ${project.host}. ${reason}`);
      return false;
    }
    await this.secrets.store(secretKey(project.host), token);
    return true;
  }

  async signOut(project: GitHostingProject): Promise<void> {
    this.users.delete(project.host);
    await this.secrets.delete(secretKey(project.host));
  }

  private async token(project: GitHostingProject, interactive: boolean): Promise<string | undefined> {
    if (!usesEditorSignIn(project)) return this.secrets.get(secretKey(project.host));
    try {
      const session = await vscode.authentication.getSession(
        'github',
        ['repo'],
        interactive ? { createIfNone: true } : { silent: true },
      );
      return session?.accessToken;
    } catch {
      return undefined;
    }
  }

  private async user(project: GitHostingProject, token: string): Promise<string | undefined> {
    const cached = this.users.get(project.host);
    if (cached) return cached;
    const user = await this.get<{ username?: string; login?: string }>(project, token, '/user');
    const name = user.username ?? user.login;
    if (name) this.users.set(project.host, name);
    return name;
  }

  private async reviews(
    project: GitHostingProject,
    token: string | undefined,
    limit: number,
    state: GitReviewState | 'all',
    user: string | undefined,
  ): Promise<GitMergeRequest[]> {
    const mine = (people: Array<{ username?: string; login?: string } | null | undefined>) =>
      Boolean(user) && people.some((person) => (person?.username ?? person?.login) === user);
    if (project.kind === 'gitlab') {
      const items = await this.get<GitLabMergeRequest[]>(
        project,
        token,
        `/projects/${encodeURIComponent(project.path)}/merge_requests`,
        {
          state: state === 'open' ? 'opened' : state,
          order_by: 'updated_at',
          sort: 'desc',
          per_page: String(limit),
        },
      );
      return items.map((item) => ({
        number: item.iid,
        title: item.title,
        state: item.state === 'merged' ? 'merged' : item.state === 'closed' ? 'closed' : 'open',
        url: item.web_url,
        author: item.author?.username ?? '',
        sourceBranch: item.source_branch,
        targetBranch: item.target_branch,
        fork: item.source_project_id !== item.target_project_id,
        draft: Boolean(item.draft ?? item.work_in_progress),
        updated: seconds(item.updated_at),
        labels: item.labels ?? [],
        mine: mine([item.author, ...(item.assignees ?? []), ...(item.reviewers ?? [])]),
      }));
    }
    // GitHub counts merged pull requests as closed; they are told apart by `merged_at`.
    const items = await this.get<GitHubPullRequest[]>(project, token, `/repos/${project.path}/pulls`, {
      state: state === 'open' ? 'open' : state === 'all' ? 'all' : 'closed',
      sort: 'updated',
      direction: 'desc',
      per_page: String(limit),
    });
    const stateOf = (item: GitHubPullRequest): GitReviewState =>
      item.state === 'open' ? 'open' : item.merged_at ? 'merged' : 'closed';
    return items
      .filter((item) => state === 'all' || stateOf(item) === state)
      .map((item) => ({
        number: item.number,
        title: item.title,
        state: stateOf(item),
        url: item.html_url,
        author: item.user?.login ?? '',
        sourceBranch: item.head.ref,
        targetBranch: item.base.ref,
        fork: item.head.repo?.full_name !== item.base.repo?.full_name,
        draft: Boolean(item.draft),
        updated: seconds(item.updated_at),
        labels: (item.labels ?? []).map((label) => label.name),
        mine: mine([item.user, ...(item.assignees ?? []), ...(item.requested_reviewers ?? [])]),
      }));
  }

  private async pipelines(
    project: GitHostingProject,
    token: string | undefined,
    limit: number,
    branch: string | undefined,
  ): Promise<GitPipeline[]> {
    if (project.kind === 'gitlab') {
      const items = await this.get<GitLabPipeline[]>(
        project,
        token,
        `/projects/${encodeURIComponent(project.path)}/pipelines`,
        { per_page: String(limit), ...(branch ? { ref: branch } : {}) },
      );
      const schedules = await this.scheduleNames(project, token, items);
      return items.map((item) => ({
        id: item.id,
        url: item.web_url,
        status: gitLabStatus(item.status),
        ref: item.ref,
        sha: item.sha,
        // As GitLab titles a pipeline: its name, else its schedule's description, else the commit.
        title: item.name || schedules.get(item.id) || '',
        source: item.source ?? '',
        created: seconds(item.created_at),
      }));
    }
    const result = await this.get<{ workflow_runs: GitHubRun[] }>(
      project,
      token,
      `/repos/${project.path}/actions/runs`,
      { per_page: String(limit), ...(branch ? { branch } : {}) },
    );
    return result.workflow_runs.map((run) => ({
      id: run.id,
      url: run.html_url,
      status: gitHubStatus(run.status, run.conclusion),
      ref: run.head_branch ?? '',
      sha: run.head_sha,
      title: [...new Set([run.name, run.display_title].filter(Boolean))].join(' · '),
      source: run.event ?? '',
      user: run.actor?.login,
      created: seconds(run.run_started_at ?? run.created_at),
    }));
  }

  /**
   * The description of the schedule behind each scheduled pipeline, which the pipeline list
   * leaves out. Read again only when a scheduled pipeline it does not know yet shows up.
   */
  private async scheduleNames(
    project: GitHostingProject,
    token: string | undefined,
    pipelines: GitLabPipeline[],
  ): Promise<Map<number, string>> {
    const key = `${project.host}/${project.path}`;
    const known = this.schedules.get(key) ?? { names: new Map<number, string>(), failedAt: 0 };
    this.schedules.set(key, known);
    const wanted = pipelines.filter((item) => item.source === 'schedule' && !item.name);
    if (wanted.every((item) => known.names.has(item.id))) return known.names;
    // A project whose schedules this token cannot read is not asked on every refresh.
    if (Date.now() - known.failedAt < SCHEDULE_RETRY_MS) return known.names;
    try {
      const path = `/projects/${encodeURIComponent(project.path)}/pipeline_schedules`;
      const since = new Date(Math.min(...wanted.map((item) => Date.parse(item.created_at))) - 60_000);
      const schedules = await this.get<GitLabSchedule[]>(project, token, path, { per_page: '100' });
      const runs = await Promise.all(
        schedules.slice(0, 20).map(async (schedule) => {
          const pipelinesOf = await this.get<Array<{ id: number }>>(
            project,
            token,
            `${path}/${schedule.id}/pipelines`,
            {
              sort: 'desc',
              per_page: '100',
              created_after: since.toISOString(),
            },
          );
          return pipelinesOf.map((run) => [run.id, schedule.description ?? ''] as const);
        }),
      );
      for (const [id, description] of runs.flat()) known.names.set(id, description);
      // One that no schedule claims any more keeps the commit title.
      for (const item of wanted) if (!known.names.has(item.id)) known.names.set(item.id, '');
    } catch {
      known.failedAt = Date.now();
    }
    return known.names;
  }

  private async get<T>(
    project: GitHostingProject,
    token: string | undefined,
    path: string,
    query: Record<string, string> = {},
  ): Promise<T> {
    const url = new URL(`${apiBase(project)}${path}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const headers: Record<string, string> = { 'User-Agent': 'Lattice-Git' };
    if (project.kind === 'gitlab') {
      if (token) headers['PRIVATE-TOKEN'] = token;
    } else {
      headers.Accept = 'application/vnd.github+json';
      headers['X-GitHub-Api-Version'] = '2022-11-28';
      if (token) headers.Authorization = `Bearer ${token}`;
    }
    let response: Response;
    try {
      response = await this.request(url, { headers, signal: AbortSignal.timeout(20_000) });
    } catch (error) {
      throw new Error(`Could not reach ${project.host}: ${errorText(error)}`);
    }
    if (response.ok) return (await response.json()) as T;
    // GitHub allows 60 requests an hour without a sign-in, counted per address: a shared
    // office address runs out fast.
    if (
      response.status === 429 ||
      (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')
    ) {
      if (token) throw new Error(`${project.host} allows no more requests for now. Try again later.`);
      const reset = Number(response.headers.get('x-ratelimit-reset'));
      throw new SignInNeeded('limit', Number.isFinite(reset) && reset > 0 ? reset : undefined);
    }
    // Without a token a private project looks missing; with one, the token is wrong or too weak.
    if (response.status === 401) throw new SignInNeeded(token ? 'refused' : 'private');
    if (!token && (response.status === 403 || response.status === 404)) throw new SignInNeeded('private');
    const detail = await response.text().catch(() => '');
    const message = /"message"\s*:\s*"([^"]+)"/.exec(detail)?.[1] ?? response.statusText;
    if (response.status === 404) {
      throw new Error(`${project.path} was not found on ${project.host}, or the token cannot read it.`);
    }
    throw new Error(`${project.host} answered ${response.status}: ${message}`);
  }
}

function usesEditorSignIn(project: GitHostingProject): boolean {
  return project.kind === 'github' && project.host === 'github.com';
}

function apiBase(project: GitHostingProject): string {
  if (project.kind === 'gitlab') return `https://${project.host}/api/v4`;
  return project.host === 'github.com' ? 'https://api.github.com' : `https://${project.host}/api/v3`;
}

function secretKey(host: string): string {
  return `lattice.git.hostingToken:${host}`;
}

function seconds(iso: string | null | undefined): number {
  const time = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(time) ? Math.floor(time / 1000) : 0;
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: unknown }).cause;
    return cause instanceof Error ? `${error.message} (${cause.message})` : error.message;
  }
  return String(error);
}

export function gitLabStatus(status: string): GitPipelineStatus {
  switch (status) {
    case 'running':
    case 'success':
    case 'failed':
    case 'skipped':
    case 'manual':
      return status;
    case 'canceled':
    case 'canceling':
      return 'canceled';
    default:
      return 'pending';
  }
}

export function gitHubStatus(status: string | null, conclusion: string | null): GitPipelineStatus {
  if (status === 'in_progress') return 'running';
  if (status !== 'completed') return 'pending';
  switch (conclusion) {
    case 'success':
      return 'success';
    case 'failure':
    case 'timed_out':
    case 'startup_failure':
      return 'failed';
    case 'cancelled':
      return 'canceled';
    case 'action_required':
      return 'manual';
    default:
      return 'skipped';
  }
}

interface GitLabPerson {
  username?: string;
}

interface GitLabMergeRequest {
  iid: number;
  title: string;
  state?: string;
  web_url: string;
  author?: GitLabPerson;
  assignees?: GitLabPerson[];
  reviewers?: GitLabPerson[];
  source_branch: string;
  target_branch: string;
  source_project_id: number;
  target_project_id: number;
  draft?: boolean;
  work_in_progress?: boolean;
  updated_at: string;
  labels?: string[];
}

interface GitLabPipeline {
  id: number;
  web_url: string;
  status: string;
  ref: string;
  sha: string;
  name?: string | null;
  source?: string;
  created_at: string;
}

interface GitLabSchedule {
  id: number;
  description?: string | null;
}

interface GitLabJob {
  id: number;
  name: string;
  stage: string;
  status: string;
  web_url: string;
  duration?: number | null;
  allow_failure?: boolean;
}

interface GitHubJob {
  id: number;
  name: string;
  status: string | null;
  conclusion: string | null;
  html_url: string;
  started_at?: string | null;
  completed_at?: string | null;
}

interface GitHubPerson {
  login?: string;
}

interface GitHubPullRequest {
  number: number;
  title: string;
  state?: string;
  merged_at?: string | null;
  html_url: string;
  user?: GitHubPerson | null;
  assignees?: GitHubPerson[] | null;
  requested_reviewers?: GitHubPerson[] | null;
  draft?: boolean;
  head: { ref: string; repo?: { full_name: string } | null };
  base: { ref: string; repo?: { full_name: string } | null };
  updated_at: string;
  labels?: Array<{ name: string }>;
}

interface GitHubRun {
  id: number;
  name?: string | null;
  display_title?: string | null;
  html_url: string;
  status: string | null;
  conclusion: string | null;
  head_branch?: string | null;
  head_sha: string;
  event?: string;
  actor?: GitHubPerson | null;
  created_at: string;
  run_started_at?: string | null;
}
