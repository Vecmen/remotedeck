// ---------------------------------------------------------------------------
// Shared types used by the main process, the preload bridge and the renderer.
// Keep this file free of any Node or DOM imports.
// ---------------------------------------------------------------------------

export type RemoteOs = 'linux' | 'windows' | 'macos' | 'auto'

export type SshAuthMethod = 'agent' | 'key' | 'password'

export type ScalingMode = 'none' | 'fit' | 'remote'

/** Which secrets a connection keeps in the encrypted vault. */
export interface SecretFlags {
  vncPassword: boolean
  sshPassword: boolean
  sshPassphrase: boolean
}

export interface VncSettings {
  enabled: boolean
  /** TCP port of the RFB server. 5900 + display number by convention. */
  port: number
  /** Route RFB through the SSH connection instead of connecting directly. */
  tunnelOverSsh: boolean
  viewOnly: boolean
  /** JPEG quality hint for Tight encoding, 0 (worst) - 9 (best). */
  quality: number
  /** zlib compression level hint, 0 (none) - 9 (most). */
  compression: number
  scaling: ScalingMode
  /** Ask the server to resize its framebuffer to the window (RandR). */
  resizeSession: boolean
  /** Share the desktop rather than disconnecting other viewers. */
  shared: boolean
  /** Username for RFB VeNCrypt / UltraVNC MS-Logon style auth. Usually blank. */
  username: string
}

export interface SshSettings {
  enabled: boolean
  port: number
  username: string
  authMethod: SshAuthMethod
  privateKeyPath: string
  /** Seconds between keepalive packets; 0 disables. */
  keepaliveInterval: number
  /** Directory the file manager opens at. Blank means the login home dir. */
  initialPath: string
}

export interface Connection {
  id: string
  name: string
  group: string
  host: string
  remoteOs: RemoteOs
  tags: string[]
  notes: string
  favorite: boolean
  /** Populated when the host was imported from the Tailscale network. */
  tailscaleNodeId?: string
  vnc: VncSettings
  ssh: SshSettings
  secrets: SecretFlags
  createdAt: number
  updatedAt: number
  lastConnectedAt?: number
}

export type NewConnection = Omit<
  Connection,
  'id' | 'createdAt' | 'updatedAt' | 'lastConnectedAt' | 'secrets'
>

/** Secrets travel separately from the Connection record and are never persisted in it. */
export interface ConnectionSecrets {
  vncPassword?: string
  sshPassword?: string
  sshPassphrase?: string
}

// --- Remote display discovery ----------------------------------------------

export interface RemoteMonitor {
  /** Connector name, e.g. "DP-1", "HDMI-A-1", or "\\.\DISPLAY1" on Windows. */
  name: string
  primary: boolean
  width: number
  height: number
  /** Offset of this monitor inside the display's combined framebuffer. */
  x: number
  y: number
  /** Physical size in millimetres when the server reports it. */
  widthMm?: number
  heightMm?: number
  refreshHz?: number
}

export type DisplayKind =
  | 'x11-physical'
  | 'x11-virtual'
  | 'wayland'
  | 'windows-console'
  | 'macos-console'
  | 'unknown'

export interface RemoteDisplay {
  /** Stable key, e.g. ":0" on X11 or "console" on Windows. */
  id: string
  /** X11 display number, when applicable. */
  displayNumber?: number
  kind: DisplayKind
  label: string
  description: string
  /** RFB port serving this display, when one was found listening. */
  vncPort?: number
  /** Combined framebuffer size across all monitors of this display. */
  width?: number
  height?: number
  /** User owning the session, when it could be determined. */
  sessionUser?: string
  monitors: RemoteMonitor[]
}

export interface VncServerProcess {
  port: number
  displayNumber?: number
  process?: string
  pid?: number
  /** True when the listener is bound only to loopback (needs an SSH tunnel). */
  loopbackOnly: boolean
}

export interface RemoteCapabilities {
  xrandr: boolean
  vncserverCli: boolean
  /** First working remote screenshot tool found, if any. */
  screenshotTool?: 'import' | 'scrot' | 'maim' | 'xwd' | 'gnome-screenshot' | 'powershell'
  wayland: boolean
}

export interface ProbeResult {
  os: Exclude<RemoteOs, 'auto'> | 'unknown'
  osDescription: string
  hostname: string
  displays: RemoteDisplay[]
  vncServers: VncServerProcess[]
  capabilities: RemoteCapabilities
  warnings: string[]
  probedAt: number
}

// --- Sessions ---------------------------------------------------------------

export type SessionStatus =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'error'

export interface SshSessionInfo {
  sessionId: string
  connectionId: string
  status: SessionStatus
  error?: string
  /** Resolved home directory of the login user. */
  homeDir?: string
}

export interface VncEndpoint {
  sessionId: string
  /** ws://127.0.0.1:<port>/<token> for noVNC to connect to. */
  url: string
  /** Set when the endpoint rides inside an SSH channel. */
  tunnelled: boolean
}

// --- File manager -----------------------------------------------------------

export interface FileEntry {
  name: string
  /** Absolute POSIX path for remote entries, native path for local ones. */
  path: string
  isDirectory: boolean
  isSymlink: boolean
  /** For a symlink, whether the target resolves to a directory. */
  linkToDirectory?: boolean
  size: number
  mtime: number
  mode: number
  modeString: string
  owner?: string
  group?: string
}

