import { EventEmitter } from 'node:events'
import { mkdirSync, writeFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { connectionStore } from '../store/connections'
import { prefsStore } from '../store/prefs'
import { vault } from '../store/vault'
import { sshManager } from '../ssh/manager'
import { encodePowerShell } from '../ssh/probeScripts'
import { tailscaleStatus } from '../tailscale'
import { presenceFor } from '../../shared/tailscalePresence'
import { dayFolder, foldersToPrune, hostSegment, linuxSources, windowsSources } from './sources'
import type { Connection, LogCollectionRun, LogHostResult } from '../../shared/types'
import { JsonFile } from '../store/jsonFile'
import { LOG_RUNS_FILE } from '../store/paths'

/** How long one host gets before the run moves on without it. */
const HOST_TIMEOUT_MS = 180_000

/** How long a single command gets. */
const COMMAND_TIMEOUT_MS = 60_000

/** Hours of history requested from each source. */
const SINCE_HOURS = 25

/**
 * Why a host cannot be collected from without a person present.
 *
 * Checked before connecting rather than after failing, because the SSH session
 * answers an unexpected keyboard-interactive prompt by asking the UI and then
 * waiting -- which for an unattended run means waiting forever. A host that
 * would need typing is skipped with a reason the user can act on.
 */
function unattendedBlocker(connection: Connection): string | null {
  if (!connection.ssh.enabled) return 'SSH is not enabled for this host.'
  if (!connection.ssh.username) return 'No SSH username is set.'

  switch (connection.ssh.authMethod) {
    case 'agent':
      return null
    case 'key':
      // An encrypted key with no saved passphrase makes ssh2 fail rather than
      // prompt, so it is an error the run can report, not a hang to avoid.
      return connection.ssh.privateKeyPath ? null : 'No private key is set.'
    case 'password':
      return vault.get(connection.id, 'sshPassword')
        ? null
        : 'No saved password, and an unattended run cannot ask for one.'
    default:
      return null
  }
}

function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err) => {
        clearTimeout(timer)
        reject(err)
      }
    )
  })
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Resolve 'auto' against what the host actually reported, defaulting to Linux. */
function targetOs(connection: Connection): 'windows' | 'unix' {
  return connection.remoteOs === 'windows' ? 'windows' : 'unix'
}

export class LogCollector extends EventEmitter {
  private running = false
  private runs = new JsonFile<LogCollectionRun[]>(
    LOG_RUNS_FILE,
    () => [],
    (raw) => (Array.isArray(raw) ? (raw as LogCollectionRun[]) : [])
  )

  /** Where logs are written; the preference, or a default beside the app data. */
  dir(): string {
    return prefsStore.get().logDir
  }

  history(): LogCollectionRun[] {
    return this.runs.read()
  }

  isRunning(): boolean {
    return this.running
  }

  /**
   * Collect from every saved host, writing one folder per day.
   *
   * Hosts are done one at a time on purpose. The alternative is several
   * concurrent SSH sessions all pulling multi-megabyte journals, which on a
   * tailnet shared with a live desktop session is exactly the wrong thing to
   * do to the link the user is working over.
   */
  async collectAll(trigger: 'manual' | 'scheduled'): Promise<LogCollectionRun> {
    if (this.running) throw new Error('A log collection is already running.')
    this.running = true
    this.emit('change')

    const startedAt = new Date()
    const day = dayFolder(startedAt)
    const root = join(this.dir(), day)

    // Presence is advisory: if Tailscale is unavailable the run still goes
    // ahead and lets the connection attempt decide.
    const status = await tailscaleStatus().catch(() => null)

    const results: LogHostResult[] = []
    for (const connection of connectionStore.list()) {
      results.push(await this.collectOne(connection, root, status))
      this.emit('progress', { day, results: [...results] })
    }

    const run: LogCollectionRun = {
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      day,
      dir: root,
      trigger,
      results
    }

    // Newest first, and only the last 30 runs: this is a status display, not a
    // second copy of the logs.
    this.runs.update((all) => [run, ...all].slice(0, 30))
    this.prune()
    this.running = false
    this.emit('change')
    return run
  }

