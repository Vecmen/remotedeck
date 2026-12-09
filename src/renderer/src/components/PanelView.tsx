import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Camera,
  CameraOff,
  ClipboardPaste,
  Files,
  Info,
  Keyboard,
  Loader2,
  MonitorPlay,
  Plug,
  PlugZap,
  Scan,
  TerminalSquare
} from 'lucide-react'
import { VncViewer, type ViewerHandle } from './VncViewer'
import { SshTerminal } from './SshTerminal'
import { FileManager } from './FileManager'
import { Modal } from './Modal'
import { ProbeDetails } from './ProbeDetails'
import { useApp, type Panel, type PanelTab } from '../store'
import {
  closeVncBridge,
  connectPanel,
  disconnectSsh,
  ensureSsh,
  errorText,
  openVncBridge,
  probeDisplays,
  refreshConnections,
  refreshScreenshots
} from '../actions'
import type { Connection } from '@shared/types'

const FULL_DESKTOP = '__full__'

export function PanelView({
  panel,
  connection,
  visible
}: {
  panel: Panel
  connection: Connection
  visible: boolean
}) {
  const patchPanel = useApp((s) => s.patchPanel)
  const toast = useApp((s) => s.toast)
  const setView = useApp((s) => s.setView)
  const openEditor = useApp((s) => s.openEditor)

  const viewerRef = useRef<ViewerHandle | null>(null)
  const [credentialPrompt, setCredentialPrompt] = useState<string[] | null>(null)
  const [credentialValue, setCredentialValue] = useState('')
  const [rememberCredential, setRememberCredential] = useState(true)
  const [showProbe, setShowProbe] = useState(false)
  const [capturing, setCapturing] = useState(false)

  const registerViewer = useCallback((handle: ViewerHandle | null) => {
    viewerRef.current = handle
  }, [])

  const display = panel.probe?.displays.find((d) => d.id === panel.selectedDisplayId)
  const monitors = display?.monitors ?? []
  const vncLive = panel.vncStatus === 'connected'

  const setTab = (tab: PanelTab): void => patchPanel(panel.id, { activeTab: tab })

  // --- Display and monitor switching ---------------------------------------

  const switchDisplay = async (displayId: string): Promise<void> => {
    const target = panel.probe?.displays.find((d) => d.id === displayId)
    patchPanel(panel.id, { selectedDisplayId: displayId, selectedMonitor: null })
    if (!target) return

    if (target.vncPort === undefined) {
      patchPanel(panel.id, {
        vncStatus: 'error',
        vncError:
          `No RFB server was found serving ${target.label}.\n\n` +
          (connection.remoteOs === 'windows'
            ? 'Install and start TightVNC Server or UltraVNC on the remote host.'
            : `Start one on the remote host, for example:\n` +
              `  x0vncserver -display ${target.id} -localhost -rfbport ${
                5900 + (target.displayNumber ?? 0)
              }\n` +
              'or create a virtual session with `vncserver -localhost yes`.')
      })
      await closeVncBridge(panel.id)
      return
    }

    // A different display means a different RFB port, so the viewer has to
    // reconnect through a new bridge.
    await openVncBridge(panel.id, target.vncPort)
    setTab('desktop')
  }

  const switchMonitor = (value: string): void => {
    patchPanel(panel.id, { selectedMonitor: value === FULL_DESKTOP ? null : value })
  }

  // --- Screenshots ---------------------------------------------------------

  const captureViewer = async (): Promise<void> => {
    const dataUrl = viewerRef.current?.capture()
    if (!dataUrl) {
      toast('error', 'The viewer is not showing a desktop to capture.')
      return
    }
    setCapturing(true)
    try {
      const shot = await window.rd.screenshots.saveFromViewer({
        connectionId: connection.id,
        dataUrl,
        displayId: panel.selectedDisplayId,
        monitorName: panel.selectedMonitor ?? undefined
      })
      await refreshScreenshots()
      toast('success', `Saved ${shot.width}×${shot.height} screenshot.`)
    } catch (err) {
      toast('error', errorText(err))
    } finally {
      setCapturing(false)
    }
  }

  const captureRemote = async (): Promise<void> => {
    if (!panel.selectedDisplayId) {
      toast('error', 'Probe the host first so there is a display to capture.')
      return
    }
    setCapturing(true)
    try {
      const monitor = monitors.find((m) => m.name === panel.selectedMonitor)
      const shot = await window.rd.screenshots.captureRemote({
        connectionId: connection.id,
        displayId: panel.selectedDisplayId,
        monitorName: panel.selectedMonitor ?? undefined,
        region: monitor
          ? { x: monitor.x, y: monitor.y, width: monitor.width, height: monitor.height }
          : undefined
      })
      await refreshScreenshots()
      toast('success', `Captured ${shot.width}×${shot.height} from the remote host.`)
    } catch (err) {
      toast('error', errorText(err))
    } finally {
      setCapturing(false)
    }
  }

  // --- Credentials ---------------------------------------------------------

  const submitCredentials = async (): Promise<void> => {
    if (!credentialPrompt) return
    const value = credentialValue
    setCredentialPrompt(null)
    setCredentialValue('')

    // Answer the live handshake; the RFB connection is still open waiting.
    viewerRef.current?.sendPassword(value)

    if (rememberCredential && value) {
      try {
        await window.rd.secrets.set(connection.id, 'vncPassword', value)
        await refreshConnections()
      } catch (err) {
        toast('error', `Could not save the password: ${errorText(err)}`)
      }
    }
  }

  /** The viewer only asks when no password is saved, so always prompt here. */
  const onRequestCredentials = useCallback((types: string[]) => {
    setCredentialPrompt(types)
    setCredentialValue('')
    setRememberCredential(true)
  }, [])

  // The terminal and file manager need SSH, so bring it up when either is in
  // front and not yet connected.
  useEffect(() => {
    if (!visible) return
    if (!connection.ssh.enabled) return
    if (panel.activeTab === 'desktop') return
    if (panel.sshStatus !== 'idle') return
    void ensureSsh(panel.connectionId)
  }, [visible, connection.ssh.enabled, panel.activeTab, panel.sshStatus, panel.connectionId])

  // --- Keyboard shortcuts --------------------------------------------------

  useEffect(() => {
    if (!visible) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void captureViewer()
      }
      if (e.ctrlKey && e.altKey && e.key === 'End') {
        e.preventDefault()
        viewerRef.current?.sendCtrlAltDel()
      }
      // Only on the desktop tab: the terminal handles Ctrl+Shift+V itself, and
      // the file manager has no use for it.
      if (
        e.ctrlKey &&
        e.shiftKey &&
        e.key.toLowerCase() === 'v' &&
        panel.activeTab === 'desktop'
      ) {
        e.preventDefault()
        void pasteToRemote()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, panel.id, panel.activeTab])

  /**
   * Send the host clipboard to the remote desktop.
   *
   * RFB has no "paste" operation -- it only carries a clipboard, so this sets
   * the remote selection. The user still presses paste on the remote side,
   * exactly as they would between two local applications.
   */
  const pasteToRemote = useCallback(async (): Promise<void> => {
    if (connection.vnc.viewOnly) return
    try {
      const text = await window.rd.clipboard.read()
      if (!text) {
        toast('info', 'Nothing on the clipboard to send.')
        return
      }
      viewerRef.current?.pasteToRemote(text)
      viewerRef.current?.focus()
      toast('success', 'Clipboard sent to the remote desktop.')
    } catch (err) {
      toast('error', errorText(err))
    }
  }, [connection.vnc.viewOnly, toast])

  // --- Render --------------------------------------------------------------

  const statusLabel = (() => {
    if (panel.activeTab === 'desktop') {
      if (panel.vncStatus === 'connected') {
        return panel.vncDesktopName
          ? `${panel.vncDesktopName} · port ${panel.vncPort ?? connection.vnc.port}`
          : `Connected · port ${panel.vncPort ?? connection.vnc.port}`
      }
      if (panel.vncStatus === 'connecting') return 'Connecting…'
      if (panel.vncStatus === 'error') return 'Desktop failed'
      return 'Desktop not connected'
    }
    if (panel.sshStatus === 'connected') return `SSH as ${connection.ssh.username}`
    if (panel.sshStatus === 'connecting') return 'SSH connecting…'
    if (panel.sshStatus === 'error') return 'SSH failed'
    return 'SSH not connected'
  })()

  const statusClass =
    panel.vncStatus === 'error' || panel.sshStatus === 'error'
      ? 'dot err'
      : panel.vncStatus === 'connecting' || panel.sshStatus === 'connecting'
        ? 'dot busy'
        : vncLive || panel.sshStatus === 'connected'
          ? 'dot ok'
          : 'dot'

  return (
    <div className="panel" hidden={!visible}>
      <div className="panel-bar">
        <div className="seg">
          {connection.vnc.enabled ? (
            <button
              className={panel.activeTab === 'desktop' ? 'active' : ''}
              onClick={() => setTab('desktop')}
            >
              <MonitorPlay size={13} /> Desktop
            </button>
          ) : null}
          {connection.ssh.enabled ? (
            <>
              <button
                className={panel.activeTab === 'terminal' ? 'active' : ''}
                onClick={() => setTab('terminal')}
              >
                <TerminalSquare size={13} /> Terminal
              </button>
              <button
                className={panel.activeTab === 'files' ? 'active' : ''}
                onClick={() => setTab('files')}
              >
                <Files size={13} /> Files
              </button>
            </>
          ) : null}
        </div>

        <span className={statusClass} />
        <span style={{ color: 'var(--text-dim)', fontSize: 12 }}>{statusLabel}</span>

        <span className="spacer" />

        {panel.probe && panel.probe.displays.length > 0 ? (
          <div className="display-select">
            <label htmlFor={`disp-${panel.id}`} style={{ fontSize: 11, color: 'var(--text-faint)' }}>
              Display
            </label>
            <select
              id={`disp-${panel.id}`}
              value={panel.selectedDisplayId ?? ''}
              onChange={(e) => void switchDisplay(e.target.value)}
            >
              {panel.probe.displays.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                  {d.vncPort !== undefined ? ` · :${d.vncPort}` : ' · no server'}
                  {d.monitors.length > 1 ? ` · ${d.monitors.length} monitors` : ''}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        {monitors.length > 0 ? (
          <div className="display-select">
            <label htmlFor={`mon-${panel.id}`} style={{ fontSize: 11, color: 'var(--text-faint)' }}>
              Monitor
            </label>
            <select
              id={`mon-${panel.id}`}
              value={panel.selectedMonitor ?? FULL_DESKTOP}
              onChange={(e) => switchMonitor(e.target.value)}
            >
              <option value={FULL_DESKTOP}>
                {display?.width
                  ? `Full desktop (${display.width}×${display.height})`
                  : 'Full desktop'}
              </option>
              {monitors.map((m) => (
                <option key={m.name} value={m.name}>
                  {`${m.name} — ${m.width}×${m.height}${m.primary ? ' · primary' : ''}`}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <button
          className="btn icon"
          title="Detect displays and VNC servers on the remote host"
          disabled={panel.probing || !connection.ssh.enabled}
          onClick={() => void probeDisplays(panel.id)}
        >
          {panel.probing ? <Loader2 size={14} className="spin" /> : <Scan size={14} />}
        </button>

        {panel.probe ? (
          <button
            className="btn icon"
            title="Show what was detected on this host"
            onClick={() => setShowProbe(true)}
          >
            <Info size={14} />
          </button>
        ) : null}

        <button
          className="btn icon"
          title="Screenshot the viewer (Ctrl+Shift+S)"
          disabled={!vncLive || capturing}
          onClick={() => void captureViewer()}
        >
          {capturing ? <Loader2 size={14} className="spin" /> : <Camera size={14} />}
        </button>

        <button
          className="btn icon"
          title="Capture this display on the remote host over SSH (works without a viewer)"
          disabled={panel.sshStatus !== 'connected' || capturing || !panel.selectedDisplayId}
          onClick={() => void captureRemote()}
        >
          <CameraOff size={14} />
        </button>

        <button
          className="btn icon"
          title="Send the clipboard to the remote desktop (Ctrl+Shift+V)"
          disabled={!vncLive || connection.vnc.viewOnly}
          onClick={() => void pasteToRemote()}
        >
          <ClipboardPaste size={14} />
        </button>

        <button
          className="btn icon"
          title="Send Ctrl+Alt+Del (Ctrl+Alt+End)"
          disabled={!vncLive || connection.vnc.viewOnly}
          onClick={() => viewerRef.current?.sendCtrlAltDel()}
        >
          <Keyboard size={14} />
        </button>

        {vncLive || panel.sshStatus === 'connected' ? (
          <button
            className="btn"
            title="Disconnect everything for this host"
            onClick={() => {
              void closeVncBridge(panel.id)
              void disconnectSsh(panel.id)
            }}
          >
            <Plug size={14} /> Disconnect
          </button>
        ) : (
          <button className="btn primary" onClick={() => void connectPanel(panel.id)}>
            <PlugZap size={14} /> Connect
          </button>
        )}
      </div>

      <div className="panel-body">
        {connection.vnc.enabled ? (
          <div data-tabpane hidden={panel.activeTab !== 'desktop'}>
            <VncViewer
              panel={panel}
              connection={connection}
              visible={visible && panel.activeTab === 'desktop'}
              onRequestCredentials={onRequestCredentials}
              registerViewer={registerViewer}
            />
          </div>
        ) : null}

        {connection.ssh.enabled ? (
          <>
            <div data-tabpane hidden={panel.activeTab !== 'terminal'}>
              <SshTerminal panel={panel} visible={visible && panel.activeTab === 'terminal'} />
            </div>
            <div data-tabpane hidden={panel.activeTab !== 'files'}>
              <FileManager
                panel={panel}
                connection={connection}
                visible={visible && panel.activeTab === 'files'}
              />
            </div>
          </>
        ) : null}

        {!connection.vnc.enabled && !connection.ssh.enabled ? (
          <div className="empty">
            <h3>Nothing enabled for this host</h3>
            <p>Both the desktop viewer and SSH are turned off in this connection's settings.</p>
            <button className="btn primary" onClick={() => openEditor(connection.id)}>
              Edit connection
            </button>
          </div>
        ) : null}
      </div>

      {credentialPrompt ? (
        <Modal
          title={`Password for ${connection.name}`}
          width="narrow"
          onClose={() => {
            setCredentialPrompt(null)
            setCredentialValue('')
          }}
          footer={
            <>
              <button
                className="btn"
                onClick={() => {
                  setCredentialPrompt(null)
                  setCredentialValue('')
                }}
              >
                Cancel
              </button>
              <button className="btn primary" onClick={() => void submitCredentials()}>
                Connect
              </button>
            </>
          }
        >
          <div className="field">
            <label htmlFor="vnc-cred">
              {credentialPrompt.includes('username') ? 'Password (username is saved in settings)' : 'VNC password'}
            </label>
            <input
              id="vnc-cred"
              type="password"
              value={credentialValue}
              autoFocus
              onChange={(e) => setCredentialValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submitCredentials()
              }}
            />
            <span className="hint">
              The VNC server at {connection.host}:{panel.vncPort ?? connection.vnc.port} asked for
              authentication.
            </span>
          </div>
          <label className="checkbox" style={{ marginTop: 12 }}>
            <input
              type="checkbox"
              checked={rememberCredential}
              onChange={(e) => setRememberCredential(e.target.checked)}
            />
            <span>
              <span className="label-text">Remember this password</span>
              <span className="sub">Encrypted with your Windows account key.</span>
            </span>
          </label>
        </Modal>
      ) : null}

      {showProbe && panel.probe ? (
        <ProbeDetails
          result={panel.probe}
          connection={connection}
          onClose={() => setShowProbe(false)}
          onRefresh={() => void probeDisplays(panel.id)}
          onOpenScreenshots={() => {
            setShowProbe(false)
            setView('screenshots')
          }}
          onSelectDisplay={(id) => {
            setShowProbe(false)
            void switchDisplay(id)
          }}
        />
      ) : null}

    </div>
  )
}
