/* Host-side smoke test: loads the bundled extensions with a minimal vscode API. */
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'lattice-host-smoke-'));
const repoRoot = fs.realpathSync.native(repo);
execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
execFileSync('git', ['config', 'user.email', 'smoke@example.com'], { cwd: repo });
execFileSync('git', ['config', 'user.name', 'Smoke'], { cwd: repo });
fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\n');
execFileSync('git', ['add', '-A'], { cwd: repo });
execFileSync('git', ['commit', '-qm', 'initial'], { cwd: repo });

const commands = new Map();
const messagesByPanel = new Map();
const statusItems = [];
const disposables = [];
const openedFiles = [];
const openedDocuments = [];
const openedSettings = [];
const globalConfig = new Map();
const workspaceConfig = new Map();
const folderConfigs = new Map();
const configListeners = [];

function folderConfig(scopePath) {
  let map = folderConfigs.get(scopePath);
  if (!map) {
    map = new Map();
    folderConfigs.set(scopePath, map);
  }
  return map;
}

function fakeConfiguration(section, scope) {
  const full = (key) => `${section}.${key}`;
  const folder = scope?.fsPath ? folderConfigs.get(scope.fsPath) : undefined;
  const get = (key, fallback) => {
    const fullKey = full(key);
    if (folder?.has(fullKey)) return folder.get(fullKey);
    if (workspaceConfig.has(fullKey)) return workspaceConfig.get(fullKey);
    if (globalConfig.has(fullKey)) return globalConfig.get(fullKey);
    return fallback;
  };
  const inspect = (key) => {
    const fullKey = full(key);
    const info = {};
    if (globalConfig.has(fullKey)) info.globalValue = globalConfig.get(fullKey);
    if (workspaceConfig.has(fullKey)) info.workspaceValue = workspaceConfig.get(fullKey);
    if (folder?.has(fullKey)) info.workspaceFolderValue = folder.get(fullKey);
    return info;
  };
  const update = async (key, value, target = vscode.ConfigurationTarget.Global) => {
    const fullKey = full(key);
    let map;
    if (target === vscode.ConfigurationTarget.WorkspaceFolder) {
      if (!scope?.fsPath) throw new Error(`WorkspaceFolder update for ${fullKey} needs a scope.`);
      map = folderConfig(scope.fsPath);
    } else if (target === vscode.ConfigurationTarget.Workspace) {
      map = workspaceConfig;
    } else {
      map = globalConfig;
    }
    if (value === undefined) map.delete(fullKey);
    else map.set(fullKey, value);
    for (const listener of [...configListeners]) {
      listener({
        affectsConfiguration: (prefix) => fullKey === prefix || fullKey.startsWith(`${prefix}.`),
      });
    }
  };
  return {
    get,
    has: (key) => get(key, undefined) !== undefined,
    inspect,
    update,
    affectsConfiguration: () => false,
  };
}

class FakeUri {
  constructor(fsPath) {
    this.fsPath = fsPath;
    this.scheme = 'file';
    this.path = fsPath;
  }
  static file(fsPath) {
    return new FakeUri(path.normalize(fsPath));
  }
  static parse(value) {
    return new FakeUri(value);
  }
  static joinPath(uri, ...parts) {
    return new FakeUri(path.join(uri.fsPath, ...parts));
  }
  static from({ scheme = 'file', path: fsPath, query = '' } = {}) {
    const uri = new FakeUri(fsPath);
    uri.scheme = scheme;
    uri.query = query;
    return uri;
  }
  toString() {
    return `file://${this.fsPath}`.replaceAll('\\', '/');
  }
}

class FakeMarkdownString {
  constructor() {
    this.value = '';
  }
  appendMarkdown(value) {
    this.value += value;
    return this;
  }
  appendText(value) {
    this.value += value;
    return this;
  }
}

class FakeThemeColor {
  constructor(id) {
    this.id = id;
  }
}

