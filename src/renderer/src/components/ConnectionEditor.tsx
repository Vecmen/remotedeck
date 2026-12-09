import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, FolderOpen, Info, KeyRound, ShieldCheck, Trash2 } from 'lucide-react'
import { Modal } from './Modal'
import { useApp } from '../store'
import { errorText, refreshConnections, saveConnection } from '../actions'
import type { Connection, NewConnection, RemoteOs, SshAuthMethod } from '@shared/types'

function blankConnection(defaults: { username: string; keyPath: string }): NewConnection {
  return {
    name: '',
    group: '',
    host: '',
    remoteOs: 'auto',
    tags: [],
    notes: '',
    favorite: false,
    vnc: {
      enabled: true,
      port: 5900,
      tunnelOverSsh: true,
      viewOnly: false,
      quality: 6,
      compression: 2,
      scaling: 'fit',
      resizeSession: false,
      shared: true,
      username: ''
    },
    ssh: {
      enabled: true,
      port: 22,
      username: defaults.username,
      authMethod: defaults.keyPath ? 'key' : 'agent',
      privateKeyPath: defaults.keyPath,
      keepaliveInterval: 30,
      initialPath: ''
    }
  }
}

function toInput(connection: Connection): NewConnection {
  const { id, createdAt, updatedAt, lastConnectedAt, secrets, ...rest } = connection
  void id
  void createdAt
  void updatedAt
  void lastConnectedAt
  void secrets
  return rest
}

