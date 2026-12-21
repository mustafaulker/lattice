import { Activity, useEffect, type ReactNode } from 'react';
import type {
  EditorTheme,
  GitAutoFetchStatus,
  GitConfig,
  GitInitPayload,
  GitOpenViewPayload,
  GitRepoState,
} from '@lattice/protocol';
import { GIT_METHODS, formatAutoFetchInterval, plural } from '@lattice/protocol';
import {
  EmptyState,
  Icon,
  Tabs,
  ToastStack,
  applyUiConfig,
  bridge,
  errorDetail,
  useTabShortcuts,
  type IconName,
  type ToastItem,
} from '@lattice/ui/core';
import { syncEditorTheme } from './theme';
import { autoFetchSummary } from './format';
import { syncDraft } from './draftSync';
import { useGit, type GitTab } from './store';
import { Header } from './Header';
import { LogView } from './LogView';
import { ChangesView } from './ChangesView';
import { DiffView } from './DiffView';
import { BlameView } from './BlameView';
import { HistoryView } from './HistoryView';
import { InsightsView } from './InsightsView';
import { ReflogView } from './ReflogView';
import { CompareView } from './CompareView';
import { RebaseDialog } from './RebaseDialog';
import { ConsoleView } from './ConsoleView';
import { HostingView } from './HostingView';
import './git.css';

/** Icon shown on the tab strip for each tab kind. */
const TAB_ICONS: Record<GitTab['kind'], IconName> = {
  log: 'git-branch',
  changes: 'file-diff',
  diff: 'file',
  blame: 'user',
  history: 'history',
  reflog: 'history',
  insights: 'chart',
  compare: 'columns',
  console: 'terminal',
  reviews: 'git-pull-request',
  pipelines: 'pipeline',
};

export function App() {
  const initialized = useGit((state) => state.initialized);
  const repo = useGit((state) => state.repo);
  const tabs = useGit((state) => state.tabs);
  const activeTabId = useGit((state) => state.activeTab);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0]!;
  const toasts = useGit((state) => state.toasts);
  const rebasePlan = useGit((state) => state.rebasePlan);
  const diff = useGit((state) => state.diff);
  const diffLoading = useGit((state) => state.diffLoading);
  const diffError = useGit((state) => state.diffError);
  const selectedHunks = useGit((state) => state.selectedHunks);
  const changesCount = repo?.entries.length ?? 0;

  useTabShortcuts({
    tabs: () => useGit.getState().tabs,
    activeTabId: () => useGit.getState().activeTab,
    activateTab: (id) => useGit.getState().activateTab(id),
    closeTab: (id) => useGit.getState().closeTab(id),
  });

  useEffect(() => {
    const off = bridge.onEvent((event) => {
      const store = useGit.getState();
      if (event.event === 'git/init') {
        const payload = event.payload as GitInitPayload;
        store.init(payload);
        applyUiConfig(payload.config?.ui);
        void syncEditorTheme(payload.theme);
      } else if (event.event === 'git/theme') {
        void syncEditorTheme(event.payload as EditorTheme | undefined);
      } else if (event.event === 'git/state') {
        store.applyState(event.payload as GitRepoState);
      } else if (event.event === 'git/config') {
        const config = event.payload as GitConfig;
        store.applyConfig(config);
        applyUiConfig(config.ui);
      } else if (event.event === 'git/autoFetch') {
        store.applyAutoFetchStatus(event.payload as GitAutoFetchStatus);
      } else if (event.event === 'git/openView') {
        void store.handleOpenView(event.payload as GitOpenViewPayload);
      } else if (event.event === 'git/toast') {
        const payload = event.payload as { kind: ToastItem['kind']; message: string; detail?: string };
        store.toast(payload.kind, payload.message, payload.detail);
      }
    });
    bridge.ready();
    const fallback = setTimeout(() => {
      if (useGit.getState().initialized) return;
      bridge
        .request<GitInitPayload>(GIT_METHODS.init)
        .then((payload) => {
          useGit.getState().init(payload);
          applyUiConfig(payload.config?.ui);
          void syncEditorTheme(payload.theme);
        })
        .catch(() => undefined);
    }, 1500);
    return () => {
      off();
      clearTimeout(fallback);
    };
  }, []);

  useEffect(() => syncDraft(), []);

  // Most actions are started without waiting for them; a failed one must still be seen.
  useEffect(() => {
    const onRejection = (event: PromiseRejectionEvent) => {
      event.preventDefault();
      useGit.getState().toast('error', 'The action failed.', errorDetail(event.reason));
    };
    window.addEventListener('unhandledrejection', onRejection);
    return () => window.removeEventListener('unhandledrejection', onRejection);
  }, []);

  if (!initialized) {
    return (
      <div className="lat-splash">
        <span className="lat-spinner" />
        <span>Opening Lattice Git…</span>
      </div>
    );
  }

  if (!repo) {
    return (
      <div className="lat-app">
        <EmptyState
          icon="git-branch"
          title="No Git repository"
          hint="Open a folder that contains a Git repository."
          action={
            <button
              type="button"
              className="lat-btn secondary"
              onClick={() => {
                void bridge
                  .request(GIT_METHODS.state)
                  .then((state) => useGit.getState().applyState(state as GitRepoState));
              }}
            >
              Retry
            </button>
          }
        />
        <ToastStack
          toasts={toasts}
          onDismiss={useGit.getState().dismissToast}
          onCopy={useGit.getState().copy}
        />
      </div>
    );
  }

  return (
    <div className="lat-app">
      <div className="git-window" inert={rebasePlan !== null}>
        <Header />
        <Tabs
          tabs={tabs.map((tab) => ({
            id: tab.id,
            label: tab.title,
            icon: TAB_ICONS[tab.kind],
            closable: tab.closable,
            badge: tab.kind === 'changes' ? String(changesCount) : undefined,
          }))}
          activeId={activeTab.id}
          onSelect={(id) => useGit.getState().activateTab(id)}
          onClose={(id) => useGit.getState().closeTab(id)}
        />
        <div className="lat-main">
          {activeTab.kind === 'log' && <LogView />}
          {activeTab.kind === 'changes' && <ChangesView />}
          {activeTab.kind === 'diff' && (
            <DiffView
              diff={diff}
              loading={diffLoading}
              error={diffError}
              selectedHunks={selectedHunks}
              onToggleHunk={(id) => {
                const current = useGit.getState().selectedHunks;
                useGit
                  .getState()
                  .setHunks(
                    current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
                  );
              }}
              onToggleAll={(checked) => {
                const diff = useGit.getState().diff;
                useGit.getState().setHunks(checked ? (diff?.hunks.map((hunk) => hunk.id) ?? []) : []);
              }}
              onOpenFile={
                diff ? () => void useGit.getState().openInEditor(diff.path, activeTab.sha) : undefined
              }
              openFileTitle="Open the file in the editor (falls back to the commit's version when it is not in the working tree)"
              onCopy={(text) => void useGit.getState().copy(text)}
            />
          )}
          {activeTab.kind === 'blame' && <BlameView />}
          {activeTab.kind === 'history' && <HistoryView />}
          {activeTab.kind === 'reflog' && <ReflogView />}
          {activeTab.kind === 'insights' && <InsightsView />}
          {activeTab.kind === 'console' && <ConsoleView />}
          {tabs.map((tab) => {
            const view = keptView(tab);
            return (
              view && (
                <Activity key={tab.id} mode={tab.id === activeTab.id ? 'visible' : 'hidden'}>
                  {view}
                </Activity>
              )
            );
          })}
        </div>
        <StatusLine />
      </div>
      {rebasePlan && <RebaseDialog plan={rebasePlan} />}
      <ToastStack
        toasts={toasts}
        onDismiss={useGit.getState().dismissToast}
        onCopy={useGit.getState().copy}
      />
    </div>
  );
}

