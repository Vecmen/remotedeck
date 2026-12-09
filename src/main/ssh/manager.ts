import { EventEmitter } from 'events'
import { randomUUID } from 'crypto'
import { readFileSync } from 'fs'
import { Client } from 'ssh2'
import type { ClientChannel, SFTPWrapper, ConnectConfig } from 'ssh2'
import { connectionStore } from '../store/connections'
import { vault } from '../store/vault'
import { knownHosts } from './knownHosts'
import type { Connection, SessionStatus, SshSessionInfo } from '@shared/types'

/** Where to look for a running SSH agent, per platform. */
function agentSocket(): string | undefined {
  if (process.env.SSH_AUTH_SOCK) return process.env.SSH_AUTH_SOCK
  if (process.platform === 'win32') {
    // Windows OpenSSH agent service. "pageant" is handled by ssh2 directly if
    // PuTTY's agent is what the user runs, but the OpenSSH pipe is the default
    // on modern Windows installs.
    return '\\\\.\\pipe\\openssh-ssh-agent'
  }
  return undefined
}

export interface ExecResult {
  code: number | null
  signal?: string
  stdout: string
  stderr: string
}

interface ShellHandle {
  id: string
  channel: ClientChannel
}

/**
 * One live SSH connection, plus everything multiplexed over it:
 * interactive shells, an SFTP subsystem, exec channels for probing, and
 * direct-tcpip channels used to tunnel RFB.
 */
export class SshSession extends EventEmitter {
  readonly id = randomUUID()
  readonly client = new Client()
  status: SessionStatus = 'idle'
  error?: string
  homeDir?: string

  private sftpPromise: Promise<SFTPWrapper> | null = null
  private shells = new Map<string, ShellHandle>()
  private closed = false

  constructor(readonly connection: Connection) {
    super()
  }

  get info(): SshSessionInfo {
    return {
      sessionId: this.id,
      connectionId: this.connection.id,
      status: this.status,
      error: this.error,
      homeDir: this.homeDir
    }
  }

  private setStatus(status: SessionStatus, error?: string): void {
    this.status = status
    this.error = error
    this.emit('status', this.info)
  }

  private buildConfig(): ConnectConfig {
    const { ssh } = this.connection
    const secrets = vault.getAll(this.connection.id)

    const config: ConnectConfig = {
      host: this.connection.host,
      port: ssh.port,
      username: ssh.username,
      readyTimeout: 20_000,
      keepaliveInterval: ssh.keepaliveInterval > 0 ? ssh.keepaliveInterval * 1000 : 0,
      // Tailscale often means we talk to a device that just woke up; retry the
      // TCP connect a couple of times before giving up.
      hostVerifier: (key: Buffer) => {
        const verdict = knownHosts.check(this.connection.host, ssh.port, key)
        if (verdict.kind === 'trusted') return true
        if (verdict.kind === 'new') {
          knownHosts.trust(this.connection.host, ssh.port, key, 'ssh-host-key')
          this.emit('hostKeyTrusted', { fingerprint: verdict.fingerprint })
          return true
        }
        // A changed key is either a legitimate rebuild or a real attack. Refuse
        // and make the user clear it deliberately from the connection editor.
        this.error =
          `Host key for ${this.connection.host} has CHANGED.\n` +
          `Expected ${verdict.expected}\nGot      ${verdict.actual}\n` +
          'If you rebuilt this machine, clear its saved host key in the connection settings.'
        return false
      }
    }

    switch (ssh.authMethod) {
      case 'agent': {
        const sock = agentSocket()
        if (!sock) {
          throw new Error(
            'No SSH agent found. Start the OpenSSH Authentication Agent service, ' +
              'or switch this connection to key or password authentication.'
          )
        }
        config.agent = sock
        config.agentForward = false
        break
      }
      case 'key': {
        if (!ssh.privateKeyPath) throw new Error('No private key file is configured.')
        try {
          config.privateKey = readFileSync(ssh.privateKeyPath)
        } catch (err) {
          throw new Error(
            `Could not read private key ${ssh.privateKeyPath}: ${(err as Error).message}`
          )
        }
        if (secrets.sshPassphrase) config.passphrase = secrets.sshPassphrase
        break
      }
      case 'password': {
        if (!secrets.sshPassword) {
          throw new Error('No saved password for this connection.')
        }
        config.password = secrets.sshPassword
        break
      }
    }

    return config
  }