function fakeWebviewPanel(id, title, column, options) {
  let receive;
  let disposeHandler;
  const messages = [];
  const panel = {
    id,
    title,
    options,
    disposed: false,
    webview: {
      html: '',
      cspSource: 'vscode-webview://smoke',
      options,
      asWebviewUri: (uri) => uri,
      onDidReceiveMessage(callback) {
        receive = callback;
        return { dispose() {} };
      },
      postMessage(message) {
        messages.push(message);
        return Promise.resolve(true);
      },
    },
    reveal() {},
    visible: true,
    onDidChangeViewState() {
      return { dispose() {} };
    },
    onDidDispose(callback) {
      disposeHandler = callback;
      return { dispose() {} };
    },
    dispose() {
      this.disposed = true;
      disposeHandler?.();
    },
  };
  messagesByPanel.set(panel, { messages, receive: (message) => receive?.(message) });
  return panel;
}

const vscode = {
  ViewColumn: { Active: 1, One: 1 },
  StatusBarAlignment: { Left: 1, Right: 2 },
  ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
  ThemeColor: FakeThemeColor,
  MarkdownString: FakeMarkdownString,
  RelativePattern: class {
    constructor(base, pattern) {
      this.base = base;
      this.pattern = pattern;
    }
  },
  Uri: FakeUri,
  EventEmitter: class {
    constructor() {
      this.listeners = [];
    }
    get event() {
      return (listener) => {
        this.listeners.push(listener);
        return { dispose: () => undefined };
      };
    }
    fire(value) {
      for (const listener of this.listeners) listener(value);
    }
    dispose() {}
  },
  Disposable: class {
    constructor(fn) {
      this.fn = fn;
    }
    dispose() {
      this.fn?.();
    }
  },
  workspace: {
    workspaceFolders: [{ uri: FakeUri.file(repoRoot), name: path.basename(repoRoot), index: 0 }],
    getConfiguration: (section, scope) => fakeConfiguration(section, scope),
    onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
    onDidChangeConfiguration: (listener) => {
      configListeners.push(listener);
      return {
        dispose() {
          const index = configListeners.indexOf(listener);
          if (index >= 0) configListeners.splice(index, 1);
        },
      };
    },
    createFileSystemWatcher: () => ({
      onDidChange: () => ({ dispose() {} }),
      onDidCreate: () => ({ dispose() {} }),
      onDidDelete: () => ({ dispose() {} }),
      dispose() {},
    }),
    openTextDocument: async (uri) => {
      openedDocuments.push(uri);
      return {};
    },
    registerTextDocumentContentProvider: () => ({ dispose() {} }),
  },
  window: {
    activeTextEditor: undefined,
    state: { focused: true },
    onDidChangeWindowState: () => ({ dispose() {} }),
    createStatusBarItem: () => {
      const item = {
        text: '',
        tooltip: '',
        command: '',
        backgroundColor: undefined,
        show() {
          this.visible = true;
        },
        hide() {
          this.visible = false;
        },
        dispose() {},
      };
      statusItems.push(item);
      return item;
    },
    createOutputChannel: () => ({ appendLine() {}, dispose() {} }),
    registerWebviewPanelSerializer: () => ({ dispose() {} }),
    createWebviewPanel: fakeWebviewPanel,
    onDidChangeActiveColorTheme: () => ({ dispose() {} }),
    activeColorTheme: { kind: 2 },
    showTextDocument: async () => ({}),
    showErrorMessage: async (message) => {
      console.log('[showErrorMessage]', message);
      return undefined;
    },
    showWarningMessage: async () => undefined,
    showInformationMessage: async () => undefined,
    showInputBox: async () => undefined,
    showSaveDialog: async () => undefined,
    showOpenDialog: async () => undefined,
    tabGroups: { all: [] },
  },
  commands: {
    registerCommand(name, callback) {
      commands.set(name, callback);
      const disposable = { dispose: () => commands.delete(name) };
      disposables.push(disposable);
      return disposable;
    },
    executeCommand(name, ...args) {
      if (name === 'vscode.open') {
        openedFiles.push(args[0]?.fsPath);
        return Promise.resolve();
      }
      if (name === 'workbench.action.openSettings') {
        openedSettings.push(args[0]);
        return Promise.resolve();
      }
      return commands.get(name)?.(...args);
    },
  },
  env: {
    clipboard: { writeText: async () => undefined },
    openExternal: async () => true,
    appRoot: path.join(__dirname, '..'),
  },
  extensions: { all: [], getExtension: () => undefined },
  ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return vscode;
  return originalLoad.call(this, request, parent, isMain);
};

