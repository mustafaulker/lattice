import { lazy, Suspense, useEffect, type CSSProperties } from 'react';
import type { ConnectionGroup, ConnectionProfile, DbConfig, DbInitPayload, DbKind } from '@lattice/protocol';
import { DB_KIND_LIST, DB_KINDS, DB_METHODS } from '@lattice/protocol';
import {
  Button,
  EmptyState,
  errorDetail,
  Icon,
  IconButton,
  Tabs,
  ToastStack,
  applyUiConfig,
  bridge,
  useTabShortcuts,
  type IconName,
} from '@lattice/ui/core';
import { useDb, type DbTab } from './store';
import { ConnectionSidebar, currentRedisDatabase } from './ConnectionSidebar';
import { ConnectionDialog } from './ConnectionDialog';
import { GroupDialog } from './GroupDialog';
import { ImportDialog } from './ImportDialog';
import { KindIcon } from './KindIcon';
import { ReviewDialog } from './ReviewDialog';

import { TableDataView } from './TableDataView';
import { RedisView } from './RedisView';
import { RedisConsoleView } from './RedisConsoleView';
import { HistoryView } from './HistoryView';

import { SearchView } from './SearchView';
import { ActivityView } from './ActivityView';
import { syncSession } from './store/session';
import { unsavedWork } from './store/tabs';
import './db.css';
import './views.css';

// The SQL console and DDL viewer drag in CodeMirror and the diagram its layout
// code; all load only when their tab is opened, so the shell paints first.
const ConsoleView = lazy(() => import('./ConsoleView').then((module) => ({ default: module.ConsoleView })));
const DdlView = lazy(() => import('./DdlView').then((module) => ({ default: module.DdlView })));
const ErdView = lazy(() => import('./ErdView').then((module) => ({ default: module.ErdView })));

/** Icon shown on the tab strip for each tab kind. */
const TAB_ICONS: Record<DbTab['kind'], IconName> = {
  console: 'terminal',
  table: 'table',
  ddl: 'code',
  history: 'history',
  erd: 'schema',
  search: 'search',
  activity: 'activity',
  redis: 'key',
  'redis-console': 'terminal',
};

