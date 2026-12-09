import { ipcMain, dialog, shell, app, clipboard, BrowserWindow } from 'electron'
import { mkdirSync } from 'node:fs'
import { CH, EV } from '@shared/channels'
import { connectionStore } from './store/connections'
import { prefsStore } from './store/prefs'
import { vault } from './store/vault'
import { sshManager } from './ssh/manager'
import { knownHosts } from './ssh/knownHosts'
import { probeHost } from './ssh/probe'
import { vncBridges } from './vnc/bridge'
import { sftpOps } from './files/sftp'
import { localOps } from './files/local'
import { transfers } from './files/transfers'
import { parseMode } from './files/modes'
import { tailscaleStatus, preferredAddress, peerRemoteOs } from './tailscale'
import { screenshots } from './screenshots'
import { updater } from './updater'
import { logCollector } from './logs/collector'
import { startLogScheduler, stopLogScheduler } from './logs/scheduler'
import type {
  Connection,
  ConnectionSecrets,
  NewConnection,
  Preferences,
  Result,
  LogCollectionState
} from '@shared/types'

/** Wrap a handler so every IPC call resolves to a Result instead of throwing. */
function handle<A extends unknown[], R>(
  channel: string,
  fn: (...args: A) => R | Promise<R>
): void {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      const value = await fn(...(args as A))
      return { ok: true, value } satisfies Result<R>
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error(`[ipc] ${channel} failed:`, message)
      return { ok: false, error: message } satisfies Result<R>
    }
  })
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

