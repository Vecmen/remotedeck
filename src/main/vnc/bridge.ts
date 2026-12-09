import { Socket } from 'net'
import type { Duplex } from 'stream'
import { WsTcpBridge } from './wsBridge'
import { sshManager } from '../ssh/manager'
import { connectionStore } from '../store/connections'
import type { VncEndpoint } from '@shared/types'

/** Open a plain TCP connection to a VNC server, with a clear timeout message. */
function openTcp(host: string, port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = new Socket()
    socket.setNoDelay(true)
    const timer = setTimeout(() => {
      socket.destroy()
      reject(
        new Error(
          `Timed out connecting to ${host}:${port}. Check the VNC server is running and, ` +
            'if the host is on Tailscale, that it is online.'
        )
      )
    }, 15_000)
    socket.once('connect', () => {
      clearTimeout(timer)
      resolve(socket)
    })
    socket.once('error', (err) => {
      clearTimeout(timer)
      reject(new Error(`Could not reach ${host}:${port}: ${err.message}`))
    })
    socket.connect(port, host)
  })
}

/**
 * Owns the live VNC bridges. Each one carries RFB for a single viewer, either
 * straight over TCP or — the default — inside the host's SSH connection, so the
 * VNC server only has to listen on the remote machine's loopback interface and
 * unencrypted RFB never crosses the network.
 */
class VncBridgeManager {
  private bridges = new Map<string, WsTcpBridge>()

  async open(connectionId: string, port: number, tunnel: boolean): Promise<VncEndpoint> {
    const connection = connectionStore.require(connectionId)

    // Fail fast rather than handing back a URL that dies on first use.
    if (tunnel) {
      if (!connection.ssh.enabled) {
        throw new Error(
          `"${connection.name}" is set to tunnel VNC over SSH, but SSH is disabled for it.`
        )
      }
      await sshManager.ensure(connectionId)
    }

    const openUpstream = async (): Promise<Duplex> => {
      if (tunnel) {
        const session = await sshManager.ensure(connectionId)
        return session.forwardOut('127.0.0.1', port)
      }
      return openTcp(connection.host, port)
    }

    const bridge = new WsTcpBridge(openUpstream, (id) => {
      this.bridges.delete(id)
    })
    this.bridges.set(bridge.id, bridge)

    try {
      const url = await bridge.start()
      connectionStore.touch(connectionId)
      return { sessionId: bridge.id, url, tunnelled: tunnel }
    } catch (err) {
      this.bridges.delete(bridge.id)
      bridge.close()
      throw err
    }
  }

  close(sessionId: string): void {
    this.bridges.get(sessionId)?.close()
    this.bridges.delete(sessionId)
  }

  closeAll(): void {
    for (const bridge of [...this.bridges.values()]) bridge.close()
    this.bridges.clear()
  }
}

export const vncBridges = new VncBridgeManager()