export function App() {
  const initialized = useDb((state) => state.initialized);
  const activeId = useDb((state) => state.activeId);
  const connections = useDb((state) => state.connections);
  const live = useDb((state) => (state.activeId ? state.states[state.activeId] : undefined));
  const loadingId = useDb((state) => state.loadingId);
  const tabs = useDb((state) => state.tabs);
  const activeTabId = useDb((state) => state.activeTabId);
  const toasts = useDb((state) => state.toasts);
  const redisDatabase = useDb(currentRedisDatabase);
  const version = useDb((state) => state.version);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const summary = connections.find((item) => item.profile.id === activeId);
  const profile = summary?.profile;

  useTabShortcuts({
    tabs: () => useDb.getState().tabs.map((tab) => ({ id: tab.id, closable: true })),
    activeTabId: () => useDb.getState().activeTabId,
    activateTab: (id) => useDb.getState().activateTab(id),
    closeTab: (id) => useDb.getState().closeTab(id),
    reopenTab: () => useDb.getState().reopenTab(),
  });

  useEffect(() => syncSession(useDb), []);

  useEffect(() => {
    // A failure nobody handled must still be visible.
    const onRejection = (event: PromiseRejectionEvent) =>
      useDb.getState().toast('error', 'Something went wrong.', errorDetail(event.reason));
    window.addEventListener('unhandledrejection', onRejection);
    return () => window.removeEventListener('unhandledrejection', onRejection);
  }, []);

  useEffect(() => {
    const off = bridge.onEvent((event) => {
      const store = useDb.getState();
      if (event.event === 'db/init') {
        const payload = event.payload as DbInitPayload;
        store.init(payload);
        applyUiConfig(payload.config?.ui);
      } else if (event.event === 'db/config') {
        const config = event.payload as DbConfig;
        store.applyConfig(config);
        applyUiConfig(config.ui);
      } else if (event.event === 'db/newConnection') store.openDialog();
      else if (event.event === 'db/import') void store.openImport();
      else if (event.event === 'db/refresh') void store.refreshConnections();
      else if (event.event === 'db/workspace')
        store.setWorkspace((event.payload as string | null) ?? undefined);
      else if (event.event === 'db/groups') store.setGroups(event.payload as ConnectionGroup[]);
    });
    bridge.ready();
    const fallback = setTimeout(() => {
      if (useDb.getState().initialized) return;
      bridge
        .request<DbInitPayload>(DB_METHODS.init)
        .then((payload) => {
          useDb.getState().init(payload);
          applyUiConfig(payload.config?.ui);
        })
        .catch(() => undefined);
    }, 1500);
    return () => {
      off();
      clearTimeout(fallback);
    };
  }, []);

  if (!initialized) {
    return (
      <div className="lat-splash">
        <span className="lat-spinner" />
        <span>Opening Lattice Database…</span>
      </div>
    );
  }

  return (
    <div className="lat-app db-app">
      <div className="db-layout">
        <ConnectionSidebar />
        <section
          className="db-main"
          style={profile?.color ? ({ '--db-tint': profile.color } as CSSProperties) : undefined}
        >
          <div className="db-toolbar">
            <button
              type="button"
              className={`lat-pill db-connection-pill ${live?.connected ? 'connected' : ''}`}
              title={profile ? 'Edit this connection' : 'Add a connection'}
              onClick={() => useDb.getState().openDialog(profile, summary?.hasPassword)}
            >
              {profile ? <KindIcon kind={profile.kind} size={13} /> : <Icon name="plus" size={13} />}
              <span>{profile?.name ?? 'New connection'}</span>
              {profile && <span className="sub">{place(profile, redisDatabase)}</span>}
            </button>
            {profile?.readOnly && (
              <span className="db-readonly" title="This connection blocks every change">
                <Icon name="lock" size={11} /> Read-only
              </span>
            )}
            {profile && live?.connected && <Actions profile={profile} redisDatabase={redisDatabase} />}
            {profile && !live?.connected && loadingId !== profile.id && (
              <button
                type="button"
                className="lat-btn"
                onClick={() => void useDb.getState().selectConnection(profile.id)}
              >
                <Icon name="zap" size={13} /> Connect
              </button>
            )}
            <span className="grow" />
            {loadingId && (
              <span className="db-loading">
                <span className="lat-spinner small" /> Connecting…
                <IconButton
                  icon="stop"
                  className="danger"
                  label="Stop connecting"
                  size={11}
                  onClick={() => void useDb.getState().cancelConnect(loadingId)}
                />
              </span>
            )}
            <span className="db-toolbar-meta">
              {live?.serverVersion && <span className="db-version">{live.serverVersion}</span>}
              {live?.serverVersion && version && <span className="db-meta-divider" aria-hidden="true" />}
              {version && (
                <span className="lat-version" title={`Lattice Database ${version}`}>
                  <span className="label">Lattice</span>
                  <span className="number">{version}</span>
                </span>
              )}
            </span>
          </div>

          {tabs.length > 0 ? (
            <Tabs
              tabs={tabs.map((tab) => ({
                id: tab.id,
                label: tab.title,
                title: connections.find((item) => item.profile.id === tab.connectionId)?.profile.name,
                icon: TAB_ICONS[tab.kind],
                closable: true,
                dirty: unsavedWork(tab) !== null,
                badge:
                  tab.kind === 'console' && tab.results.length > 0
                    ? String(tab.results[tab.resultIndex]?.rowCount ?? '')
                    : undefined,
              }))}
              activeId={activeTabId}
              onSelect={(id) => useDb.getState().activateTab(id)}
              onClose={(id) => useDb.getState().closeTab(id)}
              showPlus={!!profile && !!DB_KINDS[profile.kind].dialect}
              onPlus={() => useDb.getState().openConsole()}
            />
          ) : (
            <div className="db-empty-tabstrip" />
          )}

          <div className="lat-main">
            {activeTab ? (
              <Suspense
                fallback={
                  <div className="db-tab-loading">
                    <span className="lat-spinner" />
                  </div>
                }
              >
                <TabContent tab={activeTab} />
              </Suspense>
            ) : !activeId ? (
              <Welcome hasConnections={connections.length > 0} />
            ) : (
              <EmptyState
                icon="terminal"
                title="No tab open"
                hint="Pick a table or open a console."
                action={
                  <Button
                    variant="primary"
                    icon="plus"
                    onClick={() =>
                      profile?.kind === 'redis'
                        ? void useDb.getState().openRedis(activeId)
                        : useDb.getState().openConsole()
                    }
                  >
                    {profile?.kind === 'redis' ? 'Browse keys' : 'New console'}
                  </Button>
                }
              />
            )}
          </div>
        </section>
      </div>
      <ConnectionDialog />
      <GroupDialog />
      <ImportDialog />
      <ReviewDialog />
      <ToastStack toasts={toasts} onDismiss={useDb.getState().dismissToast} onCopy={useDb.getState().copy} />
    </div>
  );
}