export function registerIpc(): void {
  // --- Connections ---------------------------------------------------------

  handle(CH.connectionsList, () => connectionStore.list())
  handle(CH.connectionsCreate, (input: NewConnection) => connectionStore.create(input))
  handle(CH.connectionsUpdate, (id: string, patch: Partial<NewConnection>) =>
    connectionStore.update(id, patch)
  )
  handle(CH.connectionsDelete, (id: string) => {
    const existing = connectionStore.get(id)
    // Close anything still attached to this host before removing it.
    const session = sshManager.forConnection(id)
    if (session) sshManager.disconnect(session.id)
    if (existing) knownHosts.forget(existing.host, existing.ssh.port)
    connectionStore.delete(id)
  })
  handle(CH.connectionsDuplicate, (id: string) => connectionStore.duplicate(id))
  handle(CH.connectionsTouch, (id: string) => connectionStore.touch(id))

  handle(CH.connectionsImportTailscale, (peerIds: string[]) => {
    return tailscaleStatus().then((status) => {
      const created: Connection[] = []
      const byId = new Map(status.peers.map((p) => [p.id, p]))
      if (status.self) byId.set(status.self.id, status.self)
      const prefs = prefsStore.get()

      for (const id of peerIds) {
        const peer = byId.get(id)
        if (!peer) continue
        if (connectionStore.hasTailscaleNode(peer.id)) continue
        created.push(
          connectionStore.create({
            name: peer.hostName,
            group: 'Tailscale',
            host: preferredAddress(peer),
            remoteOs: peerRemoteOs(peer),
            tags: [...peer.tags, peer.os].filter(Boolean),
            notes: `Imported from Tailscale. Addresses: ${peer.ips.join(', ')}`,
            favorite: false,
            tailscaleNodeId: peer.id,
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
              username: prefs.defaultSshUsername,
              authMethod: prefs.defaultPrivateKeyPath ? 'key' : 'agent',
              privateKeyPath: prefs.defaultPrivateKeyPath,
              keepaliveInterval: 30,
              initialPath: ''
            }
          })
        )
      }
      return created
    })
  })

  // --- Secrets -------------------------------------------------------------

  handle(CH.secretsSet, (id: string, kind: keyof ConnectionSecrets, value: string) => {
    connectionStore.require(id)
    vault.set(id, kind, value)
    return connectionStore.require(id)
  })
  handle(CH.secretsClear, (id: string, kind?: keyof ConnectionSecrets) => {
    vault.clear(id, kind)
    return connectionStore.require(id)
  })
  handle(CH.secretsAvailable, () => vault.encryptionAvailable)

  // The RFB handshake happens in the renderer (noVNC), so the VNC password is
  // the one secret that must cross the bridge. It is handed over only when a
  // server actually asks for it, and only for a connection that exists. SSH
  // passwords and key passphrases are never readable from the renderer.
  handle(CH.secretsVncPassword, (id: string) => {
    connectionStore.require(id)
    return vault.get(id, 'vncPassword') ?? null
  })

  // --- Preferences ---------------------------------------------------------

  handle(CH.prefsGet, () => prefsStore.get())
  handle(CH.prefsSet, (patch: Partial<Preferences>) => prefsStore.set(patch))

  // --- SSH -----------------------------------------------------------------

  handle(CH.sshConnect, (connectionId: string) => sshManager.connect(connectionId))
  handle(CH.sshDisconnect, (sessionId: string) => {
    transfers.dropSession(sessionId)
    sshManager.disconnect(sessionId)
  })
  handle(CH.sshSessions, () => sshManager.list())
  handle(CH.sshExec, (sessionId: string, command: string) =>
    sshManager.require(sessionId).exec(command)
  )
  handle(CH.sshShellOpen, (sessionId: string, cols: number, rows: number) =>
    sshManager.require(sessionId).openShell(cols, rows)
  )
  handle(CH.sshShellWrite, (sessionId: string, shellId: string, data: string) =>
    sshManager.require(sessionId).writeShell(shellId, data)
  )
  handle(CH.sshShellResize, (sessionId: string, shellId: string, cols: number, rows: number) =>
    sshManager.require(sessionId).resizeShell(shellId, cols, rows)
  )
  handle(CH.sshShellClose, (sessionId: string, shellId: string) =>
    sshManager.get(sessionId)?.closeShell(shellId)
  )
  handle(CH.sshAnswerPrompt, (sessionId: string, requestId: string, answers: string[]) =>
    sshManager.require(sessionId).answerPrompt(requestId, answers)
  )

  // --- Probing -------------------------------------------------------------

  handle(CH.probeRun, async (connectionId: string) => {
    const result = await probeHost(connectionId)
    broadcast(EV.probeResult, { connectionId, result })
    return result
  })

  // --- VNC bridge ----------------------------------------------------------

  handle(CH.vncOpen, (connectionId: string, port?: number, tunnel?: boolean) => {
    const connection = connectionStore.require(connectionId)
    if (!connection.vnc.enabled) {
      throw new Error(`VNC is disabled for "${connection.name}".`)
    }
    return vncBridges.open(
      connectionId,
      port ?? connection.vnc.port,
      tunnel ?? connection.vnc.tunnelOverSsh
    )
  })
  handle(CH.vncClose, (sessionId: string) => vncBridges.close(sessionId))

  // --- Remote files --------------------------------------------------------

  handle(CH.sftpList, (sessionId: string, path: string) => sftpOps.list(sessionId, path))
  handle(CH.sftpMkdir, (sessionId: string, path: string) => sftpOps.mkdirp(sessionId, path))
  handle(CH.sftpRename, (sessionId: string, from: string, to: string) =>
    sftpOps.rename(sessionId, from, to)
  )
  handle(CH.sftpDelete, (sessionId: string, paths: string[]) =>
    Promise.all(paths.map((p) => sftpOps.remove(sessionId, p))).then(() => undefined)
  )
  handle(CH.sftpChmod, (sessionId: string, path: string, mode: string) => {
    const parsed = parseMode(mode)
    if (parsed === null) {
      throw new Error(`"${mode}" is not a valid mode. Use octal (755) or symbolic (rwxr-xr-x).`)
    }
    return sftpOps.chmod(sessionId, path, parsed)
  })
  handle(CH.sftpStat, (sessionId: string, path: string) => sftpOps.stat(sessionId, path))
  handle(CH.sftpRealpath, (sessionId: string, path: string) => sftpOps.realpath(sessionId, path))

  // --- Local files ---------------------------------------------------------

  handle(CH.localList, (path: string) => localOps.list(path))
  handle(CH.localMkdir, (path: string) => localOps.mkdir(path))
  handle(CH.localRename, (from: string, to: string) => localOps.rename(from, to))
  handle(CH.localDelete, (paths: string[]) =>
    Promise.all(paths.map((p) => localOps.remove(p))).then(() => undefined)
  )
  handle(CH.localHome, () => localOps.home())
  handle(CH.localReveal, (path: string) => localOps.reveal(path))

  // --- Transfers -----------------------------------------------------------

  handle(CH.transferUpload, (sessionId: string, localPaths: string[], remoteDir: string) =>
    Promise.all(localPaths.map((p) => transfers.enqueueUpload(sessionId, p, remoteDir)))
  )
  handle(CH.transferDownload, (sessionId: string, remotePaths: string[], localDir: string) =>
    Promise.all(remotePaths.map((p) => transfers.enqueueDownload(sessionId, p, localDir)))
  )
  handle(CH.transferCancel, (taskId: string) => transfers.cancel(taskId))
  handle(CH.transferList, () => transfers.list())
  handle(CH.transferClearFinished, () => transfers.clearFinished())

  // --- Tailscale -----------------------------------------------------------

  handle(CH.tailscaleStatus, () => tailscaleStatus())

  // --- Screenshots ---------------------------------------------------------

  handle(
    CH.screenshotSaveViewer,
    (input: {
      connectionId: string
      dataUrl: string
      displayId?: string
      monitorName?: string
    }) => screenshots.saveFromViewer(input)
  )
  handle(
    CH.screenshotCaptureRemote,
    (input: {
      connectionId: string
      displayId: string
      monitorName?: string
      region?: { x: number; y: number; width: number; height: number }
    }) => screenshots.captureRemote(input)
  )
  handle(CH.screenshotList, () => screenshots.list())
  handle(CH.screenshotDelete, (id: string) => screenshots.remove(id))
  handle(CH.screenshotRead, (id: string) => screenshots.read(id))
  handle(CH.screenshotReveal, (id: string) => screenshots.reveal(id))
  handle(CH.screenshotChooseDir, async () => {
    const result = await dialog.showOpenDialog({
      title: 'Choose a folder for screenshots',
      defaultPath: prefsStore.get().screenshotDir,
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return prefsStore.set({ screenshotDir: result.filePaths[0] })
  })

  // --- Dialogs -------------------------------------------------------------

  handle(CH.dialogPickKey, async () => {
    const result = await dialog.showOpenDialog({
      title: 'Choose a private key',
      properties: ['openFile', 'showHiddenFiles'],
      filters: [
        { name: 'Private keys', extensions: ['pem', 'key', 'ppk', ''] },
        { name: 'All files', extensions: ['*'] }
      ]
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  handle(CH.dialogPickFiles, async () => {
    const result = await dialog.showOpenDialog({
      title: 'Choose files to upload',
      properties: ['openFile', 'multiSelections', 'showHiddenFiles']
    })
    return result.canceled ? [] : result.filePaths
  })

  handle(CH.dialogPickDirectory, async (title?: string) => {
    const result = await dialog.showOpenDialog({
      title: title ?? 'Choose a folder',
      properties: ['openDirectory', 'createDirectory']
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  // --- App -----------------------------------------------------------------

  handle(CH.appInfo, () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    userData: app.getPath('userData'),
    encryptionAvailable: vault.encryptionAvailable
  }))

  handle(CH.appOpenExternal, async (url: string) => {
    // Only ever hand http(s) to the OS; anything else could be a handler URL.
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Only http and https links can be opened.')
    }
    await shell.openExternal(url)
  })

  // --- Clipboard -----------------------------------------------------------

  handle(CH.clipboardRead, () => clipboard.readText())
  handle(CH.clipboardWrite, (text: string) => {
    clipboard.writeText(text)
  })

  // --- Log collection ------------------------------------------------------

  const logsState = (): LogCollectionState => ({
    running: logCollector.isRunning(),
    dir: logCollector.dir(),
    runs: logCollector.history()
  })

  handle(CH.logsState, () => logsState())
  handle(CH.logsCollectNow, () => logCollector.collectAll('manual'))

  handle(CH.logsOpenFolder, async (dir?: string) => {
    const target = dir || logCollector.dir()
    // The folder does not exist until the first run; creating it means "open
    // logs" never fails on a fresh install with nothing collected yet.
    mkdirSync(target, { recursive: true })
    await shell.openPath(target)
  })

  handle(CH.logsChooseFolder, async () => {
    const result = await dialog.showOpenDialog({
      title: 'Choose where collected logs are stored',
      defaultPath: logCollector.dir(),
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || !result.filePaths[0]) return null
    prefsStore.set({ logDir: result.filePaths[0] })
    return result.filePaths[0]
  })

  startLogScheduler()
  logCollector.on('change', () => broadcast(EV.logsState, logsState()))
  logCollector.on('progress', () => broadcast(EV.logsState, logsState()))

  // --- Updates -------------------------------------------------------------

  handle(CH.updateState, () => updater.current())
  handle(CH.updateCheck, () => updater.check())
  handle(CH.updateDownload, () => updater.download())
  handle(CH.updateInstall, () => updater.installNow())

  // --- Push events ---------------------------------------------------------

  sshManager.on('status', (info) => {
    broadcast(EV.sshStatus, info)
    if (info.status === 'disconnected' || info.status === 'error') {
      transfers.dropSession(info.sessionId)
    }
  })
  sshManager.on('shell:data', ({ sessionId, shellId, data }) => {
    broadcast(EV.sshData, {
      sessionId,
      shellId,
      data: (data as Buffer).toString('base64')
    })
  })
  sshManager.on('shell:closed', (payload) => broadcast(EV.sshShellClosed, payload))
  sshManager.on('prompt', (payload) => broadcast(EV.sshPrompt, payload))
  transfers.on('progress', (payload) => broadcast(EV.transferProgress, payload))
  updater.on('change', (state) => broadcast(EV.updateState, state))
}

/** Tear down every live resource before the app quits. */
export function shutdown(): void {
  stopLogScheduler()
  vncBridges.closeAll()
  sshManager.disposeAll()
}
