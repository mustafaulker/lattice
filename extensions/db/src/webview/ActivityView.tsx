import { useEffect, useMemo, useState } from 'react';
import type { DbActivitySession } from '@lattice/protocol';
import {
  bridge,
  Checkbox,
  ContextMenu,
  EmptyState,
  Icon,
  IconButton,
  Loading,
  SearchInput,
  StatTile,
  usePersistentState,
  type MenuEntry,
} from '@lattice/ui/core';
import { useDb, type ActivityTab } from './store';
import { sessionState, type SessionState } from './store/activity';

const REFRESH_MS = 4000;

const STATES: Record<SessionState, string> = {
  active: 'Running',
  waiting: 'Waiting',
  open: 'Open transaction',
  idle: 'Idle',
};

/** What the server is doing now. Lattice never stops its own connections from here. */
export function ActivityView({ tab }: { tab: ActivityTab }) {
  const [filter, setFilter] = useState('');
  const [showIdle, setShowIdle] = usePersistentState('lattice.db.activityIdle', false);
  const [menu, setMenu] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null);

  useEffect(() => {
    if (!tab.autoRefresh) return;
    const timer = setInterval(() => {
      if (bridge.visible) void useDb.getState().loadActivity(tab.id);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [tab.autoRefresh, tab.id]);

  const all = useMemo(() => tab.result?.sessions ?? [], [tab.result]);
  const sessions = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return all.filter((session) => {
      if (!showIdle && sessionState(session) === 'idle') return false;
      const { user, database, application, query } = session;
      return !needle || [user, database, application, query].join(' ').toLowerCase().includes(needle);
    });
  }, [all, filter, showIdle]);

  const stop = (session: DbActivitySession, terminate: boolean) =>
    void useDb.getState().cancelSession(tab.id, session.pid, terminate);
  const entriesFor = (session: DbActivitySession): MenuEntry[] => {
    const own = session.application === tab.result?.ownApplication;
    return [
      { label: 'Copy Query', icon: 'copy', onSelect: () => void useDb.getState().copy(session.query) },
      {
        label: 'Copy Process ID',
        icon: 'copy',
        onSelect: () => void useDb.getState().copy(String(session.pid)),
      },
      { separator: true },
      { label: 'Cancel Query', icon: 'stop', disabled: own, onSelect: () => stop(session, false) },
      {
        label: 'End Session…',
        icon: 'trash',
        danger: true,
        disabled: own,
        onSelect: () => stop(session, true),
      },
    ];
  };

  const history = tab.history;
  const now = history.at(-1);
  const busy = all.filter((session) => sessionState(session) !== 'idle' && session.durationMs !== null);
  const longest = busy.reduce((max, session) => Math.max(max, session.durationMs ?? 0), 0);

  return (
    <div className="db-activity">
      <div className="db-stats">
        <StatTile
          label="Running"
          value={String(now?.active ?? 0)}
          history={history.map((sample) => sample.active)}
        />
        <StatTile
          label="Waiting for a lock or the disk"
          value={String(now?.waiting ?? 0)}
          tone={now?.waiting ? 'warning' : undefined}
          history={history.map((sample) => sample.waiting)}
        />
        <StatTile
          label="Open transactions, doing nothing"
          value={String(now?.open ?? 0)}
          tone={now?.open ? 'warning' : undefined}
          history={history.map((sample) => sample.open)}
        />
        <StatTile
          label="Longest running"
          value={duration(longest)}
          tone={longest > 60_000 ? 'critical' : undefined}
          hint={`${all.length} connections in total`}
        />
      </div>
      <div className="db-activity-bar">
        <SearchInput value={filter} onChange={setFilter} placeholder="Filter by user, database or query" />
        <label className="lat-checkline">
          <Checkbox checked={showIdle} onChange={setShowIdle} label="Show idle connections" />
          Show idle
        </label>
        <span className="grow" />
        <label className="lat-checkline">
          <Checkbox
            checked={tab.autoRefresh}
            onChange={(value) => useDb.getState().setActivityAutoRefresh(tab.id, value)}
            label="Refresh every four seconds"
          />
          Refresh by itself
        </label>
        <IconButton
          icon="refresh"
          label="Refresh now"
          onClick={() => void useDb.getState().loadActivity(tab.id)}
        />
      </div>

      {tab.error && (
        <div className="db-error-banner">
          <Icon name="error" size={13} /> {tab.error}
        </div>
      )}

      {sessions.length > 0 ? (
        <>
          <div className="db-activity-head">
            <span className="col-state">State</span>
            <span className="col-time">For</span>
            <span className="col-query">Query</span>
            <span className="col-user">User</span>
            <span className="col-db">Database</span>
            <span className="col-pid">Process</span>
            <span className="col-actions" />
          </div>
          <div className="db-activity-scroll">
            {sessions.map((session) => {
              const own = session.application === tab.result?.ownApplication;
              const state = sessionState(session);
              return (
                <div
                  className={`db-activity-row ${own ? 'own' : ''}`}
                  key={session.pid}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setMenu({ x: event.clientX, y: event.clientY, entries: entriesFor(session) });
                  }}
                  title={[
                    session.application,
                    session.client,
                    session.waitEvent && `Waits for ${session.waitEvent}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                >
                  <span className={`db-state ${state}`}>{STATES[state]}</span>
                  <span className="col-time mono">{duration(session.durationMs)}</span>
                  <span className="col-query mono">
                    {session.query.replace(/\s+/g, ' ').slice(0, 400) || '—'}
                  </span>
                  <span className="col-user">{session.user}</span>
                  <span className="col-db">{session.database}</span>
                  <span className="col-pid mono">{session.pid}</span>
                  <span className="col-actions">
                    {own ? (
                      <span className="db-own-tag">Lattice</span>
                    ) : (
                      <>
                        {state !== 'idle' && (
                          <IconButton
                            icon="stop"
                            className="danger"
                            size={11}
                            label="Cancel the query"
                            onClick={() => stop(session, false)}
                          />
                        )}
                        <IconButton
                          icon="trash"
                          size={12}
                          label="End the session"
                          onClick={() => stop(session, true)}
                        />
                      </>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </>
      ) : tab.result ? (
        <EmptyState
          icon="activity"
          title={filter ? 'No session matches' : 'The server is quiet'}
          hint={
            filter ? 'Clear the filter to see every session.' : 'A query shows up here as soon as it runs.'
          }
        />
      ) : (
        !tab.error && <Loading label="Asking the server…" />
      )}

      {menu && <ContextMenu x={menu.x} y={menu.y} entries={menu.entries} onClose={() => setMenu(null)} />}
    </div>
  );
}

function duration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${Math.round(seconds % 60)} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