function makeContext(extensionPath) {
  const globalState = new Map();
  const workspaceState = new Map();
  const secrets = new Map();
  return {
    extensionUri: FakeUri.file(extensionPath),
    extensionPath,
    // The host reads `context.extension.packageJSON.version` for the window label.
    extension: { packageJSON: { version: '0.0.0-smoke' } },
    subscriptions: [],
    globalState: {
      get: (key) => globalState.get(key),
      update: async (key, value) => {
        globalState.set(key, value);
      },
    },
    workspaceState: {
      get: (key) => workspaceState.get(key),
      update: async (key, value) => {
        workspaceState.set(key, value);
      },
    },
    secrets: {
      get: async (key) => secrets.get(key),
      store: async (key, value) => {
        secrets.set(key, value);
      },
      delete: async (key) => {
        secrets.delete(key);
      },
    },
  };
}

async function waitFor(predicate, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error('Timed out waiting for the condition.');
}

function cleanup(extension, context) {
  try {
    extension.deactivate?.();
  } finally {
    for (const item of context.subscriptions) item.dispose?.();
  }
}

async function smokeGit() {
  const gitPath = path.join(__dirname, '..', 'extensions', 'git');
  const extension = require(path.join(gitPath, 'dist', 'extension.js'));
  const context = makeContext(gitPath);
  extension.activate(context);
  try {
    await new Promise((resolve) => setTimeout(resolve, 250));

    await commands.get('lattice.git.open')();
    const panel = [...messagesByPanel.keys()][0];
    if (!panel) throw new Error('Git panel was not created.');
    if (!panel.webview.html.includes('Content-Security-Policy'))
      throw new Error('Git webview HTML has no CSP.');
    if (!panel.webview.html.includes('dist/webview')) throw new Error('Git webview HTML has no script URI.');

    await messagesByPanel.get(panel).receive({ kind: 'ready' });
    const init = await waitFor(() => messagesByPanel.get(panel).messages.find((m) => m.event === 'git/init'));
    if (!init.payload?.state?.isRepo) throw new Error('Git init did not return a repository.');
    if (init.payload.config?.autoFetch?.mode !== 'default' || init.payload.autoFetch?.running !== false) {
      throw new Error('Git init did not include the auto fetch config and status.');
    }
    console.log(
      'Git host smoke: init with',
      init.payload.state.entries.length,
      'changes, branch',
      init.payload.state.branch,
    );

    const requestId = 9001;
    await messagesByPanel
      .get(panel)
      .receive({ kind: 'request', id: requestId, method: 'git/log', params: { limit: 10 } });
    const response = await waitFor(() =>
      messagesByPanel.get(panel).messages.find((m) => m.kind === 'response' && m.id === requestId),
    );
    if (!response.result?.commits?.length) throw new Error('Git log request returned no commits.');
    console.log('Git host smoke: log returned', response.result.commits.length, 'commit(s)');

    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo }).toString().trim();
    const openWorktree = await rpc(panel, 9010, 'git/openFile', { path: 'a.txt', sha: headSha });
    const worktreePath = fs.realpathSync.native(path.join(repo, 'a.txt'));
    const openedWorktree = openedFiles.some((file) => file && fs.realpathSync.native(file) === worktreePath);
    if (!openWorktree?.ok || !openedWorktree) {
      throw new Error('git/openFile did not open the worktree file through vscode.open.');
    }
    const openMissing = await rpc(panel, 9011, 'git/openFile', { path: 'missing.txt', sha: headSha });
    if (!openMissing?.ok || openedDocuments.at(-1)?.scheme !== 'lattice-git') {
      throw new Error('git/openFile did not fall back to the commit revision for a missing file.');
    }
    const openRevision = await rpc(panel, 9012, 'git/openFile', {
      path: 'a.txt',
      sha: headSha,
      revision: true,
    });
    if (!openRevision?.ok || openedDocuments.at(-1)?.scheme !== 'lattice-git') {
      throw new Error('git/openFile revision mode did not open a read-only revision.');
    }
    const consoleLog = await rpc(panel, 9013, 'git/consoleLog');
    if (!Array.isArray(consoleLog)) throw new Error('git/consoleLog did not return an array.');
    const worktrees = await rpc(panel, 9014, 'git/worktreeList');
    if (!Array.isArray(worktrees) || worktrees.length === 0)
      throw new Error('git/worktreeList returned no worktrees.');
    console.log('Git host smoke: openFile (worktree + revision fallback), console and worktree RPCs OK');

    // Pre-existing overrides prove updateSetting writes to the scope that already owns the value.
    workspaceConfig.set('lattice.git.autoFetchInterval', 30);
    folderConfig(repoRoot).set('lattice.git.autoFetchTags', 'auto');
    const updates = [
      ['autoFetch', 'all'],
      ['autoFetchInterval', 60],
      ['autoFetchPrune', false],
      ['autoFetchTags', 'none'],
    ];
    for (const [offset, [key, value]] of updates.entries()) {
      const updated = await rpc(panel, 9015 + offset, 'git/updateConfig', { key, value });
      if (!updated?.ok) throw new Error(`git/updateConfig did not update ${key}.`);
    }
    const configAfter = [...messagesByPanel.get(panel).messages]
      .reverse()
      .find((message) => message.event === 'git/config');
    if (
      configAfter?.payload?.autoFetch?.mode !== 'all' ||
      configAfter.payload.autoFetch.interval !== 60 ||
      configAfter.payload.autoFetch.prune !== false ||
      configAfter.payload.autoFetch.tags !== 'none'
    ) {
      throw new Error('git/updateConfig did not broadcast every auto fetch setting.');
    }
    if (
      globalConfig.get('lattice.git.autoFetch') !== 'all' ||
      globalConfig.get('lattice.git.autoFetchPrune') !== false
    ) {
      throw new Error('git/updateConfig did not write unset settings to the global scope.');
    }
    if (
      workspaceConfig.get('lattice.git.autoFetchInterval') !== 60 ||
      globalConfig.has('lattice.git.autoFetchInterval')
    ) {
      throw new Error('git/updateConfig did not keep a workspace override in the workspace scope.');
    }
    if (
      folderConfig(repoRoot).get('lattice.git.autoFetchTags') !== 'none' ||
      globalConfig.has('lattice.git.autoFetchTags')
    ) {
      throw new Error('git/updateConfig did not keep a folder override in the workspace folder scope.');
    }
    await rpc(panel, 9019, 'git/openSettings', { query: 'lattice.git.autoFetch' });
    if (!openedSettings.includes('lattice.git.autoFetch'))
      throw new Error('git/openSettings did not open Settings.');
    await rpcExpectError(panel, 9020, 'git/updateConfig', { key: 'logLimit', value: 10 });
    // Turn auto fetch off so the smoke process leaves no background timer behind.
    const disabled = await rpc(panel, 9021, 'git/updateConfig', { key: 'autoFetch', value: 'off' });
    if (!disabled?.ok) throw new Error('git/updateConfig did not turn auto fetch off.');
    await waitFor(() =>
      [...messagesByPanel.get(panel).messages]
        .reverse()
        .find((message) => message.event === 'git/autoFetch' && message.payload?.nextRunAt === null),
    );
    console.log('Git host smoke: auto fetch config/status RPCs OK');
  } finally {
    cleanup(extension, context);
  }
}