export interface DirectoryListing {
  path: string
  parent: string | null
  entries: FileEntry[]
  /** Set when the listing could not be read in full. */
  error?: string
}

export type TransferDirection = 'upload' | 'download'

export type TransferStatus =
  | 'queued'
  | 'active'
  | 'done'
  | 'error'
  | 'cancelled'

export interface TransferTask {
  id: string
  sessionId: string
  direction: TransferDirection
  name: string
  localPath: string
  remotePath: string
  isDirectory: boolean
  bytes: number
  total: number
  status: TransferStatus
  error?: string
  startedAt: number
  finishedAt?: number
  /** Bytes per second, averaged over the transfer so far. */
  rate: number
}

// --- Tailscale --------------------------------------------------------------

export interface TailscalePeer {
  id: string
  hostName: string
  dnsName: string
  ips: string[]
  os: string
  online: boolean
  lastSeen?: string
  exitNode: boolean
  self: boolean
  tags: string[]
}

export interface TailscaleStatus {
  available: boolean
  /** Why Tailscale could not be queried, when available is false. */
  reason?: string
  backendState?: string
  version?: string
  magicDnsSuffix?: string
  self?: TailscalePeer
  peers: TailscalePeer[]
}

// --- Screenshots ------------------------------------------------------------

export type ScreenshotSource = 'viewer' | 'remote'

export interface Screenshot {
  id: string
  file: string
  connectionId: string
  connectionName: string
  displayId?: string
  monitorName?: string
  source: ScreenshotSource
  width: number
  height: number
  bytes: number
  takenAt: number
}

// --- Preferences ------------------------------------------------------------

/**
 * Every selectable theme. 'system' follows the OS light/dark setting and
 * resolves to 'light' or 'dark'; the rest are explicit.
 */
export type ThemeName =
  | 'dark'
  | 'light'
  | 'system'
  | 'oled'
  | 'matrix'
  | 'amber'
  | 'nord'
  | 'gruvbox'
  | 'synthwave'

export interface Preferences {
  theme: ThemeName
  screenshotDir: string
  /** Confirm before overwriting during file transfers. */
  confirmOverwrite: boolean
  /** Default values applied to newly created connections. */
  defaultSshUsername: string
  defaultPrivateKeyPath: string
  /** Probe the remote for displays automatically after SSH connects. */
  autoProbeDisplays: boolean
  /** Maximum simultaneous SFTP transfers. */
  maxConcurrentTransfers: number
  sidebarWidth: number
  /**
   * Daily log collection. Off by default: it opens an SSH session to every
   * saved host on a timer, which is not something to start doing silently.
   */
  logCollectionEnabled: boolean
  logDir: string
  /** Day folders older than this are deleted after each run. 0 keeps everything. */
  logRetentionDays: number
}

export type LogHostStatus = 'ok' | 'empty' | 'skipped' | 'error'

export interface LogFileResult {
  name: string
  bytes: number
  /** Why this source produced nothing, when it produced nothing. */
  note?: string
}

export interface LogHostResult {
  connectionId: string
  name: string
  host: string
  status: LogHostStatus
  /** Folder the files were written to, when any were. */
  dir?: string
  /** Why it was skipped, empty or failed. */
  detail?: string
  files: LogFileResult[]
}

export interface LogCollectionRun {
  startedAt: string
  finishedAt: string
  /** Local calendar day, YYYY-MM-DD. */
  day: string
  dir: string
  trigger: 'manual' | 'scheduled'
  results: LogHostResult[]
}

export interface LogCollectionState {
  running: boolean
  dir: string
  runs: LogCollectionRun[]
}

// --- IPC results ------------------------------------------------------------

export type Result<T> = { ok: true; value: T } | { ok: false; error: string }

// --- Main -> renderer events ------------------------------------------------

export interface SshStatusEvent {
  sessionId: string
  connectionId: string
  status: SessionStatus
  error?: string
}

export interface SshDataEvent {
  sessionId: string
  /** Base64-encoded bytes from the remote shell. */
  data: string
}

export interface TransferProgressEvent {
  task: TransferTask
}

export interface KeyboardInteractivePromptEvent {
  sessionId: string
  requestId: string
  name: string
  instructions: string
  prompts: { prompt: string; echo: boolean }[]
}

// --- Updates ----------------------------------------------------------------

/**
 * Where the update flow currently stands.
 *
 * `unsupported` is deliberately distinct from `error`: a development build or
 * an app packaged without a publish provider has no update feed at all, which
 * is a configuration fact rather than a failure, and the UI says so plainly
 * instead of showing a scary message.
 */
export type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'current'
  | 'error'
  | 'unsupported'

export interface UpdateRelease {
  version: string
  releaseDate?: string
  /** Markdown or HTML from the GitHub release body, when present. */
  releaseNotes?: string
  /** Size of the installer in bytes, when the manifest reports it. */
  size?: number
}

export interface UpdateProgress {
  percent: number
  transferred: number
  total: number
  bytesPerSecond: number
}

export interface UpdateState {
  phase: UpdatePhase
  currentVersion: string
  /** Set once a check finds a newer version. */
  release?: UpdateRelease
  /** Set while downloading. */
  progress?: UpdateProgress
  /** Set when phase is 'error'. */
  error?: string
  /** Set when phase is 'unsupported', explaining why. */
  reason?: string
  /** Epoch millis of the last completed check. */
  lastCheckedAt?: number
}
