import type {
  RedisCommandResult,
  RedisKeyInfo,
  RedisScanResult,
  RedisSearchAllResult,
  RedisValue,
} from '@lattice/protocol';
import { DB_METHODS } from '@lattice/protocol';
import { bridge, errorDetail } from '@lattice/ui/core';
import { splitRedisCommand } from '../redisCommand';
import { applyTextEdit } from '../textEdit';
import { profileOf, sameTarget } from './connections';
import { findTab, Latest, newId, openTab, patchTab, type Slice } from './core';
import { hasDraft } from './tabs';
import type { RedisTab } from './types';

type Keys =
  | 'openRedis'
  | 'openRedisConsole'
  | 'redisLoad'
  | 'redisSelectKey'
  | 'redisReloadKey'
  | 'redisSearchAll'
  | 'closeRedisSearch'
  | 'openRedisKey'
  | 'openKeyInDatabase'
  | 'setRedisFilter'
  | 'setRedisType'
  | 'setRedisDraft'
  | 'setRedisField'
  | 'setRedisTtlDraft'
  | 'redisSetTtl'
  | 'redisDelete'
  | 'redisRename'
  | 'redisDuplicate'
  | 'redisSave'
  | 'redisEdit'
  | 'setRedisCommand'
  | 'redisCommand'
  | 'clearRedisConsole';

const SCAN_DELAY_MS = 250;
const NO_DRAFTS = { draft: null, fields: {} };

