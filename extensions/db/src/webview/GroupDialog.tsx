import { GROUP_COLORS, type ConnectionGroup, type ConnectionGroupIcon } from '@lattice/protocol';
import { Button, Icon, IconButton, TextInput, useEscapeKey } from '@lattice/ui/core';
import { useDb } from './store';

export const GROUP_ICONS: Array<{ icon: ConnectionGroupIcon; label: string }> = [
  { icon: 'folder', label: 'Folder' },
  { icon: 'database', label: 'Database' },
  { icon: 'layers', label: 'Keys' },
  { icon: 'table', label: 'Table' },
  { icon: 'key', label: 'Key' },
  { icon: 'terminal', label: 'Terminal' },
  { icon: 'cloud-download', label: 'Remote' },
  { icon: 'cloud-upload', label: 'Cloud' },
  { icon: 'lock', label: 'Private' },
  { icon: 'dot', label: 'Marker' },
  { icon: 'star', label: 'Favourite' },
  { icon: 'globe', label: 'Environment' },
  { icon: 'zap', label: 'Fast' },
  { icon: 'clock', label: 'Scheduled' },
  { icon: 'user', label: 'Owner' },
  { icon: 'tag', label: 'Tagged' },
  { icon: 'calendar', label: 'Period' },
  { icon: 'search', label: 'Search' },
  { icon: 'palette', label: 'Theme' },
  { icon: 'link', label: 'Linked' },
];

/**
 * Create or edit a connection group. Grouping is shared by PostgreSQL and
 * Redis connections: name, icon, colour and a short description.
 */
export function GroupDialog() {
  const dialog = useDb((state) => state.groupDialog);

  useEscapeKey(Boolean(dialog), () => useDb.getState().closeGroupDialog());

  if (!dialog) return null;
  const editing = Boolean(dialog.id);
  const accent = dialog.color;

  const remove = () => {
    if (!dialog.id) return;
    const group: ConnectionGroup = {
      id: dialog.id,
      name: dialog.name,
      icon: dialog.icon,
      color: dialog.color,
      description: dialog.description || undefined,
      parentId: dialog.parentId,
      order: 0,
    };
    void useDb.getState().deleteGroup(group);
  };

  return (
    <div className="db-modal-backdrop">
      <div
        className="db-modal db-group-dialog"
        role="dialog"
        aria-label={editing ? 'Edit group' : 'New group'}
      >
        <div className="db-modal-head">
          <Icon name="folder" size={14} />
          <span>{editing ? 'Edit group' : 'New group'}</span>
          <span className="grow" />
          <IconButton icon="close" label="Close" onClick={() => useDb.getState().closeGroupDialog()} />
        </div>

        <div className="db-modal-body">
          <div className="db-group-preview">
            <span
              className="db-group-icon large"
              style={{
                color: accent,
                borderColor: `color-mix(in srgb, ${accent} 45%, transparent)`,
                background: `color-mix(in srgb, ${accent} 14%, transparent)`,
              }}
            >
              <Icon name={dialog.icon} size={17} />
            </span>
            <div className="db-group-preview-text">
              <div className="db-group-preview-name">{dialog.name.trim() || 'Group name'}</div>
              <div className="lat-faint">
                {dialog.description.trim() || 'PostgreSQL and Redis connections'}
              </div>
            </div>
          </div>

          <div className="db-form-title">Identity</div>

          <label className="db-field">
            <span>Name</span>
            <TextInput
              autoFocus
              value={dialog.name}
              placeholder="e.g. Staging"
              onChange={(event) => useDb.getState().setGroupDialog({ name: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void useDb.getState().saveGroup();
              }}
            />
          </label>

          <label className="db-field">
            <span>Parent group</span>
            <select
              className="lat-select"
              value={dialog.parentId ?? ''}
              title="Nest this group under another one"
              onChange={(event) =>
                useDb.getState().setGroupDialog({ parentId: event.target.value || undefined })
              }
            >
              <option value="">Top level</option>
              {useDb
                .getState()
                .groups.filter((group) => group.id !== dialog.id)
                .map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
            </select>
          </label>

          <div className="db-form-title">Appearance</div>

          <div className="db-field">
            <span>Icon</span>
            <div className="db-icon-grid">
              {GROUP_ICONS.map((item) => (
                <button
                  key={item.icon}
                  type="button"
                  className={dialog.icon === item.icon ? 'on' : ''}
                  style={
                    dialog.icon === item.icon
                      ? {
                          color: dialog.color,
                          borderColor: `color-mix(in srgb, ${dialog.color} 50%, transparent)`,
                          background: `color-mix(in srgb, ${dialog.color} 14%, transparent)`,
                        }
                      : undefined
                  }
                  title={item.label}
                  aria-pressed={dialog.icon === item.icon}
                  aria-label={item.label}
                  onClick={() => useDb.getState().setGroupDialog({ icon: item.icon })}
                >
                  <Icon name={item.icon} size={14} />
                </button>
              ))}
            </div>
          </div>

          <div className="db-field">
            <span>Colour</span>
            <div className="db-color-row">
              <input
                type="color"
                className="db-color-input"
                value={dialog.color || '#5b9df9'}
                title="Pick any colour"
                onChange={(event) => useDb.getState().setGroupDialog({ color: event.target.value })}
              />
              <div className="db-swatch-grid">
                {GROUP_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={dialog.color === color ? 'on' : ''}
                    style={{ background: color, color }}
                    title={color}
                    aria-label={`Colour ${color}`}
                    aria-pressed={dialog.color === color}
                    onClick={() => useDb.getState().setGroupDialog({ color })}
                  />
                ))}
              </div>
            </div>
          </div>

          <label className="db-field">
            <span>Description (optional)</span>
            <TextInput
              value={dialog.description}
              placeholder="Shown under the group name in the sidebar"
              onChange={(event) => useDb.getState().setGroupDialog({ description: event.target.value })}
            />
          </label>

          {dialog.error && (
            <div className="db-field-error">
              <Icon name="error" size={12} /> {dialog.error}
            </div>
          )}
        </div>

        <div className="db-modal-footer">
          {editing && (
            <Button
              variant="danger"
              icon="trash"
              onClick={remove}
              title="Delete this group; its connections move to Ungrouped"
            >
              Delete
            </Button>
          )}
          <span className="grow" />
          <Button onClick={() => useDb.getState().closeGroupDialog()}>Cancel</Button>
          <Button variant="primary" icon="check" onClick={() => void useDb.getState().saveGroup()}>
            {editing ? 'Save group' : 'Create group'}
          </Button>
        </div>
      </div>
    </div>
  );
}