  connect(): Promise<void> {
    this.setStatus('connecting')

    return new Promise<void>((resolve, reject) => {
      let settled = false
      const finish = (err?: Error) => {
        if (settled) return
        settled = true
        if (err) {
          this.setStatus('error', err.message)
          reject(err)
        } else {
          resolve()
        }
      }

      let config: ConnectConfig
      try {
        config = this.buildConfig()
      } catch (err) {
        finish(err as Error)
        return
      }

      this.client.on('ready', () => {
        this.setStatus('connected')
        connectionStore.touch(this.connection.id)
        // Resolve the home directory up front so the file manager has a
        // sensible starting point even on hosts with an unusual layout.
        this.exec('printf %s "$HOME"')
          .then((res) => {
            const home = res.stdout.trim()
            this.homeDir = home || undefined
          })
          .catch(() => undefined)
          .finally(() => finish())
      })

      this.client.on('error', (err) => {
        // Prefer the richer host-key message when we set one.
        const message = this.error?.includes('host key') ? this.error : err.message
        finish(new Error(message))
        if (settled) this.setStatus('error', message)
      })

      this.client.on('end', () => {
        if (!this.closed) this.setStatus('disconnected')
      })

      this.client.on('close', () => {
        if (!this.closed) this.setStatus('disconnected')
      })

      this.client.on(
        'keyboard-interactive',
        (name, instructions, _lang, prompts, finishPrompt) => {
          // Many Linux hosts answer password auth through keyboard-interactive.
          // Use the saved password when we have one; otherwise ask the UI.
          const saved = vault.get(this.connection.id, 'sshPassword')
          if (saved && prompts.length === 1 && /password/i.test(prompts[0].prompt)) {
            finishPrompt([saved])
            return
          }
          const requestId = randomUUID()
          this.emit('prompt', {
            sessionId: this.id,
            requestId,
            name,
            instructions,
            prompts: prompts.map((p) => ({ prompt: p.prompt, echo: p.echo }))
          })
          this.once(`prompt:${requestId}`, (answers: string[]) => finishPrompt(answers))
        }
      )

      this.client.connect({ ...config, tryKeyboard: true })
    })
  }

  /** Run a command to completion and collect its output. */
  exec(command: string, timeoutMs = 20_000): Promise<ExecResult> {
    return new Promise((resolve, reject) => {
      if (this.status !== 'connected' && this.status !== 'connecting') {
        reject(new Error('SSH session is not connected.'))
        return
      }
      this.client.exec(command, { pty: false }, (err, stream) => {
        if (err) {
          reject(err)
          return
        }
        let stdout = ''
        let stderr = ''
        let code: number | null = null
        let signal: string | undefined

        const timer = setTimeout(() => {
          stream.close()
          reject(new Error(`Command timed out after ${timeoutMs}ms: ${command}`))
        }, timeoutMs)

        stream.on('data', (d: Buffer) => {
          stdout += d.toString('utf8')
        })
        stream.stderr.on('data', (d: Buffer) => {
          stderr += d.toString('utf8')
        })
        stream.on('exit', (c: number | null, s?: string) => {
          code = c
          signal = s
        })
        stream.on('close', () => {
          clearTimeout(timer)
          resolve({ code, signal, stdout, stderr })
        })
      })
    })
  }

  /** Open an interactive shell; output is emitted as `shell:data`. */
  openShell(cols: number, rows: number): Promise<string> {
    return new Promise((resolve, reject) => {
      this.client.shell(
        { term: 'xterm-256color', cols, rows },
        (err, channel) => {
          if (err) {
            reject(err)
            return
          }
          const id = randomUUID()
          this.shells.set(id, { id, channel })
          channel.on('data', (data: Buffer) => {
            this.emit('shell:data', { shellId: id, data })
          })
          channel.stderr.on('data', (data: Buffer) => {
            this.emit('shell:data', { shellId: id, data })
          })
          channel.on('close', () => {
            this.shells.delete(id)
            this.emit('shell:closed', { shellId: id })
          })
          resolve(id)
        }
      )
    })
  }

  writeShell(shellId: string, data: string): void {
    this.shells.get(shellId)?.channel.write(data)
  }

  resizeShell(shellId: string, cols: number, rows: number): void {
    this.shells.get(shellId)?.channel.setWindow(rows, cols, 0, 0)
  }

  closeShell(shellId: string): void {
    const handle = this.shells.get(shellId)
    if (!handle) return
    handle.channel.close()
    this.shells.delete(shellId)
  }

