import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import * as vscode from 'vscode';
import type {
  ConnectParams,
  ConnectionProfile,
  DbConfig,
  DbActivityParams,
  DbInitPayload,
  DbSearchParams,
  SaveGroupParams,
  SaveQueryParams,
  EditRequest,
  ExportParams,
  QueryColumn,
  RedisCommandParams,
  RedisEditParams,
  RedisKeyParams,
  RedisRenameParams,
  RedisSaveParams,
  RedisTtlParams,
  ConnectResult,
  DbSession,
  SaveConnectionParams,
  TableDataParams,
  ToHost,
  ToWebview,
  UiConfig,
} from '@lattice/protocol';
import {
  connectionTarget,
  DB_KINDS,
  DB_METHODS,
  insertStatements,
  normalizeUiConfig,
  PANEL_VISIBLE_EVENT,
  plural,
} from '@lattice/protocol';
import { ConnectionStore } from './connectionStore';
import { DbManager } from './dbManager';
import { Importer } from './importer';
import { messageOf } from './services';
import { getWebviewHtml } from './webviewAssets';

export class DbPanel {
  static readonly viewType = 'lattice.db';
  static current: DbPanel | undefined;

  private disposed = false;
  private readonly importer: Importer;

  static show(context: vscode.ExtensionContext, store: ConnectionStore, manager: DbManager): DbPanel {
    if (DbPanel.current) {
      DbPanel.current.reveal();
      return DbPanel.current;
    }
    const panel = vscode.window.createWebviewPanel(
      DbPanel.viewType,
      'Lattice Database',
      vscode.ViewColumn.Active,
      { retainContextWhenHidden: true, enableFindWidget: false },
    );
    return DbPanel.attach(panel, context, store, manager);
  }