function TabContent({ tab }: { tab: DbTab }) {
  switch (tab.kind) {
    case 'console':
      return <ConsoleView key={tab.id} tab={tab} />;
    case 'table':
      return <TableDataView key={tab.id} tab={tab} />;
    case 'ddl':
      return <DdlView key={tab.id} tab={tab} />;
    case 'erd':
      return <ErdView key={tab.id} tab={tab} />;
    case 'search':
      return <SearchView key={tab.id} tab={tab} />;
    case 'activity':
      return <ActivityView key={tab.id} tab={tab} />;
    case 'history':
      return <HistoryView key={tab.id} tab={tab} />;
    case 'redis':
      return <RedisView key={tab.id} tab={tab} />;
    case 'redis-console':
      return <RedisConsoleView key={tab.id} tab={tab} />;
    default:
      return null;
  }
}

/** What the active connection can do besides its explorer. */
function Actions({ profile, redisDatabase }: { profile: ConnectionProfile; redisDatabase: number }) {
  const { id, kind } = profile;
  const store = useDb.getState;
  const { family, dialect, activity } = DB_KINDS[kind];
  return (
    <>
      <div className="divider" />
      {family === 'keys' && (
        <>
          <Button icon="key" title="Browse and edit keys" onClick={() => void store().openRedis(id)}>
            Keys
          </Button>
          <Button
            icon="terminal"
            title="Run Redis commands"
            onClick={() => store().openRedisConsole(id, redisDatabase)}
          >
            Console
          </Button>
        </>
      )}
      {dialect && (
        <>
          <Button
            icon="terminal"
            title="Write and run SQL"
            onClick={() => store().openConsole(undefined, id)}
          >
            Console
          </Button>
          <Button icon="history" title="Statements you ran before" onClick={() => store().openHistory(id)}>
            History
          </Button>
        </>
      )}
      {family === 'sql' && (
        <>
          <Button icon="schema" title="Tables and how they are linked" onClick={() => store().openErd(id)}>
            Diagram
          </Button>
          <Button icon="search" title="Find a value in every table" onClick={() => store().openSearch(id)}>
            Search
          </Button>
        </>
      )}
      {activity && (
        <Button icon="activity" title="What the server is doing now" onClick={() => store().openActivity(id)}>
          Activity
        </Button>
      )}
    </>
  );
}

function place({ kind, database, file }: ConnectionProfile, redisDatabase: number): string {
  if (kind === 'redis') return `db${redisDatabase}`;
  return kind === 'sqlite' ? (file?.split(/[\\/]/).pop() ?? '') : (database ?? '');
}

function Welcome({ hasConnections }: { hasConnections: boolean }) {
  const store = useDb.getState;
  return (
    <div className="db-welcome">
      <h2>{hasConnections ? 'Pick a connection' : 'Connect your first database'}</h2>
      <p>
        {hasConnections
          ? 'Your connections are on the left. You can also add another one.'
          : 'Browse tables and keys, run queries and edit rows without leaving the editor.'}
      </p>
      <div className="db-welcome-cards">
        {DB_KIND_LIST.map((kind, index) => (
          <button
            type="button"
            key={kind}
            className="db-welcome-card"
            data-kind={kind}
            style={{ animationDelay: `${index * 40}ms` }}
            onClick={() => store().newConnection(kind)}
          >
            <KindIcon kind={kind} size={22} />
            <strong>{DB_KINDS[kind].label}</strong>
            <span>{KIND_HINTS[kind]}</span>
          </button>
        ))}
        <button
          type="button"
          className="db-welcome-card import"
          style={{ animationDelay: `${DB_KIND_LIST.length * 40}ms` }}
          onClick={() => void store().openImport()}
        >
          <Icon name="import" size={22} />
          <strong>Import</strong>
          <span>From pgAdmin, DataGrip, RedisInsight and others</span>
        </button>
      </div>
      <div className="db-welcome-hint">
        <Icon name="lock" size={12} /> Passwords stay in the system keychain, and queries go straight to your
        server.
      </div>
    </div>
  );
}

const KIND_HINTS: Record<DbKind, string> = {
  postgres: 'A server, local or remote',
  sqlite: 'A file on this computer',
  redis: 'Keys, values and expiry',
};
