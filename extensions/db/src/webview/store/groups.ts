import type { ConnectionGroup, ConnectionSummary } from '@lattice/protocol';
import { DB_METHODS, GROUP_COLORS } from '@lattice/protocol';
import { bridge, errorDetail } from '@lattice/ui/core';
import type { Slice } from './core';

type Keys =
  | 'groups'
  | 'groupDialog'
  | 'setGroups'
  | 'openGroupDialog'
  | 'closeGroupDialog'
  | 'setGroupDialog'
  | 'saveGroup'
  | 'deleteGroup'
  | 'reorderGroups'
  | 'moveGroup'
  | 'moveConnection';

interface GroupResult {
  groups: ConnectionGroup[];
  connections?: ConnectionSummary[];
}

export const groupSlice: Slice<Keys> = (set, get) => {
  /** Sends a change and takes over the lists the host answers with. */
  const change = async (method: string, params: unknown, failure: string): Promise<boolean> => {
    try {
      const result = await bridge.request<GroupResult>(method, params);
      set({ groups: result.groups });
      if (result.connections) get().setConnections(result.connections);
      return true;
    } catch (error) {
      get().toast('error', failure, errorDetail(error));
      return false;
    }
  };

  return {
    groups: [],
    groupDialog: null,

    setGroups(groups) {
      set({ groups });
    },

    openGroupDialog(group, assignToConnection, connectionId, parentId) {
      const { groups } = get();
      set({
        groupDialog: {
          id: group?.id,
          name: group?.name ?? '',
          color: group?.color ?? GROUP_COLORS[group ? 0 : groups.length % GROUP_COLORS.length]!,
          icon: group?.icon ?? 'folder',
          description: group?.description ?? '',
          parentId: group ? group.parentId : parentId,
          assignToConnection,
          connectionId,
        },
      });
    },

    closeGroupDialog() {
      set({ groupDialog: null });
    },

    setGroupDialog(patch) {
      set(({ groupDialog }) =>
        groupDialog ? { groupDialog: { ...groupDialog, ...patch, error: undefined } } : {},
      );
    },

    async saveGroup() {
      const draft = get().groupDialog;
      if (!draft) return;
      if (!draft.name.trim()) {
        set({ groupDialog: { ...draft, error: 'Enter a name.' } });
        return;
      }
      try {
        const known = new Set(get().groups.map((group) => group.id));
        const { groups, connections } = await bridge.request<GroupResult>(DB_METHODS.saveGroup, {
          id: draft.id,
          name: draft.name,
          color: draft.color,
          icon: draft.icon,
          description: draft.description,
          parentId: draft.parentId ?? null,
        });
        set({ groups, groupDialog: null });
        if (connections) get().setConnections(connections);
        const created = draft.id ? undefined : groups.find((group) => !known.has(group.id));
        if (!created) return;
        if (draft.connectionId) await get().moveConnection(draft.connectionId, created.id);
        const { dialog } = get();
        if (dialog && draft.assignToConnection) {
          get().setDialog({ profile: { ...dialog.profile, groupId: created.id } });
        }
      } catch (error) {
        set({ groupDialog: { ...draft, error: errorDetail(error) } });
      }
    },

    async deleteGroup(group) {
      const confirmed = await get().confirm(
        `Delete “${group.name}”?`,
        'Its connections are kept and move one level up.',
        'Delete group',
      );
      if (!confirmed) return;
      if (!(await change(DB_METHODS.deleteGroup, { id: group.id }, 'Could not delete the group.'))) return;
      set({ groupDialog: null });
      get().toast('success', `Deleted “${group.name}”.`);
    },

    async reorderGroups(ids) {
      await change(DB_METHODS.reorderGroups, { ids }, 'Could not reorder the groups.');
    },

    async moveGroup(id, parentId) {
      await change(DB_METHODS.moveGroup, { id, parentId }, 'Could not move the group.');
    },

    async moveConnection(id, groupId) {
      await change(DB_METHODS.moveConnection, { id, groupId }, 'Could not move the connection.');
    },
  };
};