export function ConnectionEditor() {
  const editorId = useApp((s) => s.editorConnectionId)
  const closeEditor = useApp((s) => s.closeEditor)
  const connections = useApp((s) => s.connections)
  const prefs = useApp((s) => s.prefs)
  const encryptionAvailable = useApp((s) => s.encryptionAvailable)
  const toast = useApp((s) => s.toast)

  const existing = useMemo(
    () => (editorId ? connections.find((c) => c.id === editorId) : undefined),
    [editorId, connections]
  )

  const [form, setForm] = useState<NewConnection>(() =>
    blankConnection({
      username: prefs?.defaultSshUsername ?? '',
      keyPath: prefs?.defaultPrivateKeyPath ?? ''
    })
  )
  const [vncPassword, setVncPassword] = useState('')
  const [sshPassword, setSshPassword] = useState('')
  const [sshPassphrase, setSshPassphrase] = useState('')
  const [saving, setSaving] = useState(false)
  const [tagsText, setTagsText] = useState('')

  useEffect(() => {
    if (editorId === undefined) return
    if (existing) {
      setForm(toInput(existing))
      setTagsText(existing.tags.join(', '))
    } else {
      setForm(
        blankConnection({
          username: prefs?.defaultSshUsername ?? '',
          keyPath: prefs?.defaultPrivateKeyPath ?? ''
        })
      )
      setTagsText('')
    }
    setVncPassword('')
    setSshPassword('')
    setSshPassphrase('')
  }, [editorId, existing, prefs])

  if (editorId === undefined) return null

  const patch = (p: Partial<NewConnection>): void => setForm((f) => ({ ...f, ...p }))
  const patchVnc = (p: Partial<NewConnection['vnc']>): void =>
    setForm((f) => ({ ...f, vnc: { ...f.vnc, ...p } }))
  const patchSsh = (p: Partial<NewConnection['ssh']>): void =>
    setForm((f) => ({ ...f, ssh: { ...f.ssh, ...p } }))

  const validationError = (): string | null => {
    if (!form.name.trim()) return 'Give the connection a name.'
    if (!form.host.trim()) return 'Enter a hostname or IP address.'
    if (!form.vnc.enabled && !form.ssh.enabled) return 'Enable VNC, SSH, or both.'
    if (form.ssh.enabled && !form.ssh.username.trim()) return 'Enter the SSH username.'
    if (form.vnc.enabled && form.vnc.tunnelOverSsh && !form.ssh.enabled) {
      return 'Tunnelling VNC over SSH needs SSH enabled.'
    }
    if (form.ssh.enabled && form.ssh.authMethod === 'key' && !form.ssh.privateKeyPath.trim()) {
      return 'Choose a private key file, or switch to agent or password authentication.'
    }
    if (
      form.ssh.enabled &&
      form.ssh.authMethod === 'password' &&
      !sshPassword &&
      !existing?.secrets.sshPassword
    ) {
      return 'Enter the SSH password, or switch to agent or key authentication.'
    }
    return null
  }

  const save = async (): Promise<void> => {
    const problem = validationError()
    if (problem) {
      toast('error', problem)
      return
    }
    setSaving(true)
    try {
      const tags = tagsText
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)

      const saved = await saveConnection(editorId ?? null, {
        ...form,
        name: form.name.trim(),
        host: form.host.trim(),
        group: form.group.trim(),
        tags,
        ssh: { ...form.ssh, username: form.ssh.username.trim() }
      })

      // Secrets go through their own channel so they never sit in the record.
      if (vncPassword) await window.rd.secrets.set(saved.id, 'vncPassword', vncPassword)
      if (sshPassword) await window.rd.secrets.set(saved.id, 'sshPassword', sshPassword)
      if (sshPassphrase) await window.rd.secrets.set(saved.id, 'sshPassphrase', sshPassphrase)
      await refreshConnections()

      toast('success', `Saved "${saved.name}".`)
      closeEditor()
    } catch (err) {
      toast('error', errorText(err))
    } finally {
      setSaving(false)
    }
  }

  const clearSecret = async (kind: 'vncPassword' | 'sshPassword' | 'sshPassphrase') => {
    if (!editorId) return
    try {
      await window.rd.secrets.clear(editorId, kind)
      await refreshConnections()
      toast('success', 'Saved credential removed.')
    } catch (err) {
      toast('error', errorText(err))
    }
  }

  const pickKey = async (): Promise<void> => {
    const path = await window.rd.dialogs.pickKey()
    if (path) patchSsh({ privateKeyPath: path, authMethod: 'key' })
  }

  return (
    <Modal
      title={existing ? `Edit ${existing.name}` : 'New connection'}
      onClose={closeEditor}
      footer={
        <>
          {existing ? (
            <span className="left" style={{ fontSize: 11, color: 'var(--text-faint)' }}>
              Last connected:{' '}
              {existing.lastConnectedAt
                ? new Date(existing.lastConnectedAt).toLocaleString()
                : 'never'}
            </span>
          ) : null}
          <button className="btn" onClick={closeEditor}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void save()} disabled={saving}>
            {saving ? 'Saving…' : existing ? 'Save changes' : 'Create connection'}
          </button>
        </>
      }
    >
      {!encryptionAvailable ? (
        <div className="notice warn" style={{ marginBottom: 14 }}>
          <span className="ic">
            <AlertTriangle size={15} />
          </span>
          <span>
            Windows credential encryption is unavailable, so passwords cannot be saved. Use SSH
            agent or key authentication instead.
          </span>
        </div>
      ) : null}

      <div className="section">
        <h3>Host</h3>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="ce-name">Name</label>
            <input
              id="ce-name"
              type="text"
              value={form.name}
              placeholder="workshop-pi"
              onChange={(e) => patch({ name: e.target.value })}
              autoFocus
            />
          </div>
          <div className="field">
            <label htmlFor="ce-group">Group</label>
            <input
              id="ce-group"
              type="text"
              value={form.group}
              placeholder="Lab"
              onChange={(e) => patch({ group: e.target.value })}
            />
          </div>
          <div className="field span2">
            <label htmlFor="ce-host">Address</label>
            <input
              id="ce-host"
              type="text"
              value={form.host}
              placeholder="pi.tail1234.ts.net or 100.x.y.z"
              onChange={(e) => patch({ host: e.target.value })}
              style={{ fontFamily: 'var(--mono)' }}
            />
            <span className="hint">
              A Tailscale MagicDNS name is best — it keeps working when the node's IP changes.
            </span>
          </div>
          <div className="field">
            <label htmlFor="ce-os">Remote OS</label>
            <select
              id="ce-os"
              value={form.remoteOs}
              onChange={(e) => patch({ remoteOs: e.target.value as RemoteOs })}
            >
              <option value="auto">Detect automatically</option>
              <option value="linux">Linux / X11</option>
              <option value="windows">Windows</option>
              <option value="macos">macOS</option>
            </select>
            <span className="hint">Decides how displays and screenshots are probed.</span>
          </div>
          <div className="field">
            <label htmlFor="ce-tags">Tags</label>
            <input
              id="ce-tags"
              type="text"
              value={tagsText}
              placeholder="headless, build-server"
              onChange={(e) => setTagsText(e.target.value)}
            />
          </div>
          <div className="field span2">
            <label htmlFor="ce-notes">Notes</label>
            <textarea
              id="ce-notes"
              value={form.notes}
              onChange={(e) => patch({ notes: e.target.value })}
              placeholder="Anything worth remembering about this host."
            />
          </div>
          <label className="checkbox span2">
            <input
              type="checkbox"
              checked={form.favorite}
              onChange={(e) => patch({ favorite: e.target.checked })}
            />
            <span className="label-text">Pin to favourites</span>
          </label>
        </div>
      </div>

      <div className="section">
        <h3>SSH</h3>
        <label className="checkbox" style={{ marginBottom: 12 }}>
          <input
            type="checkbox"
            checked={form.ssh.enabled}
            onChange={(e) => patchSsh({ enabled: e.target.checked })}
          />
          <span>
            <span className="label-text">Enable SSH</span>
            <span className="sub">
              Carries the shell, file transfers, display detection and the VNC tunnel.
            </span>
          </span>
        </label>

        {form.ssh.enabled ? (
          <div className="form-grid">
            <div className="field">
              <label htmlFor="ce-ssh-user">Username</label>
              <input
                id="ce-ssh-user"
                type="text"
                value={form.ssh.username}
                onChange={(e) => patchSsh({ username: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="ce-ssh-port">Port</label>
              <input
                id="ce-ssh-port"
                type="number"
                min={1}
                max={65535}
                value={form.ssh.port}
                onChange={(e) => patchSsh({ port: Number(e.target.value) || 22 })}
              />
            </div>
            <div className="field span2">
              <label htmlFor="ce-ssh-auth">Authentication</label>
              <select
                id="ce-ssh-auth"
                value={form.ssh.authMethod}
                onChange={(e) => patchSsh({ authMethod: e.target.value as SshAuthMethod })}
              >
                <option value="agent">SSH agent (recommended)</option>
                <option value="key">Private key file</option>
                <option value="password">Password</option>
              </select>
            </div>

            {form.ssh.authMethod === 'key' ? (
              <>
                <div className="field span2">
                  <label htmlFor="ce-key">Private key file</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      id="ce-key"
                      type="text"
                      value={form.ssh.privateKeyPath}
                      placeholder="C:\Users\you\.ssh\id_ed25519"
                      onChange={(e) => patchSsh({ privateKeyPath: e.target.value })}
                      style={{ fontFamily: 'var(--mono)', fontSize: 12 }}
                    />
                    <button className="btn" onClick={() => void pickKey()}>
                      <FolderOpen size={14} /> Browse
                    </button>
                  </div>
                  <span className="hint">
                    OpenSSH format. PuTTY .ppk files must be converted first.
                  </span>
                </div>
                <div className="field span2">
                  <label htmlFor="ce-passphrase">Key passphrase</label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      id="ce-passphrase"
                      type="password"
                      value={sshPassphrase}
                      placeholder={
                        existing?.secrets.sshPassphrase
                          ? 'Saved — type to replace'
                          : 'Leave blank if the key has none'
                      }
                      onChange={(e) => setSshPassphrase(e.target.value)}
                      disabled={!encryptionAvailable}
                    />
                    {existing?.secrets.sshPassphrase ? (
                      <button
                        className="btn danger icon"
                        title="Forget saved passphrase"
                        onClick={() => void clearSecret('sshPassphrase')}
                      >
                        <Trash2 size={14} />
                      </button>
                    ) : null}
                  </div>
                </div>
              </>
            ) : null}

            {form.ssh.authMethod === 'password' ? (
              <div className="field span2">
                <label htmlFor="ce-ssh-pass">Password</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    id="ce-ssh-pass"
                    type="password"
                    value={sshPassword}
                    placeholder={
                      existing?.secrets.sshPassword ? 'Saved — type to replace' : 'SSH password'
                    }
                    onChange={(e) => setSshPassword(e.target.value)}
                    disabled={!encryptionAvailable}
                  />
                  {existing?.secrets.sshPassword ? (
                    <button
                      className="btn danger icon"
                      title="Forget saved password"
                      onClick={() => void clearSecret('sshPassword')}
                    >
                      <Trash2 size={14} />
                    </button>
                  ) : null}
                </div>
                <span className="hint">
                  Stored encrypted with your Windows account key. Key authentication is safer.
                </span>
              </div>
            ) : null}

            <div className="field">
              <label htmlFor="ce-keepalive">Keepalive (seconds)</label>
              <input
                id="ce-keepalive"
                type="number"
                min={0}
                max={600}
                value={form.ssh.keepaliveInterval}
                onChange={(e) => patchSsh({ keepaliveInterval: Number(e.target.value) || 0 })}
              />
              <span className="hint">0 disables. 30 suits sleepy Tailscale nodes.</span>
            </div>
            <div className="field">
              <label htmlFor="ce-initpath">File manager start directory</label>
              <input
                id="ce-initpath"
                type="text"
                value={form.ssh.initialPath}
                placeholder="(home directory)"
                onChange={(e) => patchSsh({ initialPath: e.target.value })}
                style={{ fontFamily: 'var(--mono)', fontSize: 12 }}
              />
            </div>
          </div>
        ) : null}
      </div>

      <div className="section">
        <h3>VNC</h3>
        <label className="checkbox" style={{ marginBottom: 12 }}>
          <input
            type="checkbox"
            checked={form.vnc.enabled}
            onChange={(e) => patchVnc({ enabled: e.target.checked })}
          />
          <span className="label-text">Enable the remote desktop viewer</span>
        </label>

        {form.vnc.enabled ? (
          <>
            <label className="checkbox" style={{ marginBottom: 12 }}>
              <input
                type="checkbox"
                checked={form.vnc.tunnelOverSsh}
                onChange={(e) => patchVnc({ tunnelOverSsh: e.target.checked })}
              />
              <span>
                <span className="label-text">Tunnel VNC inside SSH (recommended)</span>
                <span className="sub">
                  RFB is unencrypted and its password auth is weak. Tunnelling means the VNC server
                  only needs to listen on the remote host's loopback interface — start TigerVNC with
                  <code style={{ fontFamily: 'var(--mono)' }}> -localhost yes</code>.
                </span>
              </span>
            </label>

            <div className="form-grid">
              <div className="field">
                <label htmlFor="ce-vnc-port">Port</label>
                <input
                  id="ce-vnc-port"
                  type="number"
                  min={1}
                  max={65535}
                  value={form.vnc.port}
                  onChange={(e) => patchVnc({ port: Number(e.target.value) || 5900 })}
                />
                <span className="hint">
                  5900 + display number. Display :1 is port 5901. Detected displays override this.
                </span>
              </div>
              <div className="field">
                <label htmlFor="ce-vnc-pass">VNC password</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    id="ce-vnc-pass"
                    type="password"
                    value={vncPassword}
                    placeholder={
                      existing?.secrets.vncPassword
                        ? 'Saved — type to replace'
                        : 'Prompted on connect if blank'
                    }
                    onChange={(e) => setVncPassword(e.target.value)}
                    disabled={!encryptionAvailable}
                  />
                  {existing?.secrets.vncPassword ? (
                    <button
                      className="btn danger icon"
                      title="Forget saved VNC password"
                      onClick={() => void clearSecret('vncPassword')}
                    >
                      <Trash2 size={14} />
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="field">
                <label htmlFor="ce-vnc-user">VNC username</label>
                <input
                  id="ce-vnc-user"
                  type="text"
                  value={form.vnc.username}
                  placeholder="(only for VeNCrypt / MS-Logon)"
                  onChange={(e) => patchVnc({ username: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="ce-scaling">Scaling</label>
                <select
                  id="ce-scaling"
                  value={form.vnc.scaling}
                  onChange={(e) =>
                    patchVnc({ scaling: e.target.value as NewConnection['vnc']['scaling'] })
                  }
                >
                  <option value="fit">Fit to window</option>
                  <option value="none">Actual size (1:1)</option>
                  <option value="remote">Resize the remote desktop</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="ce-quality">JPEG quality ({form.vnc.quality})</label>
                <input
                  id="ce-quality"
                  type="range"
                  min={0}
                  max={9}
                  value={form.vnc.quality}
                  onChange={(e) => patchVnc({ quality: Number(e.target.value) })}
                />
              </div>
              <div className="field">
                <label htmlFor="ce-compression">Compression ({form.vnc.compression})</label>
                <input
                  id="ce-compression"
                  type="range"
                  min={0}
                  max={9}
                  value={form.vnc.compression}
                  onChange={(e) => patchVnc({ compression: Number(e.target.value) })}
                />
                <span className="hint">Higher costs remote CPU, helps slow links.</span>
              </div>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={form.vnc.shared}
                  onChange={(e) => patchVnc({ shared: e.target.checked })}
                />
                <span>
                  <span className="label-text">Share the session</span>
                  <span className="sub">Leave other connected viewers in place.</span>
                </span>
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={form.vnc.viewOnly}
                  onChange={(e) => patchVnc({ viewOnly: e.target.checked })}
                />
                <span>
                  <span className="label-text">View only</span>
                  <span className="sub">Send no keyboard or mouse input.</span>
                </span>
              </label>
            </div>
          </>
        ) : null}
      </div>

      {existing ? (
        <div className="section">
          <h3>Host key</h3>
          <div className="notice info">
            <span className="ic">
              <ShieldCheck size={15} />
            </span>
            <span>
              The SSH host key is trusted on first connection and pinned after that. If you rebuild
              this machine, delete and re-add the connection to accept its new key — a key change on
              a host you did not rebuild means the connection is being intercepted.
            </span>
          </div>
        </div>
      ) : (
        <div className="notice info" style={{ marginTop: 18 }}>
          <span className="ic">
            <Info size={15} />
          </span>
          <span>
            On Linux, start TigerVNC with{' '}
            <code style={{ fontFamily: 'var(--mono)' }}>vncserver -localhost yes :1</code> for a
            virtual desktop, or <code style={{ fontFamily: 'var(--mono)' }}>x0vncserver</code> to
            share the physical screen. RemoteDeck detects either once SSH is up.
          </span>
        </div>
      )}

      {form.ssh.enabled && form.ssh.authMethod === 'agent' ? (
        <div className="notice info" style={{ marginTop: 14 }}>
          <span className="ic">
            <KeyRound size={15} />
          </span>
          <span>
            Agent authentication uses the Windows OpenSSH Authentication Agent. If it is not
            running, start it with{' '}
            <code style={{ fontFamily: 'var(--mono)' }}>
              Start-Service ssh-agent
            </code>{' '}
            and add your key with <code style={{ fontFamily: 'var(--mono)' }}>ssh-add</code>.
          </span>
        </div>
      ) : null}
    </Modal>
  )
}
