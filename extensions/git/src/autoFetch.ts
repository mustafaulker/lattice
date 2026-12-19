import * as vscode from 'vscode';
import type { GitAutoFetchConfig, GitAutoFetchStatus } from '@lattice/protocol';
import type { GitService } from './gitService';

export interface AutoFetcherDeps {
  service: () => GitService | null;
  config: () => GitAutoFetchConfig;
  /** False while a user request is in flight, so background fetch stays out of the way. */
  isIdle: () => boolean;
  onFinished: (result: { ok: boolean; error: string | null }) => void;
  onStatus: (status: GitAutoFetchStatus) => void;
}

/** First fetch runs shortly after startup or after enabling, not on the full interval. */
const INITIAL_DELAY_MS = 3_000;
/** Busy periods retry soon without counting as a failed attempt. */
const BUSY_RETRY_MS = 2_000;
/** Failed attempts back off up to this ceiling (or the configured interval if longer). */
const FAILURE_BACKOFF_CAP_MS = 15 * 60_000;
/** Failures stop growing after this, so the backoff reaches its cap. */
const MAX_BACKOFF_FAILURES = 8;

type WindowStateEvents = {
  state?: { focused?: boolean };
  onDidChangeWindowState?: (listener: (state: { focused: boolean }) => void) => vscode.Disposable;
};

/**
 * Background `git fetch` that follows the user's auto fetch settings: runs only
 * while the window is focused and idle, waits the configured interval between
 * attempts, backs off on failures and never shows error dialogs or toasts.
 */
export class AutoFetcher {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private windowListener: vscode.Disposable | undefined;
  private started = false;
  private running = false;
  /** Bumped when the repository, settings or a manual fetch supersede an in-flight attempt. */
  private generation = 0;
  private failures = 0;
  private lastAttemptAt: number | null = null;
  private lastSuccessAt: number | null = null;
  private lastError: string | null = null;
  private nextRunAt: number | null = null;

  constructor(private readonly deps: AutoFetcherDeps) {}

  status(): GitAutoFetchStatus {
    return {
      running: this.running,
      lastAttemptAt: this.lastAttemptAt,
      lastSuccessAt: this.lastSuccessAt,
      lastError: this.lastError,
      nextRunAt: this.nextRunAt,
    };
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    const events = vscode.window as unknown as WindowStateEvents;
    if (typeof events.onDidChangeWindowState === 'function') {
      // Focus loss pauses the timer; focus gain resumes it and catches up when due.
      this.windowListener = events.onDidChangeWindowState(() => this.schedule());
    }
  }

  /** A different repository is now open: forget the previous one's history. */
  repositoryChanged(): void {
    this.generation += 1;
    this.failures = 0;
    this.lastAttemptAt = null;
    this.lastSuccessAt = null;
    this.lastError = null;
    this.nextRunAt = null;
    this.schedule();
  }

  /** The auto fetch settings changed; recompute the wait from the last attempt. */
  refresh(): void {
    if (this.running) return;
    this.schedule();
  }

  /** A manual fetch or pull just succeeded, so reset backoff and the interval. */
  noteFetch(): void {
    const now = Date.now();
    // An older background attempt must not overwrite what the manual fetch just reported.
    this.generation += 1;
    this.failures = 0;
    this.lastError = null;
    this.lastSuccessAt = now;
    this.lastAttemptAt = now;
    this.refresh();
  }

  dispose(): void {
    this.started = false;
    this.generation += 1;
    this.clearTimer();
    this.windowListener?.dispose();
    this.windowListener = undefined;
  }

  private isFocused(): boolean {
    const state = (vscode.window as unknown as WindowStateEvents).state;
    return state?.focused !== false;
  }

