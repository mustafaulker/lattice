import { PANEL_VISIBLE_EVENT, type RpcEvent, type RpcResponse, type ToHost } from '@lattice/protocol';

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare global {
  interface Window {
    acquireVsCodeApi?: () => VsCodeApi;
  }
}

let api: VsCodeApi | null | undefined;

function getApi(): VsCodeApi | null {
  if (api !== undefined) return api;
  api = typeof window.acquireVsCodeApi === 'function' ? window.acquireVsCodeApi() : null;
  return api;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export class Bridge {
  // Answers meant for this window before it was loaded again must not match a new request.
  private nextId = Math.floor(Math.random() * 2 ** 40);
  private pending = new Map<number, Pending>();
  private listeners = new Set<(event: RpcEvent) => void>();
  private readySent = false;
  private shown = true;

  constructor() {
    window.addEventListener('message', (event: MessageEvent<unknown>) => {
      const message = event.data as { kind?: string } | null;
      if (!message || typeof message !== 'object') return;
      if (message.kind === 'response') this.handleResponse(message as RpcResponse);
      else if (message.kind === 'event') this.emit(message as RpcEvent);
    });
  }

  /** Whether the editor shows the panel; polling skips its turn while it does not. */
  get visible(): boolean {
    return this.shown;
  }

  private handleResponse(message: RpcResponse): void {
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    if ('error' in message) {
      const error = new Error(message.error.message) as Error & { detail?: string; code?: string };
      error.detail = message.error.detail;
      error.code = message.error.code;
      pending.reject(error);
    } else {
      pending.resolve(message.result);
    }
  }

  private emit(event: RpcEvent): void {
    if (event.event === PANEL_VISIBLE_EVENT) this.shown = event.payload !== false;
    for (const listener of this.listeners) listener(event);
  }

  onEvent(listener: (event: RpcEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Waits as long as the host needs. A query, a push or an open question can take minutes, and
   * giving up here would report a failure while the work still goes on.
   */
  request<T>(method: string, params?: unknown): Promise<T> {
    const vscode = getApi();
    if (!vscode) {
      return Promise.reject(
        new Error('Lattice is not running inside a VS Code-compatible editor (no webview host detected).'),
      );
    }
    const id = this.nextId++;
    const message: ToHost = { kind: 'request', id, method, params };
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject });
      vscode.postMessage(message);
    });
  }

  ready(): void {
    if (this.readySent) return;
    this.readySent = true;
    getApi()?.postMessage({ kind: 'ready' } satisfies ToHost);
  }

  getState<T>(): T | undefined {
    return getApi()?.getState() as T | undefined;
  }

  setState(state: unknown): void {
    getApi()?.setState(state);
  }
}

export const bridge = new Bridge();

/**
 * Message for a rejected request, preferring the `detail` the host attached so
 * a toast shows the database or Git error rather than "Request failed".
 */
export function errorDetail(error: unknown): string | undefined {
  if (error instanceof Error) return (error as Error & { detail?: string }).detail ?? error.message;
  return String(error);
}
