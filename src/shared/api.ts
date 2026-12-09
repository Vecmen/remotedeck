/**
 * The contract between the preload bridge and the renderer.
 *
 * Declaring it here rather than inferring it from the preload module means the
 * renderer never has to import main-process code to know the shape of
 * `window.rd`, and the preload implementation is checked against it.
 */
import type {
  Connection,
  ConnectionSecrets,
  DirectoryListing,
  FileEntry,
  NewConnection,
  Preferences,
  ProbeResult,
  Screenshot,
  SshSessionInfo,
  TailscaleStatus,
  TransferTask,
  UpdateState,
  VncEndpoint,
  LogCollectionRun,
  LogCollectionState
} from './types'

export interface AppInfo {
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
  userData: string
  encryptionAvailable: boolean
}

export interface ExecResult {
  code: number | null
  signal?: string
  stdout: string
  stderr: string
}

export interface CaptureRegion {
  x: number
  y: number
  width: number
  height: number
}

export interface ViewerCaptureInput {
  connectionId: string
  dataUrl: string
  displayId?: string
  monitorName?: string
}

export interface RemoteCaptureInput {
  connectionId: string
  displayId: string
  monitorName?: string
  region?: CaptureRegion
}

export interface ShellDataEvent {
  sessionId: string
  shellId: string
  /** Base64-encoded bytes from the remote shell. */
  data: string
}

export interface ShellClosedEvent {
  sessionId: string
  shellId: string
}

export interface PromptEvent {
  sessionId: string
  requestId: string
  name: string
  instructions: string
  prompts: { prompt: string; echo: boolean }[]
}

/** Every listener returns its own unsubscribe function. */
export type Unsubscribe = () => void

export interface RemoteDeckApi {
  connections: {
    list: () => Promise<Connection[]>
    create: (input: NewConnection) => Promise<Connection>
    update: (id: string, patch: Partial<NewConnection>) => Promise<Connection>
    remove: (id: string) => Promise<void>
    duplicate: (id: string) => Promise<Connection>
    touch: (id: string) => Promise<void>
    importTailscale: (peerIds: string[]) => Promise<Connection[]>
  }

  secrets: {
    set: (id: string, kind: keyof ConnectionSecrets, value: string) => Promise<Connection>
    clear: (id: string, kind?: keyof ConnectionSecrets) => Promise<Connection>
    encryptionAvailable: () => Promise<boolean>
    vncPassword: (id: string) => Promise<string | null>
  }

  prefs: {
    get: () => Promise<Preferences>
    set: (patch: Partial<Preferences>) => Promise<Preferences>
  }

  ssh: {
    connect: (connectionId: string) => Promise<SshSessionInfo>
    disconnect: (sessionId: string) => Promise<void>
    sessions: () => Promise<SshSessionInfo[]>
    exec: (sessionId: string, command: string) => Promise<ExecResult>
    openShell: (sessionId: string, cols: number, rows: number) => Promise<string>
    writeShell: (sessionId: string, shellId: string, data: string) => Promise<void>
    resizeShell: (
      sessionId: string,
      shellId: string,
      cols: number,
      rows: number
    ) => Promise<void>
    closeShell: (sessionId: string, shellId: string) => Promise<void>
    answerPrompt: (sessionId: string, requestId: string, answers: string[]) => Promise<void>
  }

  probe: {
    run: (connectionId: string) => Promise<ProbeResult>
  }

  vnc: {
    open: (connectionId: string, port?: number, tunnel?: boolean) => Promise<VncEndpoint>
    close: (sessionId: string) => Promise<void>
  }

  remoteFiles: {
    list: (sessionId: string, path: string) => Promise<DirectoryListing>
    mkdir: (sessionId: string, path: string) => Promise<void>
    rename: (sessionId: string, from: string, to: string) => Promise<void>
    remove: (sessionId: string, paths: string[]) => Promise<void>
    chmod: (sessionId: string, path: string, mode: string) => Promise<void>
    stat: (sessionId: string, path: string) => Promise<FileEntry>
    realpath: (sessionId: string, path: string) => Promise<string>
  }

  localFiles: {
    list: (path: string) => Promise<DirectoryListing>
    mkdir: (path: string) => Promise<void>
    rename: (from: string, to: string) => Promise<void>
    remove: (paths: string[]) => Promise<void>
    home: () => Promise<string>
    reveal: (path: string) => Promise<void>
  }

  transfers: {
    upload: (
      sessionId: string,
      localPaths: string[],
      remoteDir: string
    ) => Promise<TransferTask[]>
    download: (
      sessionId: string,
      remotePaths: string[],
      localDir: string
    ) => Promise<TransferTask[]>
    cancel: (taskId: string) => Promise<void>
    list: () => Promise<TransferTask[]>
    clearFinished: () => Promise<void>
  }

  tailscale: {
    status: () => Promise<TailscaleStatus>
  }

  screenshots: {
    saveFromViewer: (input: ViewerCaptureInput) => Promise<Screenshot>
    captureRemote: (input: RemoteCaptureInput) => Promise<Screenshot>
    list: () => Promise<Screenshot[]>
    remove: (id: string) => Promise<void>
    read: (id: string) => Promise<string>
    reveal: (id: string) => Promise<void>
    chooseDir: () => Promise<Preferences | null>
  }

  dialogs: {
    pickKey: () => Promise<string | null>
    pickFiles: () => Promise<string[]>
    pickDirectory: (title?: string) => Promise<string | null>
  }

  app: {
    info: () => Promise<AppInfo>
    openExternal: (url: string) => Promise<void>
  }

  clipboard: {
    /** The host clipboard's text, or '' when it holds none. */
    read: () => Promise<string>
    write: (text: string) => Promise<void>
  }

  logs: {
    state: () => Promise<LogCollectionState>
    /** Collect now, regardless of whether the schedule is enabled. */
    collectNow: () => Promise<LogCollectionRun>
    openFolder: (dir?: string) => Promise<void>
    /** Pick a new log folder; resolves to null when cancelled. */
    chooseFolder: () => Promise<string | null>
  }

  updates: {
    /** The current state, without starting anything. */
    state: () => Promise<UpdateState>
    /** Ask the feed whether a newer version exists. Never downloads. */
    check: () => Promise<UpdateState>
    /** Download the update found by the last check. */
    download: () => Promise<UpdateState>
    /**
     * Quit and run the downloaded installer now. Resolves only if the install
     * could not be started; on success the app is already going away.
     */
    installNow: () => Promise<void>
  }

  dnd: {
    /** Resolve a dropped File to its path on disk. */
    pathForFile: (file: File) => string
  }

  events: {
    onSshStatus: (fn: (info: SshSessionInfo) => void) => Unsubscribe
    onSshData: (fn: (payload: ShellDataEvent) => void) => Unsubscribe
    onSshShellClosed: (fn: (payload: ShellClosedEvent) => void) => Unsubscribe
    onSshPrompt: (fn: (payload: PromptEvent) => void) => Unsubscribe
    onTransferProgress: (fn: (payload: { task: TransferTask }) => void) => Unsubscribe
    onProbeResult: (
      fn: (payload: { connectionId: string; result: ProbeResult }) => void
    ) => Unsubscribe
    onUpdateState: (fn: (state: UpdateState) => void) => Unsubscribe
    onLogsState: (fn: (state: LogCollectionState) => void) => Unsubscribe
  }
}