  private clearTimer(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private arm(delay: number): void {
    this.nextRunAt = Date.now() + delay;
    this.timer = setTimeout(() => void this.tick(), delay);
    this.emitStatus();
  }

  private schedule(): void {
    this.clearTimer();
    if (!this.started || this.running) return;
    const config = this.deps.config();
    if (config.mode === 'off' || !this.isFocused()) {
      this.nextRunAt = null;
      this.emitStatus();
      return;
    }
    this.arm(this.nextDelayMs(config));
  }

  private nextDelayMs(config: GitAutoFetchConfig): number {
    const base = config.interval * 1000;
    const cap = Math.max(base, FAILURE_BACKOFF_CAP_MS);
    const delay = Math.min(base * 2 ** this.failures, cap);
    if (this.lastAttemptAt === null) return Math.min(INITIAL_DELAY_MS, base);
    return Math.max(0, this.lastAttemptAt + delay - Date.now());
  }

  private retrySoon(): void {
    this.clearTimer();
    if (!this.started) return;
    this.arm(BUSY_RETRY_MS);
  }

  private async tick(): Promise<void> {
    this.timer = undefined;
    if (this.running || !this.started) return;
    const config = this.deps.config();
    if (config.mode === 'off' || !this.isFocused()) {
      this.schedule();
      return;
    }
    if (!this.deps.isIdle()) {
      this.retrySoon();
      return;
    }
    await this.runFetch(config);
  }

  private async runFetch(config: GitAutoFetchConfig): Promise<void> {
    this.running = true;
    this.nextRunAt = null;
    this.emitStatus();
    const generation = this.generation;
    let busyRetry = false;
    try {
      const service = this.deps.service();
      if (!service) {
        // No repository yet: check again after a full interval.
        this.lastAttemptAt = Date.now();
        return;
      }

      let remote: string | undefined;
      let skip = false;
      try {
        if (config.mode === 'default') {
          remote = (await service.defaultRemote()) ?? undefined;
          skip = !remote;
        } else if (config.mode === 'all') {
          skip = (await service.remoteNames()).length === 0;
        }
      } catch {
        skip = true;
      }
      if (generation !== this.generation) return;
      if (skip) {
        // Nothing to fetch from: clear the previous failure and wait a full interval.
        this.failures = 0;
        this.lastError = null;
        this.lastAttemptAt = Date.now();
        return;
      }

      // State can change during the remote lookup: re-check before running git.
      const live = this.deps.config();
      if (!this.started || live.mode === 'off' || !this.isFocused()) return;
      if (!this.deps.isIdle()) {
        busyRetry = true;
        return;
      }

      let ok = false;
      let error: string | null = null;
      try {
        const result = await service.fetch({
          background: true,
          ...(remote ? { remote } : {}),
          all: config.mode === 'all',
          prune: config.prune,
          tags: config.tags,
          timeoutMs: 180_000,
        });
        if (result.ok) ok = true;
        else error = summarizeError(result.message || result.stderr || 'Fetch failed.');
      } catch (err) {
        error = summarizeError(err instanceof Error ? err.message : String(err));
      }
      if (generation !== this.generation) return;

      this.lastAttemptAt = Date.now();
      if (ok) {
        this.failures = 0;
        this.lastSuccessAt = this.lastAttemptAt;
        this.lastError = null;
      } else {
        this.failures = Math.min(this.failures + 1, MAX_BACKOFF_FAILURES);
        this.lastError = error ?? 'Fetch failed.';
      }
      try {
        this.deps.onFinished({ ok, error: this.lastError });
      } catch {
        // A failing listener must never stop the next scheduled fetch.
      }
    } finally {
      this.running = false;
      if (busyRetry) this.retrySoon();
      else this.schedule();
    }
  }

  private emitStatus(): void {
    try {
      this.deps.onStatus(this.status());
    } catch {
      // Status delivery is best-effort.
    }
  }
}

function summarizeError(message: string): string {
  const line = message
    .split('\n')
    .map((part) => part.trim())
    .find(Boolean);
  const text = line ?? 'Fetch failed.';
  return text.length > 300 ? `${text.slice(0, 297)}…` : text;
}
