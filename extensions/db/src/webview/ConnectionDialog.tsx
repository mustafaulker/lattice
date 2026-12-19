import { GROUP_COLORS, type ConnectionProfile } from '@lattice/protocol';
import { Button, Checkbox, Icon, IconButton, TextInput, useEscapeKey } from '@lattice/ui/core';
import { useDb } from './store';
import { GROUP_ICONS } from './GroupDialog';

export function ConnectionDialog() {
  const dialog = useDb((state) => state.dialog);
  const busy = useDb((state) => state.saving);
  const groups = useDb((state) => state.groups);
  const workspace = useDb((state) => state.workspace);

  const close = () => void useDb.getState().closeDialog();
  useEscapeKey(Boolean(dialog), close);

  if (!dialog) return null;
  const { profile, password, hasPassword, editing, test, testing } = dialog;
  const isProject = profile.scope === 'workspace';

  const update = (patch: Partial<ConnectionProfile>) =>
    useDb.getState().setDialog({ profile: { ...profile, ...patch } });
  const setKind = (kind: 'postgres' | 'redis') => {
    if (kind === profile.kind) return;
    update({
      kind,
      port: kind === 'redis' ? 6379 : 5432,
      database: kind === 'redis' ? undefined : profile.database || 'postgres',
      user: kind === 'redis' ? undefined : profile.user || 'postgres',
      ssl: 'disable',
      redisDatabase: kind === 'redis' ? 0 : undefined,
    });
  };
  const nameField = (
    <label className="db-field grow">
      <span>Name</span>
      <TextInput value={profile.name} onChange={(event) => update({ name: event.target.value })} />
    </label>
  );

  return (
    <div
      className="db-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="db-modal" role="dialog" aria-modal="true" aria-label="Connection settings">
        <div className="db-modal-head">
          <Icon name={profile.kind === 'redis' ? 'layers' : 'database'} size={15} />
          <span>{editing ? 'Edit Connection' : 'New Connection'}</span>
          <span className="grow" />
          <button
            type="button"
            className="lat-iconbtn"
            title="Close the dialog"
            onClick={close}
            aria-label="Close"
          >
            <Icon name="close" size={12} />
          </button>
        </div>

        <div className="db-modal-body">
          <div className="db-type-switch">
            <button
              type="button"
              className={`kind-postgres ${profile.kind === 'postgres' ? 'on' : ''}`}
              aria-pressed={profile.kind === 'postgres'}
              title="PostgreSQL connection"
              onClick={() => setKind('postgres')}
            >
              <Icon name="database" size={14} /> PostgreSQL
            </button>
            <button
              type="button"
              className={`kind-redis ${profile.kind === 'redis' ? 'on' : ''}`}
              aria-pressed={profile.kind === 'redis'}
              title="Redis connection"
              onClick={() => setKind('redis')}
            >
              <Icon name="layers" size={14} /> Redis
            </button>
          </div>

          <div className="db-form-title">Where it lives</div>

          <div className="db-field">
            <span>Save to</span>
            <div className="db-type-switch" role="group" aria-label="Where this connection is saved">
              <button
                type="button"
                className={isProject ? '' : 'on'}
                aria-pressed={!isProject}
                title="Every window shows this connection"
                onClick={() => update({ scope: 'global' })}
              >
                <Icon name="globe" size={14} /> All projects
              </button>
              <button
                type="button"
                className={isProject ? 'on' : ''}
                aria-pressed={isProject}
                disabled={!workspace}
                title={
                  workspace
                    ? `Only the windows opened on ${workspace} show this connection`
                    : 'Open a folder to keep a connection in a project'
                }
                onClick={() => update({ scope: 'workspace', groupId: undefined })}
              >
                <Icon name="folder" size={14} /> {workspace ? 'This project' : 'This project (no folder)'}
              </button>
            </div>
          </div>

          {isProject ? (
            nameField
          ) : (
            <div className="db-field-row">
              {nameField}
              <label className="db-field grow group-field">
                <span>Group</span>
                <div className="db-group-select">
                  <select
                    className="lat-select"
                    value={profile.groupId ?? ''}
                    title="Group this connection in the sidebar"
                    onChange={(event) => update({ groupId: event.target.value || undefined })}
                  >
                    <option value="">No group</option>
                    {groups.map((group) => (
                      <option key={group.id} value={group.id}>
                        {group.name}
                      </option>
                    ))}
                  </select>
                  <IconButton
                    icon="plus"
                    label="New group"
                    onClick={() => useDb.getState().openGroupDialog(undefined, true)}
                  />
                </div>
              </label>
            </div>
          )}

          <div className="db-form-title">Server</div>

          <div className="db-field-row">
            <label className="db-field grow">
              <span>Host</span>
              <TextInput value={profile.host} onChange={(event) => update({ host: event.target.value })} />
            </label>
            <label className="db-field port">
              <span>Port</span>
              <TextInput
                value={String(profile.port)}
                onChange={(event) => update({ port: Number(event.target.value.replace(/\D/g, '')) || 0 })}
              />
            </label>
          </div>

          {profile.kind === 'postgres' ? (
            <>
              <div className="db-field-row">
                <label className="db-field grow">
                  <span>Database</span>
                  <TextInput
                    value={profile.database ?? ''}
                    onChange={(event) => update({ database: event.target.value })}
                  />
                </label>
                <label className="db-field grow">
                  <span>User</span>
                  <TextInput
                    value={profile.user ?? ''}
                    onChange={(event) => update({ user: event.target.value })}
                  />
                </label>
              </div>
              <div className="db-field-row">
                <label className="db-field grow">
                  <span>SSL mode</span>
                  <select
                    className="lat-select"
                    value={profile.ssl ?? 'disable'}
                    onChange={(event) => update({ ssl: event.target.value as ConnectionProfile['ssl'] })}
                  >
                    <option value="disable">Disable</option>
                    <option value="prefer">Prefer</option>
                    <option value="require">Require</option>
                    <option value="verify-full">Verify full (CA)</option>
                  </select>
                </label>
                {profile.ssl === 'verify-full' && (
                  <label className="db-field grow">
                    <span>CA certificate path</span>
                    <TextInput
                      value={profile.sslCaPath ?? ''}
                      placeholder="/path/to/ca.pem"
                      onChange={(event) => update({ sslCaPath: event.target.value })}
                    />
                  </label>
                )}
              </div>
            </>
          ) : (
            <div className="db-field-row">
              <label className="db-field grow">
                <span>User (ACL, optional)</span>
                <TextInput
                  value={profile.user ?? ''}
                  onChange={(event) => update({ user: event.target.value })}
                />
              </label>
              <label className="db-field port">
                <span>Database index</span>
                <TextInput
                  value={String(profile.redisDatabase ?? 0)}
                  onChange={(event) =>
                    update({ redisDatabase: Number(event.target.value.replace(/\D/g, '')) || 0 })
                  }
                />
              </label>
            </div>
          )}

          <div className="db-form-title">Access</div>

          <label className="db-field">
            <span>Password</span>
            <TextInput
              type="password"
              value={password}
              placeholder={hasPassword ? 'Saved in the system keychain — leave blank to keep' : 'Optional'}
              onChange={(event) => useDb.getState().setDialog({ password: event.target.value })}
            />
          </label>

          <div className="db-form-title">Appearance</div>

          <div className="db-field">
            <span>Icon</span>
            <div className="db-icon-grid">
              {GROUP_ICONS.map((item) => (
                <button
                  key={item.icon}
                  type="button"
                  className={profile.icon === item.icon ? 'on' : ''}
                  title={item.label}
                  aria-pressed={profile.icon === item.icon}
                  aria-label={item.label}
                  onClick={() => update({ icon: profile.icon === item.icon ? undefined : item.icon })}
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
                value={profile.color || '#5b9df9'}
                title="Pick any colour"
                onChange={(event) => update({ color: event.target.value })}
              />
              <div className="db-swatch-grid">
                <button
                  type="button"
                  className={`db-swatch-none ${profile.color ? '' : 'on'}`}
                  title="No colour"
                  aria-label="No colour"
                  aria-pressed={!profile.color}
                  onClick={() => update({ color: undefined })}
                >
                  <Icon name="close" size={9} />
                </button>
                {GROUP_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={profile.color === color ? 'on' : ''}
                    style={{ background: color, color }}
                    title={color}
                    aria-label={`Colour ${color}`}
                    aria-pressed={profile.color === color}
                    onClick={() => update({ color })}
                  />
                ))}
              </div>
            </div>
          </div>

          <div className="db-modal-options">
            <label className="lat-checkline">
              <Checkbox
                checked={!!profile.readOnly}
                onChange={(value) => update({ readOnly: value })}
                label="Read-only"
              />
              <span>Read-only connection</span>
            </label>
            {profile.kind === 'redis' && profile.ssl !== undefined && (
              <label className="lat-checkline">
                <Checkbox
                  checked={profile.ssl !== 'disable'}
                  onChange={(value) => update({ ssl: value ? 'require' : 'disable' })}
                  label="TLS"
                />
                <span>TLS</span>
              </label>
            )}
          </div>

          {test && (
            <div className={`db-test-result ${test.ok ? 'ok' : 'err'}`} role="status" aria-live="polite">
              <Icon name={test.ok ? 'success' : 'error'} size={13} />
              <span className="db-test-message">{test.message}</span>
              {test.latencyMs !== undefined && <span className="db-test-latency">{test.latencyMs} ms</span>}
            </div>
          )}
        </div>

        <div className="db-modal-footer">
          <Button
            variant="secondary"
            icon={testing ? undefined : 'play'}
            title="Check the host, credentials and SSL settings"
            onClick={() => void useDb.getState().testDialog()}
            disabled={testing}
          >
            {testing && <span className="lat-spinner small" />}
            {testing ? 'Testing…' : 'Test Connection'}
          </Button>
          <span className="grow" />
          <Button title="Close without saving" onClick={close}>
            Cancel
          </Button>
          <Button
            title="Save this profile"
            onClick={() => void useDb.getState().saveDialog(false)}
            disabled={busy}
          >
            Save
          </Button>
          <Button
            variant="primary"
            title="Save the profile and connect immediately"
            onClick={() => void useDb.getState().saveDialog(true)}
            disabled={busy}
          >
            {busy ? 'Saving…' : 'Save & Connect'}
          </Button>
        </div>
      </div>
    </div>
  );
}
