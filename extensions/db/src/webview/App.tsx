import { lazy, Suspense, useEffect } from 'react';
import type { ConnectionGroup, DbConfig, DbInitPayload } from '@lattice/protocol';
import { DB_METHODS } from '@lattice/protocol';
import {
  Icon,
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

import { TableDataView } from './TableDataView';
import { RedisView } from './RedisView';
import { RedisConsoleView } from './RedisConsoleView';
import { HistoryView } from './HistoryView';

import { SearchView } from './SearchView';
import { ActivityView } from './ActivityView';
import { syncSession } from './store/session';
import { unsavedWork } from './store/tabs';
import './db.css';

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
  erd: 'layers',
  search: 'search',
  activity: 'layers',
  redis: 'layers',
  'redis-console': 'terminal',
};

export function App() {
  const initialized = useDb((state) => state.initialized);
  const activeId = useDb((state) => state.activeId);
  const connections = useDb((state) => state.connections);
  const activeState = useDb((state) => (state.activeId ? state.states[state.activeId] : undefined));
  const loadingId = useDb((state) => state.loadingId);
  const tabs = useDb((state) => state.tabs);
  const activeTabId = useDb((state) => state.activeTabId);
  const dialog = useDb((state) => state.dialog);
  const toasts = useDb((state) => state.toasts);
  const redisDatabase = useDb(currentRedisDatabase);
  const version = useDb((state) => state.version);
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null;
  const profile = connections.find((item) => item.profile.id === activeId)?.profile;

  useTabShortcuts({
    tabs: () => useDb.getState().tabs.map((tab) => ({ id: tab.id, closable: true })),
    activeTabId: () => useDb.getState().activeTabId,
    activateTab: (id) => useDb.getState().activateTab(id),
    closeTab: (id) => useDb.getState().closeTab(id),
    reopenTab: () => useDb.getState().reopenTab(),
  });

  useEffect(() => syncSession(useDb), []);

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
        <section className="db-main">
          <div className="db-toolbar">
            <button
              type="button"
              className={`lat-pill db-connection-pill ${activeState?.connected ? 'connected' : ''}`}
              title={profile ? `${profile.host}:${profile.port}` : 'No connection selected'}
              onClick={() =>
                useDb
                  .getState()
                  .openDialog(profile, connections.find((item) => item.profile.id === activeId)?.hasPassword)
              }
            >
              <Icon name={profile?.kind === 'redis' ? 'layers' : 'database'} size={13} />
              <span>{profile?.name ?? 'No connection'}</span>
              {profile && (
                <span className="sub">
                  {profile.kind === 'redis' ? `db${redisDatabase}` : profile.database}
                </span>
              )}
              <Icon name="chevron-down" size={11} />
            </button>
            {activeId && activeState?.connected && (
              <>
                <div className="divider" />
                {profile?.kind === 'postgres' ? (
                  <button
                    type="button"
                    className="lat-btn"
                    title="Open a new SQL console"
                    onClick={() => useDb.getState().openConsole()}
                  >
                    <Icon name="plus" size={13} /> Console
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="lat-btn"
                      title="Browse and edit Redis keys"
                      onClick={() => void useDb.getState().openRedis(activeId)}
                    >
                      <Icon name="layers" size={13} /> Keys
                    </button>
                    <button
                      type="button"
                      className="lat-btn"
                      title="Open a Redis command console"
                      onClick={() => useDb.getState().openRedisConsole(activeId, redisDatabase)}
                    >
                      <Icon name="terminal" size={13} /> Console
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="lat-btn"
                  title="Browse recent queries"
                  onClick={() => useDb.getState().openHistory(activeId)}
                >
                  <Icon name="history" size={13} /> History
                </button>
                {profile?.kind === 'postgres' && (
                  <>
                    <button
                      type="button"
                      className="lat-btn"
                      title="Draw the schema and its foreign keys"
                      onClick={() => useDb.getState().openErd(activeId)}
                    >
                      <Icon name="layers" size={13} /> Diagram
                    </button>
                    <button
                      type="button"
                      className="lat-btn"
                      title="Search every table for a value"
                      onClick={() => useDb.getState().openSearch(activeId)}
                    >
                      <Icon name="search" size={13} /> Search
                    </button>
                    <button
                      type="button"
                      className="lat-btn"
                      title="See running queries and cancel them"
                      onClick={() => useDb.getState().openActivity(activeId)}
                    >
                      <Icon name="layers" size={13} /> Activity
                    </button>
                    <button
                      type="button"
                      className="lat-btn"
                      title="Reload the catalog"
                      onClick={() => void useDb.getState().refreshCatalog(activeId)}
                    >
                      <Icon name="refresh" size={13} /> Refresh
                    </button>
                  </>
                )}
              </>
            )}
            <span className="grow" />
            {loadingId && (
              <span className="db-loading">
                <span className="lat-spinner small" /> Connecting…
              </span>
            )}
            <span className="db-toolbar-meta">
              {activeState?.serverVersion && (
                <span className="db-version" title={activeState.serverVersion}>
                  {activeState.serverVersion.split(' ').slice(0, 2).join(' ')}
                </span>
              )}
              {activeState?.serverVersion && version && (
                <span className="db-meta-divider" aria-hidden="true" />
              )}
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
              showPlus={profile?.kind === 'postgres' && !!activeId}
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
              <div className="lat-empty">
                <div className="title">No tab open</div>
                <button
                  type="button"
                  className="lat-btn primary"
                  title="Open a console tab"
                  onClick={() =>
                    profile?.kind === 'redis'
                      ? useDb.getState().openRedisConsole(activeId)
                      : useDb.getState().openConsole()
                  }
                >
                  Open a new tab
                </button>
              </div>
            )}
          </div>
        </section>
      </div>
      {dialog && <ConnectionDialog />}
      <GroupDialog />
      <ToastStack toasts={toasts} onDismiss={useDb.getState().dismissToast} />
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

function Welcome({ hasConnections }: { hasConnections: boolean }) {
  return (
    <div className="db-welcome">
      <Icon name="database" size={34} />
      <h2>Lattice Database</h2>
      <p>
        {hasConnections
          ? 'Select a connection in the sidebar to open its catalog.'
          : 'Add a PostgreSQL or Redis connection to start browsing your data.'}
      </p>
      <button type="button" className="lat-btn primary" onClick={() => useDb.getState().openDialog()}>
        <Icon name="plus" size={13} /> New Connection
      </button>
      <div className="db-welcome-hint">
        <span>
          <Icon name="key" size={12} /> Passwords are stored in the OS keychain via SecretStorage.
        </span>
        <span>
          <Icon name="lock" size={12} /> Queries run on your machine; nothing is sent to a third party.
        </span>
      </div>
    </div>
  );
}
