import { createServer, type Server as HttpServer } from 'http'
import { randomBytes, randomUUID } from 'crypto'
import { WebSocketServer, type WebSocket } from 'ws'
import type { Duplex } from 'stream'

/**
 * noVNC speaks RFB over a WebSocket; a VNC server speaks it over raw TCP. This
 * is the shim between them.
 *
 * It listens on an ephemeral loopback-only port and, when a client connects
 * with the right token, calls `openUpstream` and pipes the two streams
 * together. What the upstream is — a plain TCP socket, or an SSH direct-tcpip
 * channel — is the caller's business, which keeps this class free of any
 * Electron or ssh2 dependency and testable on its own.
 *
 * The URL carries 192 bits of random token, so another process on this machine
 * cannot ride the tunnel even though the port is open locally.
 */
export class WsTcpBridge {
  readonly id = randomUUID()
  private readonly token = randomBytes(24).toString('hex')
  private http: HttpServer | null = null
  private wss: WebSocketServer | null = null
  private upstream: Duplex | null = null
  private ws: WebSocket | null = null
  private claimed = false
  /** Bumped each time a client attaches, so stale handlers go quiet. */
  private generation = 0
  private idleTimer: NodeJS.Timeout | null = null
  private closed = false

  constructor(
    private readonly openUpstream: () => Promise<Duplex>,
    private readonly onClosed: (id: string) => void = () => undefined,
    /** Closes the bridge if no client connects within this long. */
    private readonly idleTimeoutMs = 60_000
  ) {}

  /** Start listening and return the ws:// URL a client should connect to. */
  async start(): Promise<string> {
    this.http = createServer((_req, res) => {
      res.writeHead(404).end()
    })
    this.wss = new WebSocketServer({ noServer: true })

    this.http.on('upgrade', (req, socket, head) => {
      if (req.url !== `/${this.token}`) {
        socket.destroy()
        return
      }
      // A client that remounts opens a fresh WebSocket. Replace the previous
      // pairing rather than refusing; the token still gates who may do this.
      if (this.claimed) this.detach()
      this.claimed = true
      if (this.idleTimer) {
        clearTimeout(this.idleTimer)
        this.idleTimer = null
      }
      this.wss?.handleUpgrade(req, socket, head, (ws) => {
        void this.attach(ws)
      })
    })

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => reject(err)
      this.http?.once('error', onError)
      this.http?.listen(0, '127.0.0.1', () => {
        this.http?.removeListener('error', onError)
        resolve()
      })
    })

    const address = this.http.address()
    if (typeof address === 'string' || address === null) {
      this.close()
      throw new Error('Could not bind the local VNC bridge port.')
    }

    if (this.idleTimeoutMs > 0) {
      this.idleTimer = setTimeout(() => {
        if (!this.claimed) this.close()
      }, this.idleTimeoutMs)
    }

    return `ws://127.0.0.1:${address.port}/${this.token}`
  }

  /** Drop the current pairing without closing the listening server. */
  private detach(): void {
    this.generation += 1
    try {
      this.upstream?.destroy()
    } catch {
      /* ignore */
    }
    this.upstream = null
    try {
      if (this.ws && this.ws.readyState === this.ws.OPEN) this.ws.close(1000, 'Replaced')
    } catch {
      /* ignore */
    }
    this.ws = null
    this.claimed = false
  }

  private async attach(ws: WebSocket): Promise<void> {
    const generation = ++this.generation
    const current = (): boolean => generation === this.generation && !this.closed

    this.ws = ws
    ws.binaryType = 'nodebuffer'

    // Opening the upstream is asynchronous, and `ws` drops messages that
    // arrive before a 'message' listener exists. Pause the socket until every
    // handler is wired, or a client that speaks first loses its opening bytes.
    ws.pause()

    let upstream: Duplex
    try {
      upstream = await this.openUpstream()
    } catch (err) {
      // 1011 = internal error. The reason reaches the client's onclose handler.
      // Resume first: a paused socket never completes the closing handshake,
      // so the client would wait out its close timeout instead of being told.
      ws.resume()
      ws.close(1011, truncateReason((err as Error).message))
      if (current()) this.close()
      return
    }

    if (!current()) {
      upstream.destroy()
      ws.resume()
      return
    }
    this.upstream = upstream

    // Backpressure server -> client: if framed data is piling up unsent, stop
    // reading from the server until the socket catches up.
    const HIGH_WATER = 4 * 1024 * 1024
    upstream.on('data', (chunk: Buffer) => {
      if (ws.readyState !== ws.OPEN) return
      ws.send(chunk, { binary: true }, () => {
        if (upstream.isPaused() && ws.bufferedAmount < HIGH_WATER) upstream.resume()
      })
      if (ws.bufferedAmount > HIGH_WATER) upstream.pause()
    })

    upstream.on('error', (err: Error) => {
      if (ws.readyState === ws.OPEN) ws.close(1011, truncateReason(err.message))
      if (current()) this.close()
    })
    upstream.on('close', () => {
      if (ws.readyState === ws.OPEN) ws.close(1000, 'Remote closed the connection')
      if (current()) this.close()
    })
    upstream.on('end', () => {
      if (ws.readyState === ws.OPEN) ws.close(1000, 'Remote ended the connection')
    })

    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
      const buf = Array.isArray(data)
        ? Buffer.concat(data)
        : Buffer.isBuffer(data)
          ? data
          : Buffer.from(data as ArrayBuffer)
      // Backpressure client -> server: stop reading frames until the upstream
      // has drained, so a slow server cannot grow an unbounded buffer here.
      if (!upstream.write(buf)) ws.pause()
    })
    upstream.on('drain', () => ws.resume())

    ws.on('close', () => {
      if (current()) this.close()
    })
    ws.on('error', () => {
      if (current()) this.close()
    })

    // Everything is wired; let any bytes buffered during the open flow through.
    ws.resume()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    try {
      this.upstream?.destroy()
    } catch {
      /* ignore */
    }
    this.upstream = null
    try {
      if (this.ws && this.ws.readyState === this.ws.OPEN) this.ws.close()
    } catch {
      /* ignore */
    }
    this.ws = null
    try {
      this.wss?.close()
    } catch {
      /* ignore */
    }
    this.wss = null
    try {
      this.http?.close()
    } catch {
      /* ignore */
    }
    this.http = null
    this.onClosed(this.id)
  }
}

/** WebSocket close reasons are capped at 123 bytes by the protocol. */
export function truncateReason(message: string): string {
  const flat = message.replace(/\s+/g, ' ').trim()
  return flat.length > 120 ? `${flat.slice(0, 117)}...` : flat
}
