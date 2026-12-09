import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { CH, EV } from '@shared/channels'
import type {
  AppInfo,
  ExecResult,
  RemoteCaptureInput,
  RemoteDeckApi,
  ViewerCaptureInput
} from '@shared/api'
import type {
  Connection,
  ConnectionSecrets,
  DirectoryListing,
  FileEntry,
  NewConnection,
  Preferences,
  ProbeResult,
  Result,
  Screenshot,
  SshSessionInfo,
  TailscaleStatus,
  TransferTask,
  UpdateState,
  VncEndpoint,
  LogCollectionRun,
  LogCollectionState
} from '@shared/types'

/**
 * Unwrap the Result envelope the main process returns so renderer code can use
 * ordinary promises, with real rejections for real failures.
 */
async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const result = (await ipcRenderer.invoke(channel, ...args)) as Result<T>
  if (!result.ok) throw new Error(result.error)
  return result.value
}

function on<T>(channel: string, listener: (payload: T) => void): () => void {
  const wrapped = (_event: Electron.IpcRendererEvent, payload: T): void => listener(payload)
  ipcRenderer.on(channel, wrapped)
  return () => ipcRenderer.removeListener(channel, wrapped)
}

/** Checked against the shared contract, so preload and renderer cannot drift. */
const api: RemoteDeckApi = {
  connections: {
    list: () => call<Connection[]>(CH.connectionsList),
    create: (input: NewConnection) => call<Connection>(CH.connectionsCreate, input),
    update: (id: string, patch: Partial<NewConnection>) =>
      call<Connection>(CH.connectionsUpdate, id, patch),
    remove: (id: string) => call<void>(CH.connectionsDelete, id),
    duplicate: (id: string) => call<Connection>(CH.connectionsDuplicate, id),
    touch: (id: string) => call<void>(CH.connectionsTouch, id),
    importTailscale: (peerIds: string[]) =>
      call<Connection[]>(CH.connectionsImportTailscale, peerIds)
  },

  secrets: {
    set: (id: string, kind: keyof ConnectionSecrets, value: string) =>
      call<Connection>(CH.secretsSet, id, kind, value),
    clear: (id: string, kind?: keyof ConnectionSecrets) =>
      call<Connection>(CH.secretsClear, id, kind),
    encryptionAvailable: () => call<boolean>(CH.secretsAvailable),
    /** Only the VNC password; see the channel's comment for why this exists. */
    vncPassword: (id: string) => call<string | null>(CH.secretsVncPassword, id)
  },

  prefs: {
    get: () => call<Preferences>(CH.prefsGet),
    set: (patch: Partial<Preferences>) => call<Preferences>(CH.prefsSet, patch)
  },

  ssh: {
    connect: (connectionId: string) => call<SshSessionInfo>(CH.sshConnect, connectionId),
    disconnect: (sessionId: string) => call<void>(CH.sshDisconnect, sessionId),
    sessions: () => call<SshSessionInfo[]>(CH.sshSessions),
    exec: (sessionId: string, command: string) =>
      call<ExecResult>(CH.sshExec, sessionId, command),
    openShell: (sessionId: string, cols: number, rows: number) =>
      call<string>(CH.sshShellOpen, sessionId, cols, rows),
    writeShell: (sessionId: string, shellId: string, data: string) =>
      call<void>(CH.sshShellWrite, sessionId, shellId, data),
    resizeShell: (sessionId: string, shellId: string, cols: number, rows: number) =>
      call<void>(CH.sshShellResize, sessionId, shellId, cols, rows),
    closeShell: (sessionId: string, shellId: string) =>
      call<void>(CH.sshShellClose, sessionId, shellId),
    answerPrompt: (sessionId: string, requestId: string, answers: string[]) =>
      call<void>(CH.sshAnswerPrompt, sessionId, requestId, answers)
  },

  probe: {
    run: (connectionId: string) => call<ProbeResult>(CH.probeRun, connectionId)
  },

  vnc: {
    open: (connectionId: string, port?: number, tunnel?: boolean) =>
      call<VncEndpoint>(CH.vncOpen, connectionId, port, tunnel),
    close: (sessionId: string) => call<void>(CH.vncClose, sessionId)
  },

  remoteFiles: {
    list: (sessionId: string, path: string) =>
      call<DirectoryListing>(CH.sftpList, sessionId, path),
    mkdir: (sessionId: string, path: string) => call<void>(CH.sftpMkdir, sessionId, path),
    rename: (sessionId: string, from: string, to: string) =>
      call<void>(CH.sftpRename, sessionId, from, to),
    remove: (sessionId: string, paths: string[]) => call<void>(CH.sftpDelete, sessionId, paths),
    chmod: (sessionId: string, path: string, mode: string) =>
      call<void>(CH.sftpChmod, sessionId, path, mode),
    stat: (sessionId: string, path: string) => call<FileEntry>(CH.sftpStat, sessionId, path),
    realpath: (sessionId: string, path: string) =>
      call<string>(CH.sftpRealpath, sessionId, path)
  },

  localFiles: {
    list: (path: string) => call<DirectoryListing>(CH.localList, path),
    mkdir: (path: string) => call<void>(CH.localMkdir, path),
    rename: (from: string, to: string) => call<void>(CH.localRename, from, to),
    remove: (paths: string[]) => call<void>(CH.localDelete, paths),
    home: () => call<string>(CH.localHome),
    reveal: (path: string) => call<void>(CH.localReveal, path)
  },

  transfers: {
    upload: (sessionId: string, localPaths: string[], remoteDir: string) =>
      call<TransferTask[]>(CH.transferUpload, sessionId, localPaths, remoteDir),
    download: (sessionId: string, remotePaths: string[], localDir: string) =>
      call<TransferTask[]>(CH.transferDownload, sessionId, remotePaths, localDir),
    cancel: (taskId: string) => call<void>(CH.transferCancel, taskId),
    list: () => call<TransferTask[]>(CH.transferList),
    clearFinished: () => call<void>(CH.transferClearFinished)
  },

  tailscale: {
    status: () => call<TailscaleStatus>(CH.tailscaleStatus)
  },

  screenshots: {
    saveFromViewer: (input: ViewerCaptureInput) =>
      call<Screenshot>(CH.screenshotSaveViewer, input),
    captureRemote: (input: RemoteCaptureInput) =>
      call<Screenshot>(CH.screenshotCaptureRemote, input),
    list: () => call<Screenshot[]>(CH.screenshotList),
    remove: (id: string) => call<void>(CH.screenshotDelete, id),
    read: (id: string) => call<string>(CH.screenshotRead, id),
    reveal: (id: string) => call<void>(CH.screenshotReveal, id),
    chooseDir: () => call<Preferences | null>(CH.screenshotChooseDir)
  },

  dialogs: {
    pickKey: () => call<string | null>(CH.dialogPickKey),
    pickFiles: () => call<string[]>(CH.dialogPickFiles),
    pickDirectory: (title?: string) => call<string | null>(CH.dialogPickDirectory, title)
  },

  app: {
    info: () => call<AppInfo>(CH.appInfo),
    openExternal: (url: string) => call<void>(CH.appOpenExternal, url)
  },

  clipboard: {
    read: () => call<string>(CH.clipboardRead),
    write: (text: string) => call<void>(CH.clipboardWrite, text)
  },

  logs: {
    state: () => call<LogCollectionState>(CH.logsState),
    collectNow: () => call<LogCollectionRun>(CH.logsCollectNow),
    openFolder: (dir?: string) => call<void>(CH.logsOpenFolder, dir),
    chooseFolder: () => call<string | null>(CH.logsChooseFolder)
  },

  updates: {
    state: () => call<UpdateState>(CH.updateState),
    check: () => call<UpdateState>(CH.updateCheck),
    download: () => call<UpdateState>(CH.updateDownload),
    installNow: () => call<void>(CH.updateInstall)
  },

  /**
   * Resolve a dropped File to its path on disk. Electron removed `File.path`,
   * so a drag-and-drop upload has to come through webUtils.
   */
  dnd: {
    pathForFile: (file: File): string => {
      try {
        return webUtils.getPathForFile(file)
      } catch {
        return ''
      }
    }
  },

  events: {
    onSshStatus: (fn) => on(EV.sshStatus, fn),
    onSshData: (fn) => on(EV.sshData, fn),
    onSshShellClosed: (fn) => on(EV.sshShellClosed, fn),
    onSshPrompt: (fn) => on(EV.sshPrompt, fn),
    onTransferProgress: (fn) => on(EV.transferProgress, fn),
    onProbeResult: (fn) => on(EV.probeResult, fn),
    onUpdateState: (fn) => on(EV.updateState, fn),
    onLogsState: (fn) => on(EV.logsState, fn)
  }
}

contextBridge.exposeInMainWorld('rd', api)