export const redisSlice: Slice<Keys> = (set, get) => {
  const scans = new Latest();
  const reads = new Latest();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const newTab = (connectionId: string, db: number): RedisTab => ({
    kind: 'redis',
    id: `redis:${connectionId}`,
    title: 'Keys',
    connectionId,
    db,
    filter: '*',
    typeFilter: '',
    keys: [],
    cursor: null,
    done: false,
    loading: false,
    selectedKey: null,
    value: null,
    valueLoading: false,
    ttlDraft: '',
    ...NO_DRAFTS,
    dbSearch: null,
  });

  /** Typing in the key filter scans again, once the user pauses. */
  const scheduleScan = (id: string): void => {
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        void get().redisLoad(id, true);
      }, SCAN_DELAY_MS),
    );
  };

  const readKey = async (id: string): Promise<void> => {
    const tab = findTab(get, id, 'redis');
    if (!tab || tab.selectedKey === null) return;
    const key = tab.selectedKey;
    // The user may click another key while this one is still loading.
    const isNewest = reads.start(id);
    const isSameTarget = sameTarget(get, tab.connectionId);
    const isLatest = () => isNewest() && isSameTarget();
    patchTab(set, id, 'redis', { valueLoading: true });
    try {
      if (!(await get().connect(tab.connectionId))) throw new Error('Not connected.');
      const value = await bridge.request<RedisValue>(DB_METHODS.redisValue, {
        connectionId: tab.connectionId,
        db: tab.db,
        key,
      });
      if (!isLatest()) return;
      patchTab(set, id, 'redis', {
        value,
        valueLoading: false,
        ttlDraft: value.ttl >= 0 ? String(value.ttl) : '',
      });
    } catch (error) {
      if (!isLatest()) return;
      patchTab(set, id, 'redis', { valueLoading: false });
      get().toast('error', 'Could not read the key.', errorDetail(error));
    }
  };

  const mayLeaveKey = async (id: string): Promise<boolean> => {
    const tab = findTab(get, id, 'redis');
    if (!tab || !hasDraft(tab)) return true;
    const discard = await get().confirm(
      `Discard the changes to “${tab.selectedKey}”?`,
      'They are not saved.',
      'Discard',
    );
    if (discard) patchTab(set, id, 'redis', NO_DRAFTS);
    return discard;
  };

  const showKey = async (id: string, key: string): Promise<void> => {
    patchTab(set, id, 'redis', { selectedKey: key, value: null, ttlDraft: '', ...NO_DRAFTS });
    await readKey(id);
  };

  const showDatabase = async (id: string, db: number): Promise<boolean> => {
    const tab = findTab(get, id, 'redis');
    if (!tab) return false;
    if (tab.db === db) return true;
    if (!(await mayLeaveKey(id))) return false;
    reads.start(id);
    patchTab(set, id, 'redis', {
      db,
      keys: [],
      cursor: null,
      done: false,
      selectedKey: null,
      value: null,
      valueLoading: false,
      ttlDraft: '',
    });
    await get().redisLoad(id, true);
    return true;
  };

  /** Runs a change on one key, then shows the new state. */
  const changeKey = async (
    id: string,
    method: string,
    params: Record<string, unknown>,
    failure: string,
  ): Promise<{ ok?: boolean } | string | null> => {
    const tab = findTab(get, id, 'redis');
    if (!tab) return null;
    try {
      return await bridge.request<{ ok?: boolean } | string>(method, {
        connectionId: tab.connectionId,
        db: tab.db,
        ...params,
      });
    } catch (error) {
      get().toast('error', failure, errorDetail(error));
      return null;
    }
  };

  return {
    async openRedis(connectionId, db) {
      const active = get().tabs.find((tab) => tab.id === get().activeTabId);
      // Picking a database in the sidebar moves the key browser that is on screen.
      const current =
        active?.kind === 'redis' && active.connectionId === connectionId
          ? active
          : get().tabs.find((tab) => tab.kind === 'redis' && tab.connectionId === connectionId);
      if (current) {
        get().activateTab(current.id);
        if (db !== undefined) await showDatabase(current.id, db);
        return;
      }
      openTab(set, get, newTab(connectionId, db ?? profileOf(get, connectionId)?.redisDatabase ?? 0));
    },

    openRedisConsole(connectionId, db) {
      const wanted = db ?? profileOf(get, connectionId)?.redisDatabase ?? 0;
      // A console may have moved to another database with `select`.
      const open = get().tabs.find(
        (tab) => tab.kind === 'redis-console' && tab.connectionId === connectionId && tab.db === wanted,
      );
      if (open) return get().activateTab(open.id);
      openTab(set, get, {
        kind: 'redis-console',
        id: `redis-console:${newId()}`,
        title: 'Redis console',
        connectionId,
        db: wanted,
        entries: [],
        command: '',
        running: false,
      });
    },

    async redisLoad(id, reset = false) {
      const tab = findTab(get, id, 'redis');
      if (!tab || (!reset && (tab.done || tab.loading))) return;
      const isNewest = scans.start(id);
      const isSameTarget = sameTarget(get, tab.connectionId);
      const isLatest = () => isNewest() && isSameTarget();
      patchTab(set, id, 'redis', { loading: true });
      try {
        if (!(await get().connect(tab.connectionId))) throw new Error('Not connected.');
        const result = await bridge.request<RedisScanResult>(DB_METHODS.redisScan, {
          connectionId: tab.connectionId,
          db: tab.db,
          cursor: reset ? '0' : (tab.cursor ?? '0'),
          match: tab.filter || '*',
          type: tab.typeFilter || undefined,
          count: 500,
        });
        if (!isLatest()) return;
        patchTab(set, id, 'redis', (current) => ({
          loading: false,
          keys: uniqueKeys(reset ? result.keys : [...current.keys, ...result.keys]),
          cursor: result.cursor,
          done: result.done,
        }));
      } catch (error) {
        if (!isLatest()) return;
        patchTab(set, id, 'redis', (current) => ({ loading: false, cursor: current.cursor ?? '0' }));
        get().toast('error', 'Could not scan Redis keys.', errorDetail(error));
      }
    },

    async redisSelectKey(id, key) {
      const tab = findTab(get, id, 'redis');
      if (!tab || (tab.selectedKey === key && tab.value)) return;
      if (await mayLeaveKey(id)) await showKey(id, key);
    },

    redisReloadKey: readKey,

    async redisSearchAll(id) {
      const tab = findTab(get, id, 'redis');
      if (!tab) return;
      const pattern = tab.filter.trim();
      if (!pattern || pattern === '*') {
        get().toast('warning', 'Type a key pattern first, for example user:*.');
        return;
      }
      patchTab(set, id, 'redis', {
        dbSearch: { pattern, hits: [], databasesScanned: 0, truncated: false, loading: true },
      });
      // A newer search, or a closed panel, owns the state by then.
      const isCurrent = (): boolean => {
        const search = findTab(get, id, 'redis')?.dbSearch;
        return search?.pattern === pattern && search.loading;
      };
      try {
        if (!(await get().connect(tab.connectionId))) throw new Error('Not connected.');
        const result = await bridge.request<RedisSearchAllResult>(DB_METHODS.redisSearchAll, {
          connectionId: tab.connectionId,
          match: pattern,
          limit: 300,
        });
        if (isCurrent()) patchTab(set, id, 'redis', { dbSearch: { pattern, ...result, loading: false } });
      } catch (error) {
        if (!isCurrent()) return;
        patchTab(set, id, 'redis', { dbSearch: null });
        get().toast('error', 'Could not search the other databases.', errorDetail(error));
      }
    },

    closeRedisSearch(id) {
      patchTab(set, id, 'redis', { dbSearch: null });
    },

    /** A second key tab on the same connection, so two keys can be compared. */
    async openRedisKey(id, key) {
      const source = findTab(get, id, 'redis');
      if (!source) return;
      const titles = new Set(get().tabs.map((tab) => tab.title));
      let number = 2;
      while (titles.has(`Keys ${number}`)) number++;
      const tab = newTab(source.connectionId, source.db);
      openTab(set, get, {
        ...tab,
        id: `${tab.id}:${newId()}`,
        title: `Keys ${number}`,
        filter: source.filter,
        typeFilter: source.typeFilter,
        selectedKey: key,
      });
    },

    /** Jump from a cross-database hit to the key, in its own database. */
    async openKeyInDatabase(id, db, key) {
      if (await showDatabase(id, db)) await get().redisSelectKey(id, key);
    },

    setRedisFilter(id, filter) {
      patchTab(set, id, 'redis', { filter });
      scheduleScan(id);
    },

    setRedisType(id, typeFilter) {
      patchTab(set, id, 'redis', { typeFilter });
      // A click is final, unlike typing, so the scan starts at once.
      clearTimeout(timers.get(id));
      timers.delete(id);
      void get().redisLoad(id, true);
    },

    setRedisDraft(id, text) {
      patchTab(set, id, 'redis', (tab) => {
        if (text === null) return { draft: null };
        if (tab.value?.data.kind !== 'string') return {};
        const original = tab.draft?.original ?? tab.value.data.value;
        const next = applyTextEdit(original, text);
        return { draft: next === original ? null : { text: next, original } };
      });
    },

    setRedisField(id, name, next) {
      patchTab(set, id, 'redis', (tab) => {
        const { [name]: _old, ...others } = tab.fields;
        return { fields: next ? { ...others, [name]: next } : others };
      });
    },

    setRedisTtlDraft(id, ttlDraft) {
      patchTab(set, id, 'redis', { ttlDraft });
    },

    async redisSetTtl(id, ttl) {
      const key = findTab(get, id, 'redis')?.selectedKey;
      if (key === null || key === undefined) return;
      const done = await changeKey(id, DB_METHODS.redisSetTtl, { key, ttl }, 'Could not change the expiry.');
      if (!done) return;
      get().toast('success', ttl > 0 ? `The key expires in ${ttl} s.` : 'The key does not expire any more.');
      if (findTab(get, id, 'redis')?.selectedKey === key) await readKey(id);
    },

    async redisDelete(id, key) {
      const result = await changeKey(id, DB_METHODS.redisDelete, { key }, 'Could not delete the key.');
      if (!result || typeof result === 'string' || !result.ok) return;
      patchTab(set, id, 'redis', (tab) => ({
        keys: tab.keys.filter((item) => item.key !== key),
        ...(tab.selectedKey === key && { selectedKey: null, value: null, ...NO_DRAFTS }),
      }));
      get().toast('success', 'Key deleted.');
    },

    async redisRename(id, key, newKey) {
      if (!newKey || newKey === key) return;
      const done = await changeKey(id, DB_METHODS.redisRename, { key, newKey }, 'Could not rename the key.');
      if (!done) return;
      patchTab(set, id, 'redis', (tab) => ({
        keys: tab.keys.map((item) => (item.key === key ? { ...item, key: newKey } : item)),
        ...(tab.selectedKey === key && { selectedKey: newKey }),
      }));
      get().toast('success', 'Key renamed.');
      if (findTab(get, id, 'redis')?.selectedKey === newKey) await readKey(id);
    },

    async redisDuplicate(id, key) {
      const copy = await changeKey(id, DB_METHODS.redisDuplicate, { key }, 'Could not duplicate the key.');
      if (typeof copy !== 'string') return;
      patchTab(set, id, 'redis', (tab) => {
        const source = tab.keys.find((item) => item.key === key);
        return source ? { keys: uniqueKeys([...tab.keys, { ...source, key: copy }]) } : {};
      });
      get().toast('success', `Copied to ${copy}.`);
    },

    async redisSave(id) {
      const tab = findTab(get, id, 'redis');
      if (!tab?.draft || tab.selectedKey === null) return;
      const { draft, selectedKey: key } = tab;
      const result = await changeKey(
        id,
        DB_METHODS.redisSaveValue,
        { key, value: draft.text, expected: draft.original },
        'Could not save the key.',
      );
      if (!result || typeof result === 'string' || !result.ok) return;
      get().toast('success', 'Key saved.');
      const latest = findTab(get, id, 'redis');
      if (latest?.selectedKey !== key) return;
      // Text typed while the save ran stays, now based on what was saved.
      const typed = latest.draft?.text;
      const left = typed !== undefined && typed !== draft.text;
      patchTab(set, id, 'redis', { draft: left ? { text: typed, original: draft.text } : null });
      await readKey(id);
    },

    async redisEdit(id, edit) {
      if (findTab(get, id, 'redis')?.value?.binary) {
        get().toast('warning', 'This key holds binary data, which editing here would corrupt.');
        return false;
      }
      const done = await changeKey(id, DB_METHODS.redisEdit, { edit }, 'Could not update the key.');
      if (!done) return false;
      if (findTab(get, id, 'redis')?.selectedKey === edit.key) await readKey(id);
      return true;
    },

    setRedisCommand(id, command) {
      patchTab(set, id, 'redis-console', { command });
    },

    async redisCommand(id) {
      const tab = findTab(get, id, 'redis-console');
      if (!tab || tab.running || !tab.command.trim()) return;
      const entry = { id: newId(), db: tab.db, command: tab.command };
      let argv: string[];
      try {
        argv = splitRedisCommand(tab.command);
      } catch (error) {
        get().toast('warning', 'The command was not sent.', errorDetail(error));
        return;
      }
      patchTab(set, id, 'redis-console', { running: true, command: '', entries: [...tab.entries, entry] });
      const finish = (result: Partial<(typeof tab.entries)[number]>, db = tab.db): void =>
        patchTab(set, id, 'redis-console', (current) => ({
          running: false,
          db,
          entries: current.entries.map((item) => (item.id === entry.id ? { ...item, ...result } : item)),
        }));
      try {
        if (!(await get().connect(tab.connectionId))) throw new Error('Not connected.');
        const { value, type, durationMs, db } = await bridge.request<RedisCommandResult>(
          DB_METHODS.redisCommand,
          { connectionId: tab.connectionId, db: tab.db, argv },
        );
        finish({ result: value, type, durationMs }, db);
      } catch (error) {
        finish({ error: errorDetail(error) });
      }
    },

    clearRedisConsole(id) {
      patchTab(set, id, 'redis-console', { entries: [] });
    },
  };
};

/** SCAN may return a key more than once. */
function uniqueKeys(keys: RedisKeyInfo[]): RedisKeyInfo[] {
  return [...new Map(keys.map((item) => [item.key, item])).values()];
}
