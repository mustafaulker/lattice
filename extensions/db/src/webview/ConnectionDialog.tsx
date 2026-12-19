import { useState, type ReactNode } from 'react';
import {
  DB_KIND_LIST,
  DB_KINDS,
  DB_METHODS,
  GROUP_COLORS,
  parseAddress,
  type ConnectionProfile,
  type DbKind,
  type PgSslMode,
} from '@lattice/protocol';
import {
  bridge,
  Button,
  Checkbox,
  errorDetail,
  Icon,
  IconButton,
  TextInput,
  useEscapeKey,
} from '@lattice/ui/core';
import { GROUP_ICONS } from './GroupDialog';
import { KIND_ICONS, KindIcon } from './KindIcon';
import { useDb } from './store';

/** What each encryption mode means, in words the server documentation does not use. */
const ENCRYPTION: { mode: PgSslMode; label: string; hint: string; kinds: DbKind[] }[] = [
  {
    mode: 'disable',
    label: 'Off',
    hint: 'Traffic and password travel unencrypted. Fine on this computer, not across a network.',
    kinds: ['postgres', 'redis'],
  },
  {
    mode: 'prefer',
    label: 'When available',
    hint: 'Encrypts if the server offers it, and continues without encryption if not.',
    kinds: ['postgres'],
  },
  {
    mode: 'require',
    label: 'Always',
    hint: 'Encrypts, but does not check that the server is the right one.',
    kinds: ['postgres', 'redis'],
  },
  {
    mode: 'verify-full',
    label: 'Always, and check the server',
    hint: 'Encrypts and checks the certificate and host name. The safest choice.',
    kinds: ['postgres', 'redis'],
  },
];

type Errors = Partial<Record<'host' | 'port' | 'file' | 'user', string>>;

function validate(profile: ConnectionProfile): Errors {
  if (DB_KINDS[profile.kind].port === undefined)
    return profile.file?.trim() ? {} : { file: 'Choose a file.' };
  return {
    ...(!profile.host.trim() && { host: 'Enter a host name or address.' }),
    ...(!(profile.port >= 1 && profile.port <= 65_535) && { port: '1–65535' }),
    ...(profile.kind === 'postgres' && !profile.user?.trim() && { user: 'Enter a user.' }),
  };
}

/** The name a connection gets when the user leaves the field empty. */
function suggestName({ kind, host, database, file, redisDatabase }: ConnectionProfile): string {
  if (kind === 'sqlite') return file?.split(/[\\/]/).pop() || 'SQLite';
  const place = host.trim() || DB_KINDS[kind].label;
  if (kind === 'redis') return redisDatabase ? `${place} · db${redisDatabase}` : place;
  return database?.trim() ? `${database.trim()} · ${place}` : place;
}

