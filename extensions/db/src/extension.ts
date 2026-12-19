import * as vscode from 'vscode';
import { ConnectionStore } from './connectionStore';
import { DbManager } from './dbManager';
import { DbPanel, readConfig } from './dbPanel';
import { importConnections } from './importer';

let manager: DbManager | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const store = new ConnectionStore(context);
  const initial = readConfig();
  manager = new DbManager(store, initial.historyLimit);
  manager.setConnectTimeout(initial.connectTimeoutMs);

  const open = (): DbPanel => DbPanel.show(context, store, manager!);

  // A project profile needs a folder to live in; tell the window when the
  // answer changes so the connection dialog can offer the scope.
  const syncWorkspace = (): void => {
    const name = vscode.workspace.workspaceFolders?.[0]?.name;
    store.setWorkspaceAvailable(!!name);
    DbPanel.current?.postEvent('db/workspace', name ?? null);
  };
  syncWorkspace();

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 88);
  statusBar.command = 'lattice.db.open';
  statusBar.text = '$(database) Lattice DB';
  statusBar.tooltip = 'Open the Lattice Database tool window';
  statusBar.show();

  context.subscriptions.push(
    statusBar,
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('lattice.db')) return;
      const config = readConfig();
      manager?.setHistoryLimit(config.historyLimit);
      manager?.setConnectTimeout(config.connectTimeoutMs);
      DbPanel.current?.postConfig();
    }),
    vscode.window.registerWebviewPanelSerializer(DbPanel.viewType, {
      deserializeWebviewPanel: async (panel) => {
        if (DbPanel.current) panel.dispose();
        else DbPanel.attach(panel, context, store, manager!);
      },
    }),
    vscode.commands.registerCommand('lattice.db.open', () => open()),
    vscode.commands.registerCommand('lattice.db.newConnection', () => {
      open().postEvent('db/newConnection');
    }),
    vscode.commands.registerCommand('lattice.db.refresh', () => {
      DbPanel.current?.postEvent('db/refresh');
    }),
    vscode.commands.registerCommand('lattice.db.clearConnections', async () => {
      const profiles = store.list();
      if (profiles.length === 0) {
        void vscode.window.showInformationMessage('Lattice Database: there are no saved connections.');
        return;
      }
      const confirmed = await vscode.window.showWarningMessage(
        `Remove all ${profiles.length} saved connection${profiles.length === 1 ? '' : 's'}?`,
        {
          modal: true,
          detail:
            'Every profile in every window is deleted, together with its password. The databases themselves are not touched.',
        },
        'Remove all',
      );
      if (confirmed !== 'Remove all') return;
      for (const profile of profiles) {
        // Same order as deleting one from the panel: drop the pool, then the profile.
        await manager?.disconnect(profile.id);
        await store.delete(profile.id);
      }
      DbPanel.current?.postEvent('db/refresh');
      DbPanel.current?.postGroups();
      void vscode.window.showInformationMessage(
        `Lattice Database: removed ${profiles.length} connection${profiles.length === 1 ? '' : 's'}.`,
      );
    }),
    vscode.commands.registerCommand('lattice.db.importConnections', () =>
      importConnections(store, () => {
        const panel = DbPanel.current;
        if (!panel) return;
        // The import created the groups the profiles name, so the window can
        // take both lists in one go.
        panel.postEvent('db/refresh');
        panel.postGroups();
      }),
    ),
    vscode.workspace.onDidChangeWorkspaceFolders(syncWorkspace),
    {
      dispose: () => {
        void manager?.disposeAll();
        manager = undefined;
      },
    },
  );
}

export function deactivate(): void {
  void manager?.disposeAll();
  manager = undefined;
}