  private async collectOne(
    connection: Connection,
    root: string,
    status: Awaited<ReturnType<typeof tailscaleStatus>> | null
  ): Promise<LogHostResult> {
    const base: LogHostResult = {
      connectionId: connection.id,
      name: connection.name,
      host: connection.host,
      status: 'ok',
      files: []
    }

    const blocker = unattendedBlocker(connection)
    if (blocker) return { ...base, status: 'skipped', detail: blocker }

    const presence = presenceFor(connection.host, status)
    if (presence.state === 'offline') {
      return {
        ...base,
        status: 'skipped',
        detail: presence.lastSeen
          ? `Offline on Tailscale; last seen ${new Date(presence.lastSeen).toLocaleString()}.`
          : 'Offline on Tailscale.'
      }
    }

    // Only disconnect what this run opened. A session the user is working in
    // must survive the collection.
    const preexisting = sshManager.forConnection(connection.id)
    let openedHere: string | null = null

    try {
      return await withTimeout(
        (async () => {
          const info = await sshManager.connect(connection.id)
          if (!preexisting) openedHere = info.sessionId
          const session = sshManager.require(info.sessionId)

          const dir = join(root, hostSegment(connection.host))
          mkdirSync(dir, { recursive: true })

          const windows = targetOs(connection) === 'windows'
          const sources = windows ? windowsSources(SINCE_HOURS) : linuxSources(SINCE_HOURS)
          const files: LogHostResult['files'] = []

          for (const source of sources) {
            const command = windows
              ? `powershell -NoProfile -NonInteractive -EncodedCommand ${encodePowerShell(
                  source.command
                )}`
              : source.command

            try {
              const result = await session.exec(command, COMMAND_TIMEOUT_MS)
              const body = result.stdout.trim()
              if (!body) {
                // Report why, not just that there is nothing. "Permission
                // denied" and "this host has no X server" are different
                // answers, and only one of them is worth acting on.
                const why = result.stderr.trim().split(/\r?\n/)[0]
                files.push({
                  name: source.name,
                  bytes: 0,
                  note: why || 'nothing to collect'
                })
                continue
              }
              const path = join(dir, `${source.name}.log`)
              writeFileSync(path, `${body}\n`, 'utf8')
              files.push({ name: source.name, bytes: Buffer.byteLength(body, 'utf8') })
            } catch (err) {
              files.push({ name: source.name, bytes: 0, note: errorText(err) })
            }
          }

          const collected = files.filter((f) => f.bytes > 0).length
          return {
            ...base,
            status: collected > 0 ? ('ok' as const) : ('empty' as const),
            dir,
            files,
            detail: collected > 0 ? undefined : 'Connected, but every source was empty.'
          }
        })(),
        HOST_TIMEOUT_MS,
        `Timed out after ${HOST_TIMEOUT_MS / 1000}s.`
      )
    } catch (err) {
      return { ...base, status: 'error', detail: errorText(err) }
    } finally {
      if (openedHere) sshManager.disconnect(openedHere)
    }
  }

  /** Delete day folders past the retention window. */
  prune(): string[] {
    const { logRetentionDays } = prefsStore.get()
    const root = this.dir()
    let names: string[]
    try {
      names = readdirSync(root).filter((name) => {
        try {
          return statSync(join(root, name)).isDirectory()
        } catch {
          return false
        }
      })
    } catch {
      return []
    }

    const doomed = foldersToPrune(names, logRetentionDays, new Date())
    for (const name of doomed) {
      try {
        rmSync(join(root, name), { recursive: true, force: true })
      } catch {
        // A folder open in Explorer cannot be removed on Windows; it will be
        // caught by the next run rather than failing this one.
      }
    }
    return doomed
  }
}

export const logCollector = new LogCollector()
