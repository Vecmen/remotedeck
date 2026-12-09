import { app } from 'electron'
import { join } from 'path'
import { mkdirSync } from 'fs'

/** Resolve a path inside the per-user application data directory. */
export function userDataPath(...parts: string[]): string {
  return join(app.getPath('userData'), ...parts)
}

export const CONNECTIONS_FILE = () => userDataPath('connections.json')
export const PREFS_FILE = () => userDataPath('preferences.json')
export const VAULT_FILE = () => userDataPath('vault.bin')
export const SCREENSHOT_INDEX_FILE = () => userDataPath('screenshots.json')
export const LOG_RUNS_FILE = () => userDataPath('log-runs.json')

/** Default directory for captured screenshots. */
export function defaultScreenshotDir(): string {
  return join(app.getPath('pictures'), 'RemoteDeck')
}

/**
 * Default home for collected logs. Under Documents rather than the app's own
 * data folder: these exist to be opened, searched and sent to somebody when
 * something has gone wrong, which is hard if they are buried in AppData.
 */
export function defaultLogDir(): string {
  return join(app.getPath('documents'), 'RemoteDeck', 'Logs')
}

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true })
  return dir
}
