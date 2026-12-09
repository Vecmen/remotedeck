/** Every IPC channel name, in one place so main and preload cannot drift. */
export const CH = {
  // Connections
  connectionsList: 'connections:list',
  connectionsCreate: 'connections:create',
  connectionsUpdate: 'connections:update',
  connectionsDelete: 'connections:delete',
  connectionsDuplicate: 'connections:duplicate',
  connectionsTouch: 'connections:touch',
  connectionsImportTailscale: 'connections:importTailscale',

  // Secrets
  secretsSet: 'secrets:set',
  secretsClear: 'secrets:clear',
  secretsAvailable: 'secrets:available',
  /**
   * Returns ONLY the saved VNC password for one connection. noVNC runs in the
   * renderer and performs the RFB auth handshake itself, so this one secret has
   * to cross the bridge. SSH secrets never do.
   */
  secretsVncPassword: 'secrets:vncPassword',

  // Preferences
  prefsGet: 'prefs:get',
  prefsSet: 'prefs:set',

  // SSH
  sshConnect: 'ssh:connect',
  sshDisconnect: 'ssh:disconnect',
  sshExec: 'ssh:exec',
  sshShellOpen: 'ssh:shell:open',
  sshShellWrite: 'ssh:shell:write',
  sshShellResize: 'ssh:shell:resize',
  sshShellClose: 'ssh:shell:close',
  sshAnswerPrompt: 'ssh:answerPrompt',
  sshSessions: 'ssh:sessions',

  // Remote probing
  probeRun: 'probe:run',

  // VNC bridge
  vncOpen: 'vnc:open',
  vncClose: 'vnc:close',

  // SFTP / local files
  sftpList: 'sftp:list',
  sftpMkdir: 'sftp:mkdir',
  sftpRename: 'sftp:rename',
  sftpDelete: 'sftp:delete',
  sftpChmod: 'sftp:chmod',
  sftpStat: 'sftp:stat',
  sftpRealpath: 'sftp:realpath',
  localList: 'local:list',
  localMkdir: 'local:mkdir',
  localRename: 'local:rename',
  localDelete: 'local:delete',
  localHome: 'local:home',
  localReveal: 'local:reveal',

  // Transfers
  transferUpload: 'transfer:upload',
  transferDownload: 'transfer:download',
  transferCancel: 'transfer:cancel',
  transferList: 'transfer:list',
  transferClearFinished: 'transfer:clearFinished',

  // Tailscale
  tailscaleStatus: 'tailscale:status',

  // Screenshots
  screenshotSaveViewer: 'screenshot:saveViewer',
  screenshotCaptureRemote: 'screenshot:captureRemote',
  screenshotList: 'screenshot:list',
  screenshotDelete: 'screenshot:delete',
  screenshotRead: 'screenshot:read',
  screenshotReveal: 'screenshot:reveal',
  screenshotChooseDir: 'screenshot:chooseDir',

  // Dialogs
  dialogPickKey: 'dialog:pickKey',
  dialogPickFiles: 'dialog:pickFiles',
  dialogPickDirectory: 'dialog:pickDirectory',

  // App
  appInfo: 'app:info',
  appOpenExternal: 'app:openExternal',

  /**
   * Clipboard, via the main process rather than navigator.clipboard. Reading
   * the clipboard from a renderer needs the clipboard-read permission, which is
   * not reliably granted; Electron's own module always works and keeps the
   * behaviour identical for the terminal and the VNC viewer.
   */
  clipboardRead: 'clipboard:read',
  clipboardWrite: 'clipboard:write',

  // Log collection
  logsState: 'logs:state',
  logsCollectNow: 'logs:collectNow',
  logsOpenFolder: 'logs:openFolder',
  logsChooseFolder: 'logs:chooseFolder',

  // Updates
  updateState: 'update:state',
  updateCheck: 'update:check',
  updateDownload: 'update:download',
  updateInstall: 'update:install'
} as const

/** Main -> renderer push events. */
export const EV = {
  sshStatus: 'ev:ssh:status',
  sshData: 'ev:ssh:data',
  sshShellClosed: 'ev:ssh:shellClosed',
  sshPrompt: 'ev:ssh:prompt',
  transferProgress: 'ev:transfer:progress',
  probeResult: 'ev:probe:result',
  updateState: 'ev:update:state',
  logsState: 'ev:logs:state'
} as const
