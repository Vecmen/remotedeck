import { execFile } from 'child_process'
import { existsSync } from 'fs'
import type { TailscalePeer, TailscaleStatus } from '@shared/types'

/** Well-known install locations, checked before falling back to PATH. */
const CANDIDATES: Record<string, string[]> = {
  win32: [
    'C:\\Program Files\\Tailscale\\tailscale.exe',
    'C:\\Program Files (x86)\\Tailscale\\tailscale.exe',
    'C:\\ProgramData\\chocolatey\\bin\\tailscale.exe'
  ],
  darwin: [
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    '/usr/local/bin/tailscale',
    '/opt/homebrew/bin/tailscale'
  ],
  linux: ['/usr/bin/tailscale', '/usr/local/bin/tailscale']
}

let cachedBinary: string | null | undefined

function findBinary(): string | null {
  if (cachedBinary !== undefined) return cachedBinary
  for (const candidate of CANDIDATES[process.platform] ?? []) {
    if (existsSync(candidate)) {
      cachedBinary = candidate
      return cachedBinary
    }
  }
  // Let the OS resolve it from PATH; execFile will fail if it is not there.
  cachedBinary = process.platform === 'win32' ? 'tailscale.exe' : 'tailscale'
  return cachedBinary
}

function run(args: string[], timeout = 10_000): Promise<string> {
  const binary = findBinary()
  if (!binary) return Promise.reject(new Error('Tailscale CLI not found'))
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      { timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = (stderr || stdout || err.message).trim()
          reject(new Error(detail || err.message))
          return
        }
        resolve(stdout)
      }
    )
  })
}

/** Shape of the bits of `tailscale status --json` we care about. */
interface RawNode {
  ID?: string
  HostName?: string
  DNSName?: string
  TailscaleIPs?: string[]
  OS?: string
  Online?: boolean
  LastSeen?: string
  ExitNode?: boolean
  ExitNodeOption?: boolean
  Tags?: string[]
}

interface RawStatus {
  Version?: string
  BackendState?: string
  MagicDNSSuffix?: string
  Self?: RawNode
  Peer?: Record<string, RawNode>
}

function toPeer(node: RawNode, self: boolean): TailscalePeer {
  // DNSName comes back fully qualified with a trailing dot.
  const dnsName = (node.DNSName ?? '').replace(/\.$/, '')
  return {
    id: node.ID || dnsName || node.HostName || 'unknown',
    hostName: node.HostName || dnsName.split('.')[0] || 'unknown',
    dnsName,
    ips: node.TailscaleIPs ?? [],
    os: node.OS ?? '',
    online: node.Online ?? false,
    lastSeen: node.LastSeen,
    exitNode: Boolean(node.ExitNode || node.ExitNodeOption),
    self,
    tags: node.Tags ?? []
  }
}

export async function tailscaleStatus(): Promise<TailscaleStatus> {
  let stdout: string
  try {
    stdout = await run(['status', '--json'])
  } catch (err) {
    const message = (err as Error).message
    return {
      available: false,
      reason: /ENOENT|not found|not recognized/i.test(message)
        ? 'The Tailscale CLI was not found. Install Tailscale to browse your tailnet.'
        : message,
      peers: []
    }
  }

  let raw: RawStatus
  try {
    raw = JSON.parse(stdout)
  } catch {
    return { available: false, reason: 'Could not parse tailscale status output.', peers: [] }
  }

  const peers = Object.values(raw.Peer ?? {})
    .map((node) => toPeer(node, false))
    .sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1
      return a.hostName.localeCompare(b.hostName)
    })

  return {
    available: raw.BackendState === 'Running' || peers.length > 0,
    reason:
      raw.BackendState && raw.BackendState !== 'Running'
        ? `Tailscale is installed but not connected (state: ${raw.BackendState}).`
        : undefined,
    backendState: raw.BackendState,
    version: raw.Version,
    magicDnsSuffix: raw.MagicDNSSuffix,
    self: raw.Self ? toPeer(raw.Self, true) : undefined,
    peers
  }
}

/** Best address to connect to: MagicDNS name when available, else the first IP. */
export function preferredAddress(peer: TailscalePeer): string {
  if (peer.dnsName) return peer.dnsName
  return peer.ips[0] ?? peer.hostName
}

/** Map a Tailscale OS string onto our remote-OS enum. */
export function peerRemoteOs(peer: TailscalePeer): 'linux' | 'windows' | 'macos' | 'auto' {
  const os = peer.os.toLowerCase()
  if (os.includes('windows')) return 'windows'
  if (os.includes('macos') || os.includes('darwin') || os === 'ios') return 'macos'
  if (os.includes('linux') || os.includes('android') || os.includes('freebsd')) return 'linux'
  return 'auto'
}