async function rpc(panel, id, method, params) {
  await messagesByPanel.get(panel).receive({ kind: 'request', id, method, params });
  const response = await waitFor(() =>
    messagesByPanel.get(panel).messages.find((message) => message.kind === 'response' && message.id === id),
  );
  if (response.error) throw new Error(`${method}: ${response.error.message}`);
  return response.result;
}

async function rpcExpectError(panel, id, method, params) {
  await messagesByPanel.get(panel).receive({ kind: 'request', id, method, params });
  const response = await waitFor(() =>
    messagesByPanel.get(panel).messages.find((message) => message.kind === 'response' && message.id === id),
  );
  if (!response.error) throw new Error(`${method} accepted a request it should have rejected.`);
  return response.error;
}

async function smokeDb() {
  const dbPath = path.join(__dirname, '..', 'extensions', 'db');
  const extension = require(path.join(dbPath, 'dist', 'extension.js'));
  const context = makeContext(dbPath);
  extension.activate(context);
  try {
    await new Promise((resolve) => setTimeout(resolve, 150));

    await commands.get('lattice.db.open')();
    const panel = [...messagesByPanel.keys()].at(-1);
    if (!panel) throw new Error('DB panel was not created.');
    if (!panel.webview.html.includes('Content-Security-Policy'))
      throw new Error('DB webview HTML has no CSP.');

    await messagesByPanel.get(panel).receive({ kind: 'ready' });
    const init = await waitFor(() => messagesByPanel.get(panel).messages.find((m) => m.event === 'db/init'));
    if (!Array.isArray(init.payload?.connections)) throw new Error('DB init did not return connections.');
    console.log('DB host smoke: init returned', init.payload.connections.length, 'connection(s)');

    const connections = await rpc(panel, 9002, 'db/listConnections');
    if (!Array.isArray(connections)) throw new Error('DB connection listing failed.');
    console.log('DB host smoke: connection listing OK');

    for (const kind of ['postgres', 'redis']) {
      const profile = { id: `smoke-${kind}`, kind, name: kind, host: '127.0.0.1', port: 1, user: 'smoke' };
      const tested = await rpc(panel, kind === 'redis' ? 9011 : 9010, 'db/testConnection', { profile });
      if (tested?.ok !== false || !/ECONNREFUSED|connect/i.test(tested.message)) {
        throw new Error(`The ${kind} driver did not load: ${tested?.message}`);
      }
    }
    console.log('DB host smoke: both drivers load on demand');

    if (Module.isBuiltin('node:sqlite')) {
      const file = path.join(repo, 'smoke.db');
      fs.writeFileSync(file, '');
      const profile = { id: 'smoke-sqlite', kind: 'sqlite', name: 'sqlite', host: '', port: 0, file };
      const tested = await rpc(panel, 9012, 'db/testConnection', { profile });
      if (!tested?.ok) throw new Error(`The SQLite process did not start: ${tested?.message}`);
      console.log('DB host smoke: SQLite process OK');
    }

    const port = Number(process.env.DB_SMOKE_PORT);
    if (port) {
      const saved = await rpc(panel, 9003, 'db/saveConnection', {
        profile: {
          id: 'smoke-pg',
          kind: 'postgres',
          name: 'smoke pg',
          host: '127.0.0.1',
          port,
          database: 'postgres',
          user: 'postgres',
          ssl: 'disable',
          createdAt: 1,
          updatedAt: 1,
        },
        password: 'test',
      });
      if (saved.length !== 1) throw new Error('DB saveConnection did not persist the profile.');

      const connected = await rpc(panel, 9004, 'db/connect', { id: 'smoke-pg' });
      if (!connected.state?.connected) throw new Error('DB connect did not return a connected state.');
      if (!connected.catalog?.schemas?.length) throw new Error('DB connect returned no catalog.');

      const executed = await rpc(panel, 9005, 'db/execute', {
        connectionId: 'smoke-pg',
        sessionId: 'smoke',
        sql: 'select 1::text as one',
        mode: 'auto',
      });
      if (executed.results?.[0]?.rows?.[0]?.[0] !== '1')
        throw new Error('DB execute returned an unexpected result.');
      console.log('DB host smoke: live connect + catalog + query OK');

      await rpc(panel, 9006, 'db/disconnect', { id: 'smoke-pg' });
      await rpc(panel, 9007, 'db/deleteConnection', { id: 'smoke-pg' });
    }
  } finally {
    cleanup(extension, context);
  }
}

/** Closes the window while the delayed start-up is still looking for the repository. */
async function smokeGitEarlyClose() {
  const gitPath = path.join(__dirname, '..', 'extensions', 'git');
  const extension = require(path.join(gitPath, 'dist', 'extension.js'));
  const context = makeContext(gitPath);
  extension.activate(context);
  await new Promise((resolve) => setTimeout(resolve, 1201));
  cleanup(extension, context);
  await new Promise((resolve) => setTimeout(resolve, 500));
  if (process.getActiveResourcesInfo().includes('FSEventWrap')) {
    throw new Error('The Git extension left a file watcher open.');
  }
  console.log('Git host smoke: early close OK');
}

(async () => {
  await smokeGit();
  await smokeGitEarlyClose();
  await smokeDb();
  console.log('HOST SMOKE PASSED');
  fs.rmSync(repo, { recursive: true, force: true });
})().catch((error) => {
  console.error('HOST SMOKE FAILED');
  console.error(error);
  try {
    fs.rmSync(repo, { recursive: true, force: true });
  } catch {}
  process.exitCode = 1;
});