  /** Takes over a panel, either a new one or one the editor brought back after a restart. */
  static attach(
    panel: vscode.WebviewPanel,
    context: vscode.ExtensionContext,
    store: ConnectionStore,
    manager: DbManager,
  ): DbPanel {
    DbPanel.current = new DbPanel(panel, context, store, manager);
    return DbPanel.current;
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly context: vscode.ExtensionContext,
    private readonly store: ConnectionStore,
    private readonly manager: DbManager,
  ) {
    this.importer = new Importer(store);
    this.panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview')],
    };
    this.panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'icon.png');
    this.panel.webview.html = getWebviewHtml(this.panel.webview, context.extensionUri, 'Lattice Database');
    this.panel.onDidDispose(() => {
      this.disposed = true;
      if (DbPanel.current === this) DbPanel.current = undefined;
      void this.manager.closeSessions();
    });
    this.panel.onDidChangeViewState(({ webviewPanel }) =>
      this.postEvent(PANEL_VISIBLE_EVENT, webviewPanel.visible),
    );
    this.panel.webview.onDidReceiveMessage((message: ToHost) => void this.onMessage(message));
  }

  reveal(): void {
    this.panel.reveal(vscode.ViewColumn.Active);
  }

  private ready = false;
  private pending: Array<{ event: string; payload?: unknown }> = [];

  postEvent(event: string, payload?: unknown): void {
    if (this.disposed) return;
    if (!this.ready) {
      this.pending.push({ event, payload });
      return;
    }
    void this.panel.webview.postMessage({ kind: 'event', event, payload } satisfies ToWebview);
  }

  private async onMessage(message: ToHost): Promise<void> {
    if (message.kind === 'ready') {
      // A window that loads again has lost its consoles, so nobody could end their transactions.
      const rolledBack = this.ready ? await this.manager.closeSessions() : 0;
      this.ready = true;
      this.postEvent('db/init', { ...(await this.initPayload()), rolledBack } satisfies DbInitPayload);
      for (const item of this.pending.splice(0)) this.postEvent(item.event, item.payload);
      return;
    }
    if (message.kind !== 'request') return;
    try {
      const result = await this.dispatch(message.method, message.params);
      this.post({ kind: 'response', id: message.id, result });
    } catch (error) {
      this.post({
        kind: 'response',
        id: message.id,
        error: {
          message: messageOf(error),
          detail: (error as { detail?: string }).detail,
        },
      });
    }
  }

  private post(message: ToWebview): void {
    if (!this.disposed) void this.panel.webview.postMessage(message);
  }

  private async initPayload(): Promise<DbInitPayload> {
    return {
      connections: await this.store.summaries(),
      groups: this.store.listGroups(),
      lastConnectionId: this.store.lastConnectionId,
      version: this.context.extension.packageJSON.version,
      saved: this.store.savedQueries(),
      session: this.store.session(),
      workspace: vscode.workspace.workspaceFolders?.[0]?.name,
      config: readConfig(),
    };
  }

  postConfig(): void {
    this.postEvent('db/config', readConfig());
  }

  /** Groups changed outside the dialog (an import creates them on first read). */
  postGroups(): void {
    this.postEvent('db/groups', this.store.listGroups());
  }

  private async dispatch(method: string, params: unknown): Promise<unknown> {
    const p = (params ?? {}) as Record<string, unknown>;
    switch (method) {
      case DB_METHODS.init:
        return this.initPayload();
      case DB_METHODS.listConnections:
        return this.store.summaries();
      case DB_METHODS.saveConnection: {
        const input = p as unknown as SaveConnectionParams;
        const before = this.store.get(input.profile.id);
        const profile = await this.store.save(input);
        // A rename or a scope move leaves the live pool valid; only a changed
        // target or a new password needs a fresh connection.
        if (!before || input.password !== undefined || needsConnection(before, profile)) {
          await this.manager.disconnect(profile.id);
        }
        return {
          connections: await this.store.summaries(),
          connected: this.manager.connectionState(profile.id).connected,
        };
      }
      case DB_METHODS.deleteConnection: {
        const id = String(p.id);
        await this.manager.disconnect(id);
        await this.store.delete(id);
        return this.store.summaries();
      }
      case DB_METHODS.forgetPassword:
        await this.store.forgetPassword(String(p.id));
        return this.store.summaries();
      case DB_METHODS.testConnection: {
        const input = p as unknown as { profile: ConnectionProfile; password?: string | null };
        return this.manager.testConnection(input.profile, input.password ?? undefined);
      }
      case DB_METHODS.cancelTest:
        this.manager.cancelTest(String(p.id));
        return null;
      case DB_METHODS.connect: {
        const { id, reconnect } = p as unknown as ConnectParams;
        const state = await this.manager.connect(id, reconnect);
        const profile = this.store.get(state.id);
        const family = profile && DB_KINDS[profile.kind].family;
        return {
          state,
          catalog: family === 'sql' ? await this.manager.catalog(id) : undefined,
          redisDatabases: family === 'keys' ? await this.manager.redisDatabases(id) : undefined,
          target: this.manager.target(id),
        } satisfies ConnectResult;
      }
      case DB_METHODS.disconnect:
        await this.manager.disconnect(String(p.id));
        return { connected: false };
      case DB_METHODS.catalog:
        return this.manager.catalog(String(p.connectionId));
      case DB_METHODS.execute:
        return this.manager.execute({
          connectionId: String(p.connectionId),
          sessionId: String(p.sessionId),
          sql: String(p.sql),
          maxRows: Number(p.maxRows ?? readConfig().maxRows),
          mode: p.mode === 'manual' ? 'manual' : 'auto',
        });
      case DB_METHODS.cancel:
        return this.manager.cancel({
          connectionId: String(p.connectionId),
          sessionId: String(p.sessionId),
        });
      case DB_METHODS.commit:
      case DB_METHODS.rollback:
        return this.manager.endTransaction(
          { connectionId: String(p.connectionId), sessionId: String(p.sessionId) },
          method === DB_METHODS.commit ? 'commit' : 'rollback',
        );
      case DB_METHODS.fetchMore:
        return this.manager.fetchMore({
          connectionId: String(p.connectionId),
          resultId: String(p.resultId),
          rows: Number(p.rows ?? readConfig().maxRows),
        });
      case DB_METHODS.closeResult:
        await this.manager.closeResult({
          connectionId: String(p.connectionId),
          resultId: String(p.resultId),
        });
        return { ok: true };
      case DB_METHODS.closeSession:
        await this.manager.closeSession({
          connectionId: String(p.connectionId),
          sessionId: String(p.sessionId),
        });
        return { ok: true };
      case DB_METHODS.saveSession:
        await this.store.setSession(p as unknown as DbSession);
        return { ok: true };
      case DB_METHODS.tableData:
        return this.manager.tableData(p as unknown as TableDataParams);
      case DB_METHODS.search:
        return this.manager.search(String(p.connectionId), p as unknown as DbSearchParams);
      case DB_METHODS.activity:
        return this.manager.activity(String(p.connectionId), p as unknown as DbActivityParams);
      case DB_METHODS.cancelSession: {
        const pid = Number(p.pid);
        const terminate = p.terminate === true;
        if (terminate) {
          const confirmed = await this.confirm(
            `Terminate backend ${pid}?`,
            'The session is killed immediately and its client sees a connection error.',
            'Terminate',
          );
          if (!confirmed) return { ok: false, message: '' };
        }
        return this.manager.cancelSession(String(p.connectionId), pid, terminate);
      }
      case DB_METHODS.previewEdits:
        return this.manager.previewEdits(p as unknown as EditRequest);
      case DB_METHODS.submitEdits:
        return this.manager.submitEdits(p as unknown as EditRequest);
      case DB_METHODS.ddl:
        return this.manager.ddl({
          connectionId: String(p.connectionId),
          schema: String(p.schema),
          table: String(p.table),
        });
      case DB_METHODS.lookupValues:
        return this.manager.lookupValues({
          connectionId: String(p.connectionId),
          schema: String(p.schema),
          table: String(p.table),
          column: String(p.column),
          limit: Number(p.limit ?? 200),
        });
      case DB_METHODS.exportData:
        return this.exportData(p as unknown as ExportParams);
      case DB_METHODS.saveGroup:
        return {
          groups: await this.store.saveGroup(p as unknown as SaveGroupParams),
          connections: await this.store.summaries(),
        };
      case DB_METHODS.deleteGroup:
        return {
          groups: await this.store.deleteGroup(String(p.id)),
          connections: await this.store.summaries(),
        };
      case DB_METHODS.reorderGroups:
        return { groups: await this.store.reorderGroups((p.ids ?? []) as string[]) };
      case DB_METHODS.moveGroup:
        return {
          groups: await this.store.moveGroup(String(p.id), (p.parentId as string | null) ?? null),
        };
      case DB_METHODS.moveConnection:
        return {
          groups: await this.store.moveConnection(String(p.id), (p.groupId as string | null) ?? null),
          connections: await this.store.summaries(),
        };
      case DB_METHODS.savedQueries:
        return this.store.savedQueries();
      case DB_METHODS.saveQuery:
        return this.store.saveQuery(p as unknown as SaveQueryParams);
      case DB_METHODS.deleteSavedQuery:
        return this.store.deleteQuery(String(p.id));
      case DB_METHODS.history:
        return this.manager.history(p.connectionId ? String(p.connectionId) : undefined);
      case DB_METHODS.clearHistory:
        await this.manager.clearHistory();
        return { ok: true };
      case DB_METHODS.redisScan:
        return this.manager.redisScan({
          connectionId: String(p.connectionId),
          cursor: p.cursor === undefined ? undefined : String(p.cursor),
          match: p.match === undefined ? undefined : String(p.match),
          type: p.type === undefined ? undefined : String(p.type),
          count: Number(p.count ?? 500),
          db: Number(p.db ?? 0),
        });
      case DB_METHODS.redisSearchAll:
        return this.manager.redisSearchAll({
          connectionId: String(p.connectionId),
          match: String(p.match ?? '*'),
          limit: Number(p.limit ?? 200),
        });
      case DB_METHODS.redisDatabases:
        return this.manager.redisDatabases(String(p.connectionId));
      case DB_METHODS.redisValue:
        return this.manager.redisValue(p as unknown as RedisKeyParams);
      case DB_METHODS.redisCommand:
        return this.manager.redisCommand(p as unknown as RedisCommandParams);
      case DB_METHODS.redisSetTtl:
        await this.manager.redisSetTtl(p as unknown as RedisTtlParams);
        return { ok: true };
      case DB_METHODS.redisDelete: {
        const key = p as unknown as RedisKeyParams;
        const confirmed = await this.confirm(
          `Delete key “${key.key}”?`,
          `It is removed from db${key.db} at once and cannot be restored.`,
          'Delete',
        );
        if (!confirmed) return { ok: false };
        await this.manager.redisDelete(key);
        return { ok: true };
      }
      case DB_METHODS.redisRename:
        await this.manager.redisRename(p as unknown as RedisRenameParams);
        return { ok: true };
      case DB_METHODS.redisDuplicate:
        return this.manager.redisDuplicate(p as unknown as RedisKeyParams);
      case DB_METHODS.redisEdit:
        await this.manager.redisEdit(p as unknown as RedisEditParams);
        return { ok: true };
      case DB_METHODS.redisSaveValue: {
        const params = p as unknown as RedisSaveParams;
        const confirmed = await this.confirm(
          `Save “${params.key}”?`,
          `The current value in db${params.db} is replaced.`,
          'Save',
        );
        if (!confirmed) return { ok: false };
        await this.manager.redisSave(params);
        return { ok: true };
      }
      case DB_METHODS.importScan:
        return this.importer.scan();
      case DB_METHODS.importFiles:
        return this.importer.files();
      case DB_METHODS.importText:
        return this.importer.text(String(p.text ?? ''));
      case DB_METHODS.importApply:
        return this.importer.apply(
          (p.keys ?? []) as string[],
          p.scope === 'workspace' ? 'workspace' : 'global',
        );
      case DB_METHODS.pickFile: {
        const [file] =
          (await vscode.window.showOpenDialog({
            title: String(p.title ?? 'Choose a file'),
            canSelectMany: false,
            filters: p.filters as Record<string, string[]> | undefined,
          })) ?? [];
        return file?.fsPath ?? null;
      }
      case DB_METHODS.copy:
        await vscode.env.clipboard.writeText(String(p.text ?? ''));
        return { ok: true };
      case DB_METHODS.input:
        return (
          (await vscode.window.showInputBox({
            prompt: String(p.prompt ?? ''),
            value: p.value === undefined ? undefined : String(p.value),
            ignoreFocusOut: true,
          })) ?? null
        );
      case DB_METHODS.confirm:
        return this.confirm(
          String(p.title ?? 'Confirm'),
          String(p.detail ?? ''),
          String(p.confirmLabel ?? 'Confirm'),
        );
      default:
        throw new Error(`Unknown method: ${method}`);
    }
  }

  private async confirm(title: string, detail: string, confirmLabel: string): Promise<boolean> {
    const choice = await vscode.window.showWarningMessage(
      title,
      { modal: true, detail: detail.length > 4000 ? `${detail.slice(0, 4000)}\n…` : detail },
      confirmLabel,
    );
    return choice === confirmLabel;
  }

  private async exportData(params: ExportParams): Promise<{ ok: boolean; path?: string }> {
    const filters: Record<ExportParams['format'], Record<string, string[]>> = {
      csv: { 'CSV files': ['csv'], 'All files': ['*'] },
      json: { 'JSON files': ['json'], 'All files': ['*'] },
      sql: { 'SQL files': ['sql'], 'All files': ['*'] },
    };
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(
        isAbsolute(params.filename) ? params.filename : join(homedir(), params.filename),
      ),
      filters: filters[params.format],
      saveLabel: 'Export',
    });
    if (!target) return { ok: false };
    let content: string;
    switch (params.format) {
      case 'csv':
        content = toCsv(params.columns, params.rows);
        break;
      case 'sql':
        content = insertStatements(params.columns, params.rows, params.table);
        break;
      default:
        content = toJson(params.columns, params.rows);
    }
    await fs.writeFile(target.fsPath, content, 'utf8');
    void vscode.window.showInformationMessage(
      `Exported ${plural(params.rows.length, 'row')} to ${target.fsPath}.`,
    );
    return { ok: true, path: target.fsPath };
  }
}