  /** Lazily open and cache the SFTP subsystem. */
  sftp(): Promise<SFTPWrapper> {
    if (!this.sftpPromise) {
      this.sftpPromise = new Promise<SFTPWrapper>((resolve, reject) => {
        this.client.sftp((err, sftp) => {
          if (err) {
            this.sftpPromise = null
            reject(err)
            return
          }
          sftp.on('close', () => {
            this.sftpPromise = null
          })
          resolve(sftp)
        })
      })
    }
    return this.sftpPromise
  }

  /**
   * Open a direct-tcpip channel to a port on the remote side. Used to carry
   * RFB traffic inside the SSH connection so nothing listens on the network.
   */
  forwardOut(remoteHost: string, remotePort: number): Promise<ClientChannel> {
    return new Promise((resolve, reject) => {
      this.client.forwardOut('127.0.0.1', 0, remoteHost, remotePort, (err, channel) => {
        if (err) reject(err)
        else resolve(channel)
      })
    })
  }

  answerPrompt(requestId: string, answers: string[]): void {
    this.emit(`prompt:${requestId}`, answers)
  }

  dispose(): void {
    this.closed = true
    for (const { channel } of this.shells.values()) {
      try {
        channel.close()
      } catch {
        /* ignore */
      }
    }
    this.shells.clear()
    this.sftpPromise = null
    try {
      this.client.end()
    } catch {
      /* ignore */
    }
    this.setStatus('disconnected')
    this.removeAllListeners()
  }
}

/** Process-wide registry of live SSH sessions, keyed by session id. */
class SshManager extends EventEmitter {
  private sessions = new Map<string, SshSession>()
  /** connectionId -> sessionId, so repeat connects reuse one channel. */
  private byConnection = new Map<string, string>()

  async connect(connectionId: string): Promise<SshSessionInfo> {
    const existing = this.forConnection(connectionId)
    if (existing && existing.status === 'connected') return existing.info

    const connection = connectionStore.require(connectionId)
    if (!connection.ssh.enabled) {
      throw new Error(`SSH is disabled for "${connection.name}".`)
    }
    if (!connection.ssh.username) {
      throw new Error(`No SSH username is set for "${connection.name}".`)
    }

    const session = new SshSession(connection)
    this.sessions.set(session.id, session)
    this.byConnection.set(connectionId, session.id)

    session.on('status', (info: SshSessionInfo) => {
      this.emit('status', info)
      if (info.status === 'disconnected' || info.status === 'error') {
        this.sessions.delete(session.id)
        if (this.byConnection.get(connectionId) === session.id) {
          this.byConnection.delete(connectionId)
        }
      }
    })
    session.on('shell:data', (payload: { shellId: string; data: Buffer }) =>
      this.emit('shell:data', { sessionId: session.id, ...payload })
    )
    session.on('shell:closed', (payload: { shellId: string }) =>
      this.emit('shell:closed', { sessionId: session.id, ...payload })
    )
    session.on('prompt', (payload) => this.emit('prompt', payload))

    try {
      await session.connect()
    } catch (err) {
      this.sessions.delete(session.id)
      this.byConnection.delete(connectionId)
      throw err
    }
    return session.info
  }

  get(sessionId: string): SshSession | undefined {
    return this.sessions.get(sessionId)
  }

  require(sessionId: string): SshSession {
    const session = this.sessions.get(sessionId)
    if (!session) throw new Error('That SSH session is no longer open.')
    return session
  }

  forConnection(connectionId: string): SshSession | undefined {
    const id = this.byConnection.get(connectionId)
    return id ? this.sessions.get(id) : undefined
  }

  /** Connect if needed, then return the live session. */
  async ensure(connectionId: string): Promise<SshSession> {
    const existing = this.forConnection(connectionId)
    if (existing && existing.status === 'connected') return existing
    const info = await this.connect(connectionId)
    return this.require(info.sessionId)
  }

  list(): SshSessionInfo[] {
    return [...this.sessions.values()].map((s) => s.info)
  }

  disconnect(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    this.sessions.delete(sessionId)
    if (this.byConnection.get(session.connection.id) === sessionId) {
      this.byConnection.delete(session.connection.id)
    }
    session.dispose()
  }

  disposeAll(): void {
    for (const id of [...this.sessions.keys()]) this.disconnect(id)
  }
}

export const sshManager = new SshManager()
