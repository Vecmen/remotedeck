import { useEffect, useState } from 'react'
import { AlertTriangle, FolderOpen, ShieldCheck } from 'lucide-react'
import { useApp } from '../store'
import { errorText, refreshPrefs, refreshTailscale } from '../actions'
import type { AppInfo } from '@shared/api'
import type { Preferences, ThemeName } from '@shared/types'
import { UpdatePanel } from './UpdatePanel'
import { LogPanel } from './LogPanel'

export function Settings() {
  const prefs = useApp((s) => s.prefs)
  const tailscale = useApp((s) => s.tailscale)
  const encryptionAvailable = useApp((s) => s.encryptionAvailable)
  const toast = useApp((s) => s.toast)
  const [info, setInfo] = useState<AppInfo | null>(null)

  useEffect(() => {
    void window.rd.app.info().then(setInfo)
    void refreshTailscale()
  }, [])

  if (!prefs) return null

  const patch = async (p: Partial<Preferences>): Promise<void> => {
    try {
      await window.rd.prefs.set(p)
      await refreshPrefs()
    } catch (err) {
      toast('error', errorText(err))
    }
  }

  const pickKey = async (): Promise<void> => {
    const path = await window.rd.dialogs.pickKey()
    if (path) await patch({ defaultPrivateKeyPath: path })
  }

  return (
    <div className="home">
      <h1>Settings</h1>
      <p className="sub">Applies to every connection unless a connection overrides it.</p>

      <div style={{ maxWidth: 680 }}>
        <div className="section">
          <h3>Appearance</h3>
          <div className="field">
            <label htmlFor="st-theme">Theme</label>
            <select
              id="st-theme"
              value={prefs.theme}
              onChange={(e) => void patch({ theme: e.target.value as ThemeName })}
            >
              <option value="system">Follow the system</option>
              <option value="dark">Dark</option>
              <option value="light">Light</option>
              <option value="oled">OLED &mdash; true black</option>
              <option value="matrix">Matrix &mdash; green phosphor</option>
              <option value="amber">Amber &mdash; CRT</option>
              <option value="nord">Nord</option>
              <option value="gruvbox">Gruvbox</option>
              <option value="synthwave">Synthwave</option>
            </select>
          </div>
        </div>

        <div className="section">
          <h3>Connecting</h3>
          <label className="checkbox" style={{ marginBottom: 12 }}>
            <input
              type="checkbox"
              checked={prefs.autoProbeDisplays}
              onChange={(e) => void patch({ autoProbeDisplays: e.target.checked })}
            />
            <span>
              <span className="label-text">Detect displays automatically after SSH connects</span>
              <span className="sub">
                Finds every X display, virtual TigerVNC session and attached monitor, and picks the
                right RFB port for you.
              </span>
            </span>
          </label>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="st-user">Default SSH username</label>
              <input
                id="st-user"
                type="text"
                value={prefs.defaultSshUsername}
                placeholder="(none)"
                onChange={(e) => void patch({ defaultSshUsername: e.target.value })}
              />
              <span className="hint">Prefilled on new and imported connections.</span>
            </div>
            <div className="field">
              <label htmlFor="st-key">Default private key</label>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  id="st-key"
                  type="text"
                  value={prefs.defaultPrivateKeyPath}
                  placeholder="(use the SSH agent)"
                  onChange={(e) => void patch({ defaultPrivateKeyPath: e.target.value })}
                  style={{ fontFamily: 'var(--mono)', fontSize: 12 }}
                />
                <button className="btn" onClick={() => void pickKey()}>
                  <FolderOpen size={14} />
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="section">
          <h3>File transfer</h3>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="st-concurrency">Simultaneous transfers</label>
              <input
                id="st-concurrency"
                type="number"
                min={1}
                max={8}
                value={prefs.maxConcurrentTransfers}
                onChange={(e) =>
                  void patch({ maxConcurrentTransfers: Math.max(1, Number(e.target.value) || 1) })
                }
              />
              <span className="hint">
                Each transfer already uses several parallel SFTP reads; 2 is usually the sweet spot.
              </span>
            </div>
          </div>
        </div>

        <div className="section">
          <h3>Screenshots</h3>
          <div className="field">
            <label htmlFor="st-shotdir">Folder</label>
            <div style={{ display: 'flex', gap: 6 }}>
              <input
                id="st-shotdir"
                type="text"
                value={prefs.screenshotDir}
                readOnly
                style={{ fontFamily: 'var(--mono)', fontSize: 12 }}
              />
              <button
                className="btn"
                onClick={async () => {
                  const updated = await window.rd.screenshots.chooseDir()
                  if (updated) await refreshPrefs()
                }}
              >
                <FolderOpen size={14} /> Change
              </button>
            </div>
          </div>
        </div>

        <LogPanel patch={patch} />

        <div className="section">
          <h3>Security</h3>
          {encryptionAvailable ? (
            <div className="notice info">
              <span className="ic">
                <ShieldCheck size={15} />
              </span>
              <span>
                Saved passwords and key passphrases are encrypted with your Windows account key
                (DPAPI) and only ever decrypted inside RemoteDeck's main process. SSH host keys are
                trusted on first use and pinned afterwards; a changed key stops the connection.
              </span>
            </div>
          ) : (
            <div className="notice warn">
              <span className="ic">
                <AlertTriangle size={15} />
              </span>
              <span>
                OS credential encryption is unavailable on this machine, so RemoteDeck refuses to
                save passwords. Use SSH agent or key authentication.
              </span>
            </div>
          )}
        </div>

        <div className="section">
          <h3>Tailscale</h3>
          {tailscale?.available ? (
            <dl className="kv">
              <dt>State</dt>
              <dd>{tailscale.backendState ?? 'unknown'}</dd>
              <dt>Version</dt>
              <dd>{tailscale.version ?? '—'}</dd>
              <dt>MagicDNS suffix</dt>
              <dd>{tailscale.magicDnsSuffix ?? '—'}</dd>
              <dt>This machine</dt>
              <dd>{tailscale.self?.dnsName ?? '—'}</dd>
              <dt>Peers</dt>
              <dd>
                {tailscale.peers.length} ({tailscale.peers.filter((p) => p.online).length} online)
              </dd>
            </dl>
          ) : (
            <div className="notice warn">
              <span className="ic">
                <AlertTriangle size={15} />
              </span>
              <span>{tailscale?.reason ?? 'Tailscale status is unavailable.'}</span>
            </div>
          )}
        </div>

        <UpdatePanel />

        <div className="section">
          <h3>About</h3>
          <dl className="kv">
            <dt>RemoteDeck</dt>
            <dd>{info?.version ?? '—'}</dd>
            <dt>Electron</dt>
            <dd>{info?.electron ?? '—'}</dd>
            <dt>Chromium</dt>
            <dd>{info?.chrome ?? '—'}</dd>
            <dt>Node</dt>
            <dd>{info?.node ?? '—'}</dd>
            <dt>Data folder</dt>
            <dd>{info?.userData ?? '—'}</dd>
          </dl>
        </div>
      </div>
    </div>
  )
}