export function readConfig(): DbConfig {
  const config = vscode.workspace.getConfiguration('lattice.db');
  return {
    maxRows: config.get<number>('maxRows', 500),
    confirmWrites: config.get<boolean>('confirmWrites', true),
    historyLimit: config.get<number>('historyLimit', 200),
    connectTimeoutMs: config.get<number>('connectTimeoutMs', 10_000),
    ui: normalizeUiConfig({
      density: config.get<UiConfig['density']>('ui.density', 'comfortable'),
      typeScale: config.get<number>('ui.typeScale', 1),
      radius: config.get<number>('ui.radius', 6),
      motion: config.get<boolean>('ui.motion', true),
      zebra: config.get<boolean>('ui.zebra', false),
      monoValues: config.get<boolean>('ui.monoValues', true),
      fontFamily: config.get<string>('ui.fontFamily', ''),
      accent: config.get<string>('ui.accent', ''),
    }),
  };
}

/** Whether a change needs a new connection. */
function needsConnection(before: ConnectionProfile, after: ConnectionProfile): boolean {
  const access = ({ user, ssl, sslCaPath, readOnly }: ConnectionProfile) =>
    JSON.stringify([user, ssl, sslCaPath, readOnly]);
  return connectionTarget(before) !== connectionTarget(after) || access(before) !== access(after);
}

function toCsv(columns: QueryColumn[], rows: (string | null)[][]): string {
  const escape = (value: string | null): string => {
    if (value === null) return '';
    // As in COPY, quotes tell an empty string from NULL.
    if (value === '') return '""';
    // Neutralise spreadsheet formulas while keeping the value readable.
    const formula = /^[=+@\t\r]/.test(value) || (value.startsWith('-') && !/^-?\d+(\.\d+)?$/.test(value));
    const safe = formula ? `'${value}` : value;
    if (/[",\n\r]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
    return safe;
  };
  const head = columns.map((column) => escape(column.name)).join(',');
  const body = rows.map((row) => columns.map((_, index) => escape(row[index] ?? null)).join(',')).join('\n');
  return `${head}\n${body}${body ? '\n' : ''}`;
}

function toJson(columns: QueryColumn[], rows: (string | null)[][]): string {
  return `${JSON.stringify(
    rows.map((row) => {
      const object: Record<string, string | null> = {};
      columns.forEach((column, index) => {
        object[column.name] = row[index] ?? null;
      });
      return object;
    }),
    null,
    2,
  )}\n`;
}
