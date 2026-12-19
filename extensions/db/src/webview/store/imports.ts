import type { ImportResultSummary, ImportSource } from '@lattice/protocol';
import { DB_METHODS } from '@lattice/protocol';
import { bridge, errorDetail } from '@lattice/ui/core';
import { plural, type Slice } from './core';

type Keys =
  | 'importing'
  | 'openImport'
  | 'closeImport'
  | 'readImport'
  | 'toggleImport'
  | 'setImportScope'
  | 'applyImport';

export const importSlice: Slice<Keys> = (set, get) => {
  /** Adds sources to the list and ticks what is new. */
  const add = (sources: ImportSource[]): void =>
    set(({ importing }) => {
      if (!importing) return {};
      const fresh = sources.flatMap((source) => source.entries).filter((entry) => !entry.exists);
      return {
        importing: {
          ...importing,
          loading: false,
          sources: [...importing.sources, ...sources],
          selected: [...importing.selected, ...fresh.map((entry) => entry.key)],
        },
      };
    });

  const read = async (method: string, params?: unknown): Promise<boolean> => {
    set(({ importing }) => (importing ? { importing: { ...importing, loading: true } } : {}));
    try {
      const sources = await bridge.request<ImportSource[] | null>(method, params);
      add(sources ?? []);
      // Null means the user closed the file dialog.
      if (sources?.length === 0 && method !== DB_METHODS.importScan) {
        get().toast('warning', 'No connection found there.');
      }
      return !!sources?.length;
    } catch (error) {
      add([]);
      get().toast('error', 'Could not read the connections.', errorDetail(error));
      return false;
    }
  };

  return {
    importing: null,

    async openImport() {
      if (get().importing) return;
      set({ importing: { sources: [], selected: [], loading: true, scope: 'global' } });
      await read(DB_METHODS.importScan);
    },

    closeImport() {
      set({ importing: null });
    },

    readImport(from, text) {
      return from === 'files' ? read(DB_METHODS.importFiles) : read(DB_METHODS.importText, { text });
    },

    toggleImport(selected) {
      set(({ importing }) => (importing ? { importing: { ...importing, selected } } : {}));
    },

    setImportScope(scope) {
      set(({ importing }) => (importing ? { importing: { ...importing, scope } } : {}));
    },

    async applyImport() {
      const { importing } = get();
      if (!importing) return;
      try {
        const result = await bridge.request<ImportResultSummary>(DB_METHODS.importApply, {
          keys: importing.selected,
          scope: importing.scope,
        });
        get().setGroups(result.groups);
        get().setConnections(result.connections);
        set({ importing: null });
        const { imported, withoutPassword, failed } = result;
        if (imported > 0) {
          get().toast(
            'success',
            `Imported ${plural(imported, 'connection')}.`,
            withoutPassword > 0
              ? `${withoutPassword} without a password. Edit the connection to add it.`
              : undefined,
          );
        }
        if (failed.length > 0) {
          get().toast(
            'error',
            `${plural(failed.length, 'connection')} could not be saved.`,
            failed.map((item) => `${item.name}: ${item.reason}`).join('\n'),
          );
        }
      } catch (error) {
        get().toast('error', 'Could not import the connections.', errorDetail(error));
      }
    },
  };
};