export function ConnectionDialog() {
  const dialog = useDb((state) => state.dialog);
  const saving = useDb((state) => state.saving);
  const groups = useDb((state) => state.groups);
  const workspace = useDb((state) => state.workspace);
  const [address, setAddress] = useState('');
  const [addressError, setAddressError] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [iconsOpen, setIconsOpen] = useState(false);

  const close = () => void useDb.getState().closeDialog();
  useEscapeKey(Boolean(dialog), close);
  if (!dialog) return null;

  const { profile, password, hasPassword, editing, test, testing } = dialog;
  const isFile = DB_KINDS[profile.kind].port === undefined;
  const isProject = profile.scope === 'workspace';
  const errors = showErrors ? validate(profile) : {};
  const encryption = ENCRYPTION.filter(({ kinds }) => kinds.includes(profile.kind));
  const currentMode = encryption.find(({ mode }) => mode === (profile.ssl ?? 'disable')) ?? encryption[0];

  const store = useDb.getState;
  const update = (patch: Partial<ConnectionProfile>) =>
    store().setDialog({ profile: { ...profile, ...patch } });

  const setKind = (kind: DbKind) => {
    const { port, user, database } = DB_KINDS[kind];
    if (kind === profile.kind) return;
    const isDefaultPort = profile.port === (DB_KINDS[profile.kind].port ?? 0);
    update({
      kind,
      host: profile.host || 'localhost',
      port: isDefaultPort || !profile.port ? (port ?? 0) : profile.port,
      // What was typed stays; only empty fields get the usual value.
      user: kind === 'redis' ? undefined : profile.user || user,
      database: kind === 'redis' ? undefined : profile.database || database,
      ssl: kind === 'redis' && profile.ssl === 'prefer' ? 'disable' : profile.ssl,
    });
  };

  const readAddress = (text: string): boolean => {
    const parsed = parseAddress(text);
    if (!parsed) return false;
    const { password: typed, ...fields } = parsed;
    store().setDialog({
      profile: { ...profile, ...fields, ssl: fields.ssl ?? profile.ssl },
      ...(typed !== undefined && { password: typed }),
    });
    setAddress('');
    setAddressError(false);
    return true;
  };

  const chooseFile = async (
    title: string,
    filters: Record<string, string[]>,
    field: 'file' | 'sslCaPath',
  ) => {
    try {
      const path = await bridge.request<string | null>(DB_METHODS.pickFile, { title, filters });
      const current = store().dialog;
      if (path && current) store().setDialog({ profile: { ...current.profile, [field]: path } });
    } catch (error) {
      store().toast('error', 'Could not open the file dialog.', errorDetail(error));
    }
  };

  /** Runs an action only with a complete form, and names the connection if the user did not. */
  const submit = (action: () => Promise<void>) => {
    setShowErrors(true);
    if (Object.keys(validate(profile)).length > 0) return;
    if (!profile.name.trim()) update({ name: suggestName(profile) });
    void action();
  };

  return (
    <div
      className="db-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <form
        className="db-modal db-connection"
        role="dialog"
        aria-modal="true"
        aria-label={editing ? 'Edit connection' : 'New connection'}
        onSubmit={(event) => {
          event.preventDefault();
          submit(() => store().saveDialog(true));
        }}
      >
        <div className="db-modal-head">
          <KindIcon kind={profile.kind} size={15} />
          <span>{editing ? 'Edit connection' : 'New connection'}</span>
          <span className="grow" />
          <IconButton icon="close" label="Close" size={12} onClick={close} />
        </div>

        <div className="db-modal-body">
          <div className="db-kinds" role="radiogroup" aria-label="Database">
            {DB_KIND_LIST.map((kind) => (
              <button
                type="button"
                key={kind}
                role="radio"
                aria-checked={profile.kind === kind}
                className={`db-kind ${profile.kind === kind ? 'on' : ''}`}
                data-kind={kind}
                onClick={() => setKind(kind)}
              >
                <KindIcon kind={kind} size={18} />
                <span>{DB_KINDS[kind].label}</span>
              </button>
            ))}
          </div>

          {!isFile && (
            <Field
              label="Address"
              hint={
                addressError
                  ? 'This address cannot be read. Check it, or fill in the fields below.'
                  : 'Paste a connection address to fill in the fields below.'
              }
              error={addressError}
            >
              <TextInput
                value={address}
                spellCheck={false}
                autoComplete="off"
                placeholder={
                  profile.kind === 'redis'
                    ? 'redis://user:password@host:6379/0'
                    : 'postgres://user:password@host:5432/database'
                }
                onChange={(event) => {
                  setAddressError(false);
                  setAddress(event.target.value);
                }}
                onPaste={(event) => {
                  const text = event.clipboardData.getData('text');
                  if (readAddress(text)) event.preventDefault();
                }}
                onBlur={() => setAddressError(address.trim() !== '' && !readAddress(address))}
              />
            </Field>
          )}

          {isFile ? (
            <Section title="Database file">
              <Field
                label="File"
                hint="The file stays where it is. A missing file is never created."
                error={errors.file}
              >
                <div className="db-input-button">
                  <TextInput
                    value={profile.file ?? ''}
                    spellCheck={false}
                    placeholder="/path/to/data.sqlite"
                    onChange={(event) => update({ file: event.target.value })}
                  />
                  <Button
                    variant="secondary"
                    icon="folder-open"
                    onClick={() =>
                      void chooseFile(
                        'Choose a SQLite database',
                        { 'SQLite databases': ['db', 'sqlite', 'sqlite3', 'db3'], 'All files': ['*'] },
                        'file',
                      )
                    }
                  >
                    Browse
                  </Button>
                </div>
              </Field>
            </Section>
          ) : (
            <>
              <Section title="Server">
                <div className="db-field-row">
                  <Field label="Host" error={errors.host} grow>
                    <TextInput
                      value={profile.host}
                      spellCheck={false}
                      placeholder="localhost"
                      onChange={(event) => update({ host: event.target.value })}
                      onPaste={(event) => {
                        if (readAddress(event.clipboardData.getData('text'))) event.preventDefault();
                      }}
                    />
                  </Field>
                  <Field label="Port" error={errors.port} width={96}>
                    <TextInput
                      inputMode="numeric"
                      value={profile.port ? String(profile.port) : ''}
                      onChange={(event) => update({ port: Number(event.target.value.replace(/\D/g, '')) })}
                    />
                  </Field>
                  {profile.kind === 'redis' ? (
                    <Field label="Database" width={96}>
                      <TextInput
                        inputMode="numeric"
                        value={String(profile.redisDatabase ?? 0)}
                        onChange={(event) =>
                          update({ redisDatabase: Number(event.target.value.replace(/\D/g, '')) })
                        }
                      />
                    </Field>
                  ) : (
                    <Field label="Database" width={170}>
                      <TextInput
                        value={profile.database ?? ''}
                        spellCheck={false}
                        placeholder="postgres"
                        onChange={(event) => update({ database: event.target.value })}
                      />
                    </Field>
                  )}
                </div>
              </Section>

              <Section title="Sign in">
                <div className="db-field-row">
                  <Field label="User" error={errors.user} grow>
                    <TextInput
                      value={profile.user ?? ''}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder={profile.kind === 'redis' ? 'default' : 'postgres'}
                      onChange={(event) => update({ user: event.target.value })}
                    />
                  </Field>
                  <Field label="Password" grow>
                    <div className="db-input-button">
                      <TextInput
                        type={showPassword ? 'text' : 'password'}
                        value={password}
                        autoComplete="new-password"
                        placeholder={hasPassword ? '•••••••• (saved)' : ''}
                        onChange={(event) => store().setDialog({ password: event.target.value })}
                      />
                      <IconButton
                        icon="eye"
                        label={showPassword ? 'Hide the password' : 'Show the password'}
                        active={showPassword}
                        onClick={() => setShowPassword((shown) => !shown)}
                      />
                    </div>
                  </Field>
                </div>
                <div className="db-field-hint">
                  <Icon name="lock" size={11} />
                  {hasPassword
                    ? 'A password is saved in the system keychain. Leave the field empty to keep it.'
                    : 'The password is kept in the system keychain, never in settings or files.'}
                  {hasPassword && (
                    <button
                      type="button"
                      className="lat-link"
                      onClick={() => void store().forgetPassword(profile.id)}
                    >
                      Forget it
                    </button>
                  )}
                </div>
              </Section>
            </>
          )}

          <Section title="Safety">
            {!isFile && currentMode && (
              <Field label="Encryption" hint={currentMode.hint}>
                <select
                  className="lat-select"
                  value={currentMode.mode}
                  onChange={(event) => update({ ssl: event.target.value as PgSslMode })}
                >
                  {encryption.map(({ mode, label }) => (
                    <option key={mode} value={mode}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {!isFile && (profile.ssl === 'require' || profile.ssl === 'verify-full') && (
              <Field label="CA certificate" hint="Only for servers with a certificate of their own.">
                <div className="db-input-button">
                  <TextInput
                    value={profile.sslCaPath ?? ''}
                    spellCheck={false}
                    placeholder="Use the certificates of this computer"
                    onChange={(event) => update({ sslCaPath: event.target.value || undefined })}
                  />
                  <Button
                    variant="secondary"
                    icon="folder-open"
                    onClick={() =>
                      void chooseFile(
                        'Choose a CA certificate',
                        { Certificates: ['pem', 'crt', 'cer'], 'All files': ['*'] },
                        'sslCaPath',
                      )
                    }
                  >
                    Browse
                  </Button>
                </div>
              </Field>
            )}
            <label className="db-switch-row">
              <Checkbox
                checked={!!profile.readOnly}
                onChange={(readOnly) => update({ readOnly: readOnly || undefined })}
                label="Read-only"
              />
              <span>
                Read-only
                <small>Blocks every change from this window. Good for production.</small>
              </span>
            </label>
          </Section>

          <Section title="In the sidebar">
            <div className="db-field-row">
              <Field label="Name" grow group>
                <div className="db-input-button before">
                  <button
                    type="button"
                    className="db-icon-button"
                    aria-label="Choose an icon"
                    aria-expanded={iconsOpen}
                    style={profile.color ? { color: profile.color } : undefined}
                    onClick={() => setIconsOpen((open) => !open)}
                  >
                    <Icon name={profile.icon ?? KIND_ICONS[profile.kind]} size={14} />
                  </button>
                  <TextInput
                    aria-label="Name"
                    value={profile.name}
                    placeholder={suggestName(profile)}
                    onChange={(event) => update({ name: event.target.value })}
                  />
                </div>
              </Field>
              {!isProject && (
                <Field label="Group" width={210}>
                  <div className="db-input-button">
                    <select
                      className="lat-select"
                      value={profile.groupId ?? ''}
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
                      onClick={() => store().openGroupDialog(undefined, true)}
                    />
                  </div>
                </Field>
              )}
            </div>
            {iconsOpen && (
              <div className="db-icon-grid" role="group" aria-label="Icon">
                {GROUP_ICONS.map((item) => (
                  <button
                    key={item.icon}
                    type="button"
                    className={profile.icon === item.icon ? 'on' : ''}
                    title={item.label}
                    aria-label={item.label}
                    aria-pressed={profile.icon === item.icon}
                    onClick={() => update({ icon: profile.icon === item.icon ? undefined : item.icon })}
                  >
                    <Icon name={item.icon} size={14} />
                  </button>
                ))}
              </div>
            )}
            <div className="db-field-row">
              <Field label="Colour" grow group>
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
                      aria-label={`Colour ${color}`}
                      aria-pressed={profile.color === color}
                      onClick={() => update({ color })}
                    />
                  ))}
                </div>
              </Field>
              <Field label="Show in" width={210} group>
                <div className="lat-segmented fill" role="group">
                  <button
                    type="button"
                    className={isProject ? '' : 'on'}
                    aria-pressed={!isProject}
                    onClick={() => update({ scope: 'global' })}
                  >
                    All projects
                  </button>
                  <button
                    type="button"
                    className={isProject ? 'on' : ''}
                    aria-pressed={isProject}
                    disabled={!workspace}
                    title={workspace ? `Only in ${workspace}` : 'Open a folder first'}
                    onClick={() => update({ scope: 'workspace', groupId: undefined })}
                  >
                    This project
                  </button>
                </div>
              </Field>
            </div>
          </Section>
        </div>

        {test && (
          <div className={`db-test-result ${test.ok ? 'ok' : 'err'}`} role="status" aria-live="polite">
            <Icon name={test.ok ? 'success' : 'error'} size={14} />
            <span className="db-test-message">
              {test.ok ? `Connected to ${test.serverVersion || DB_KINDS[profile.kind].label}.` : test.message}
            </span>
            {test.ok && test.latencyMs !== undefined && (
              <span className="db-test-latency">{test.latencyMs} ms</span>
            )}
          </div>
        )}

        <div className="db-modal-footer">
          <Button
            variant="secondary"
            icon={testing ? undefined : 'zap'}
            onClick={() => submit(() => store().testDialog())}
            disabled={testing}
          >
            {testing && <span className="lat-spinner small" />}
            {testing ? 'Testing…' : 'Test'}
          </Button>
          <span className="grow" />
          <Button onClick={close}>Cancel</Button>
          <Button onClick={() => submit(() => store().saveDialog(false))} disabled={saving}>
            Save
          </Button>
          <button type="submit" className="lat-btn primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save & Connect'}
          </button>
        </div>
      </form>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="db-form-section">
      <h3>{title}</h3>
      <div>{children}</div>
    </section>
  );
}

/** A labelled input with help below it; an error text takes the place of the help. */
function Field({
  label,
  hint,
  error,
  grow,
  width,
  group,
  children,
}: {
  label: string;
  hint?: string;
  error?: string | boolean;
  grow?: boolean;
  width?: number;
  /** Holds several controls; a click on the label must not press the first one. */
  group?: boolean;
  children: ReactNode;
}) {
  const Box = group ? 'div' : 'label';
  const help = typeof error === 'string' ? error : hint;
  return (
    <Box
      className={`db-field ${grow ? 'grow' : ''} ${error ? 'invalid' : ''}`}
      style={width ? { width } : undefined}
    >
      <span>{label}</span>
      {children}
      {help && <small role={error ? 'alert' : undefined}>{help}</small>}
    </Box>
  );
}
