import { useApp } from './store'
import type { Connection, NewConnection, ProbeResult } from '@shared/types'

const rd = () => window.rd

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export async function refreshConnections(): Promise<Connection[]> {
  const list = await rd().connections.list()
  useApp.getState().setConnections(list)
  return list
}

export async function refreshPrefs(): Promise<void> {
  useApp.getState().setPrefs(await rd().prefs.get())
}

export async function refreshScreenshots(): Promise<void> {
  useApp.getState().setScreenshots(await rd().screenshots.list())
}

export async function refreshTransfers(): Promise<void> {
  useApp.getState().setTransfers(await rd().transfers.list())
}

export async function refreshTailscale(): Promise<void> {
  try {
    useApp.getState().setTailscale(await rd().tailscale.status())
  } catch (err) {
    useApp.getState().setTailscale({ available: false, reason: errorText(err), peers: [] })
  }
}

export async function saveConnection(
  id: string | null,
  input: NewConnection
): Promise<Connection> {
  const saved = id ? await rd().connections.update(id, input) : await rd().connections.create(input)
  await refreshConnections()
  return saved
}

export async function deleteConnection(id: string): Promise<void> {
  const store = useApp.getState()
  store.closePanel(id)
  await rd().connections.remove(id)
  await refreshConnections()
  store.toast('success', 'Connection deleted.')
}

/**
 * Bring up the SSH session for a panel. Safe to call repeatedly: the main
 * process reuses an existing connection for the same host.
 */
export async function ensureSsh(connectionId: string): Promise<string | null> {
  const store = useApp.getState()
  const panel = store.panels.find((p) => p.id === connectionId)
  if (panel?.sshSessionId && panel.sshStatus === 'connected') return panel.sshSessionId

  store.patchPanel(connectionId, { sshStatus: 'connecting', sshError: undefined })
  try {
    const info = await rd().ssh.connect(connectionId)
    store.patchPanel(connectionId, {
      sshSessionId: info.sessionId,
      sshStatus: info.status,
      sshError: info.error
    })
    return info.sessionId
  } catch (err) {
    const message = errorText(err)
    store.patchPanel(connectionId, { sshStatus: 'error', sshError: message })
    store.toast('error', `SSH to this host failed.\n${message}`)
    return null
  }
}

export async function disconnectSsh(connectionId: string): Promise<void> {
  const store = useApp.getState()
  const panel = store.panels.find((p) => p.id === connectionId)
  if (!panel?.sshSessionId) return
  await rd().ssh.disconnect(panel.sshSessionId).catch(() => undefined)
  store.patchPanel(connectionId, {
    sshSessionId: undefined,
    sshStatus: 'disconnected',
    sshError: undefined
  })
}

/** Probe the remote host for displays, monitors and RFB servers. */
export async function probeDisplays(connectionId: string): Promise<ProbeResult | null> {
  const store = useApp.getState()
  store.patchPanel(connectionId, { probing: true, probeError: undefined })
  try {
    const result = await rd().probe.run(connectionId)
    const panel = useApp.getState().panels.find((p) => p.id === connectionId)
    // Default the selected display to whichever one has an RFB server.
    const preferred =
      result.displays.find((d) => d.vncPort !== undefined) ?? result.displays[0]
    store.patchPanel(connectionId, {
      probe: result,
      probing: false,
      selectedDisplayId: panel?.selectedDisplayId ?? preferred?.id
    })
    return result
  } catch (err) {
    const message = errorText(err)
    store.patchPanel(connectionId, { probing: false, probeError: message })
    store.toast('error', `Display probe failed.\n${message}`)
    return null
  }
}

/**
 * Open a VNC bridge for a panel. Closes any bridge the panel already holds, so
 * switching display or monitor reconnects cleanly to the right port.
 */
export async function openVncBridge(
  connectionId: string,
  port?: number
): Promise<void> {
  const store = useApp.getState()
  const connection = store.connections.find((c) => c.id === connectionId)
  if (!connection) return

  const panel = store.panels.find((p) => p.id === connectionId)
  if (panel?.vncBridgeId) {
    await rd().vnc.close(panel.vncBridgeId).catch(() => undefined)
  }

  store.patchPanel(connectionId, {
    vncStatus: 'connecting',
    vncError: undefined,
    vncUrl: undefined,
    vncBridgeId: undefined
  })

  try {
    const endpoint = await rd().vnc.open(connectionId, port)
    store.patchPanel(connectionId, {
      vncBridgeId: endpoint.sessionId,
      vncUrl: endpoint.url,
      vncPort: port ?? connection.vnc.port,
      vncStatus: 'connecting'
    })
  } catch (err) {
    const message = errorText(err)
    store.patchPanel(connectionId, { vncStatus: 'error', vncError: message })
  }
}

export async function closeVncBridge(connectionId: string): Promise<void> {
  const store = useApp.getState()
  const panel = store.panels.find((p) => p.id === connectionId)
  if (panel?.vncBridgeId) {
    await rd().vnc.close(panel.vncBridgeId).catch(() => undefined)
  }
  store.patchPanel(connectionId, {
    vncBridgeId: undefined,
    vncUrl: undefined,
    vncStatus: 'idle',
    vncError: undefined
  })
}

/**
 * Open a connection: start SSH when enabled, probe displays if the preference
 * is on, then bring up the viewer on whichever port the probe found.
 */
export async function connectPanel(connectionId: string): Promise<void> {
  const store = useApp.getState()
  const connection = store.connections.find((c) => c.id === connectionId)
  if (!connection) return

  store.openPanel(connectionId, connection.vnc.enabled ? 'desktop' : 'terminal')

  const needsSsh = connection.ssh.enabled
  if (needsSsh) {
    const sessionId = await ensureSsh(connectionId)
    if (!sessionId) {
      // Without SSH we cannot tunnel; say so rather than failing opaquely.
      if (connection.vnc.enabled && connection.vnc.tunnelOverSsh) {
        store.patchPanel(connectionId, {
          vncStatus: 'error',
          vncError:
            'This connection tunnels VNC over SSH, but the SSH connection failed. ' +
            'Fix SSH, or turn off tunnelling in the connection settings to connect directly.'
        })
      }
      return
    }

    if (store.prefs?.autoProbeDisplays) {
      const result = await probeDisplays(connectionId)
      if (connection.vnc.enabled && result) {
        const display =
          result.displays.find((d) => d.vncPort !== undefined) ?? result.displays[0]
        await openVncBridge(connectionId, display?.vncPort ?? connection.vnc.port)
        return
      }
    }
  }

  if (connection.vnc.enabled) {
    await openVncBridge(connectionId)
  }
}

export async function closePanelAndSessions(connectionId: string): Promise<void> {
  await closeVncBridge(connectionId)
  await disconnectSsh(connectionId)
  useApp.getState().closePanel(connectionId)
}

export { errorText }