/**
 * Views that keep what they read in their own state stay mounted while their tab
 * is open: hidden, they hold on to it, and going back shows it without reading it again.
 */
function keptView(tab: GitTab): ReactNode {
  if (tab.kind === 'compare') return <CompareView tab={tab} />;
  if (tab.kind === 'reviews' || tab.kind === 'pipelines') return <HostingView section={tab.kind} />;
  return null;
}

function StatusLine() {
  const repo = useGit((state) => state.repo);
  const config = useGit((state) => state.config);
  const autoFetchStatus = useGit((state) => state.autoFetchStatus);
  const version = useGit((state) => state.version);
  if (!repo) return null;
  return (
    <div className="lat-statusline">
      <span className="lat-row branch" style={{ gap: 4 }}>
        <Icon name="git-branch" size={11} /> {repo.branch ?? 'detached'}
      </span>
      {repo.upstream && <span className="lat-faint">{repo.upstream}</span>}
      {repo.ahead > 0 && (
        <span className="lat-row" style={{ gap: 2 }}>
          <Icon name="arrow-up" size={10} /> {repo.ahead}
        </span>
      )}
      {repo.behind > 0 && (
        <span className="lat-row" style={{ gap: 2 }}>
          <Icon name="arrow-down" size={10} /> {repo.behind}
        </span>
      )}
      {config.autoFetch.mode !== 'off' && (
        <span
          className={`lat-row ${autoFetchStatus.lastError ? 'err' : 'lat-faint'}`}
          style={{ gap: 3 }}
          title={autoFetchSummary(config.autoFetch, autoFetchStatus)}
        >
          {autoFetchStatus.running ? (
            <span className="lat-spinner small" />
          ) : autoFetchStatus.lastError ? (
            <Icon name="warning" size={10} />
          ) : (
            <Icon name="clock" size={10} />
          )}
          auto fetch {formatAutoFetchInterval(config.autoFetch.interval)}
        </span>
      )}
      {repo.operation && <span className="err">{repo.operation} in progress</span>}
      <span className="grow" />
      {repo.conflicted && <span className="err">conflicts</span>}
      <span>{plural(repo.entries.length, 'change')}</span>
      {repo.stashCount > 0 && <span>{plural(repo.stashCount, 'stash', 'stashes')}</span>}
      <span>{repo.name}</span>
      {version && (
        <span className="lat-version" title={`Lattice Git ${version}`}>
          <span className="number">v{version}</span>
        </span>
      )}
    </div>
  );
}
