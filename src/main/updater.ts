/**
 * Update checking and installation, on top of electron-updater.
 *
 * Deliberately manual: `autoDownload` is off so a check only ever asks the feed
 * what exists, and nothing is fetched until the user says so. `autoInstallOnAppQuit`
 * is on, so a downloaded update lands the next time RemoteDeck closes rather
 * than tearing down live VNC sessions and SSH tunnels under the user.
 *
 * The feed itself is baked in at build time by electron-builder, which writes
 * `app-update.yml` into the packaged resources from the `publish` block in
 * electron-builder.yml. A development build has no such file, which is why
 * `unsupported` exists as a distinct phase.
 */
import { app } from 'electron'
import { EventEmitter } from 'events'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import electronUpdater from 'electron-updater'
import type { UpdateInfo, ProgressInfo } from 'electron-updater'
import { parseFeedDescription } from './updateFeed'
import type { UpdateRelease, UpdateState } from '@shared/types'

// electron-updater is CommonJS and its named exports are not reliably picked up
// by the ESM interop, so reach through the default export.
const { autoUpdater } = electronUpdater

/** Where electron-builder writes the generated feed configuration. */
function updateConfigPath(): string {
  return join(process.resourcesPath, 'app-update.yml')
}

/**
 * Describe the configured feed so the Settings pane can show what the app is
 * actually pointed at. A missing or unreadable file degrades to undefined
 * rather than throwing during a status read.
 */
function describeFeed(): string | undefined {
  try {
    const file = updateConfigPath()
    if (!existsSync(file)) return undefined
    return parseFeedDescription(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

function toRelease(info: UpdateInfo): UpdateRelease {
  // releaseNotes is string | ReleaseNoteInfo[] | null depending on provider.
  let notes: string | undefined
  if (typeof info.releaseNotes === 'string') {
    notes = info.releaseNotes
  } else if (Array.isArray(info.releaseNotes)) {
    notes = info.releaseNotes
      .map((n) => (typeof n.note === 'string' ? n.note : ''))
      .filter(Boolean)
      .join('\n\n')
  }

  // `files` carries the installer entry; the first one is the NSIS target.
  const size = info.files?.[0]?.size

  return {
    version: info.version,
    releaseDate: info.releaseDate,
    releaseNotes: notes,
    size: typeof size === 'number' ? size : undefined
  }
}

class UpdateController extends EventEmitter {
  private state: UpdateState
  private wired = false

  constructor() {
    super()
    this.state = {
      phase: 'idle',
      currentVersion: app.getVersion()
    }
  }

  /**
   * Why updates cannot run, or null when they can. Checked on every entry point
   * rather than once at startup, so the reason is always current.
   */
  private blockedReason(): string | null {
    if (!app.isPackaged) {
      return 'Updates only work in an installed build — this is a development run.'
    }
    if (!existsSync(updateConfigPath())) {
      return 'This build has no update feed configured (no publish provider was set when it was packaged).'
    }
    return null
  }

  private set(patch: Partial<UpdateState>): UpdateState {
    this.state = { ...this.state, ...patch, currentVersion: app.getVersion() }
    this.emit('change', this.state)
    return this.state
  }

  private wire(): void {
    if (this.wired) return
    this.wired = true

    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = true
    // electron-updater's logger is optional; route it to the console so update
    // problems show up in the same place as every other main-process message.
    autoUpdater.logger = {
      info: (m: unknown) => console.log('[updater]', m),
      warn: (m: unknown) => console.warn('[updater]', m),
      error: (m: unknown) => console.error('[updater]', m),
      debug: () => {}
    }

    autoUpdater.on('download-progress', (p: ProgressInfo) => {
      this.set({
        phase: 'downloading',
        progress: {
          percent: p.percent,
          transferred: p.transferred,
          total: p.total,
          bytesPerSecond: p.bytesPerSecond
        }
      })
    })

    autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
      this.set({ phase: 'downloaded', release: toRelease(info), progress: undefined })
    })

    autoUpdater.on('error', (err: Error) => {
      this.set({ phase: 'error', error: err.message, progress: undefined })
    })
  }

  current(): UpdateState {
    const reason = this.blockedReason()
    if (reason) {
      return { ...this.state, phase: 'unsupported', reason, feed: describeFeed() }
    }
    return { ...this.state, feed: describeFeed() }
  }

  async check(): Promise<UpdateState> {
    const reason = this.blockedReason()
    if (reason) return this.set({ phase: 'unsupported', reason, feed: describeFeed() })

    this.wire()
    this.set({ phase: 'checking', error: undefined, reason: undefined })

    try {
      const result = await autoUpdater.checkForUpdates()
      const lastCheckedAt = Date.now()

      // checkForUpdates resolves null when the updater declines to run at all.
      if (!result) {
        return this.set({ phase: 'current', lastCheckedAt, feed: describeFeed() })
      }

      // electron-updater reports the newest release whether or not it is newer
      // than what is installed, so compare before claiming an update exists.
      const newer = result.isUpdateAvailable
      return this.set({
        phase: newer ? 'available' : 'current',
        release: newer ? toRelease(result.updateInfo) : undefined,
        lastCheckedAt,
        feed: describeFeed()
      })
    } catch (err) {
      return this.set({
        phase: 'error',
        error: err instanceof Error ? err.message : String(err),
        lastCheckedAt: Date.now(),
        feed: describeFeed()
      })
    }
  }

  async download(): Promise<UpdateState> {
    const reason = this.blockedReason()
    if (reason) return this.set({ phase: 'unsupported', reason, feed: describeFeed() })
    if (this.state.phase !== 'available') {
      throw new Error('No update is waiting to be downloaded — check for updates first.')
    }

    this.wire()
    this.set({ phase: 'downloading', error: undefined })
    try {
      await autoUpdater.downloadUpdate()
      // 'update-downloaded' normally sets the final state. Re-read through an
      // explicitly typed local: the guard above narrowed `this.state.phase` to
      // 'available', and TypeScript keeps that narrowing across the await even
      // though the event handler has since replaced the state.
      const after: UpdateState = this.state
      return after.phase === 'downloading'
        ? this.set({ phase: 'downloaded', progress: undefined })
        : after
    } catch (err) {
      return this.set({
        phase: 'error',
        error: err instanceof Error ? err.message : String(err),
        progress: undefined
      })
    }
  }

  /**
   * Quit and install. `before-quit` runs the app's own shutdown first, so SSH
   * sessions and VNC bridges close cleanly before the installer takes over.
   */
  installNow(): void {
    if (this.state.phase !== 'downloaded') {
      throw new Error('No downloaded update is ready to install.')
    }
    // isSilent: run the NSIS installer without the wizard, since the user has
    // already agreed to this update. isForceRunAfter: reopen RemoteDeck after.
    setImmediate(() => autoUpdater.quitAndInstall(true, true))
  }
}

export const updater = new UpdateController()
