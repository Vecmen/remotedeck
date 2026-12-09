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

/** Default directory for captured screenshots. */
export function defaultScreenshotDir(): string {
  return join(app.getPath('pictures'), 'RemoteDeck')
}

export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true })
  return dir
}
