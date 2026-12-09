/**
 * Matching saved connections to Tailscale peers, and describing their presence.
 *
 * Pure and dependency-free so the verification harness can exercise it: the
 * matching rules are the fiddly part, since a saved host may be a MagicDNS
 * name, a bare hostname or a raw address, and any of those should resolve to
 * the same peer.
 */
import type { TailscalePeer, TailscaleStatus } from './types'

/**
 * Find the peer a saved host refers to.
 *
 * Tried in order of confidence: exact MagicDNS name, then one of the peer's
 * addresses, then the short hostname. The short-name comparison also accepts a
 * saved host that is the first label of a MagicDNS name, because that is what
 * people type when their search domain is set.
 */
export function findPeerForHost(
  host: string,
  peers: readonly TailscalePeer[]
): TailscalePeer | null {
  const needle = host.trim().toLowerCase().replace(/\.$/, '')
  if (!needle) return null

  const byDns = peers.find((p) => p.dnsName.toLowerCase() === needle)
  if (byDns) return byDns

  const byIp = peers.find((p) => p.ips.some((ip) => ip.toLowerCase() === needle))
  if (byIp) return byIp

  // Compare short names only when the saved host has no dots of its own;
  // "web.example.com" must never match a peer called "web".
  if (!needle.includes('.')) {
    const byHostName = peers.find((p) => p.hostName.toLowerCase() === needle)
    if (byHostName) return byHostName

    const byFirstLabel = peers.find((p) => p.dnsName.toLowerCase().split('.')[0] === needle)
    if (byFirstLabel) return byFirstLabel
  }

  return null
}

export type PresenceState = 'online' | 'offline' | 'unknown'

export interface Presence {
  state: PresenceState
  /** The matched peer, when there is one. */
  peer: TailscalePeer | null
  /** Epoch millis the peer was last seen, when it is offline and known. */
  lastSeen: number | null
  /** Why the state is 'unknown'; null otherwise. */
  reason: string | null
}

/**
 * Presence for one saved host.
 *
 * 'unknown' is distinct from 'offline' on purpose. A host that is simply not on
 * the tailnet, or a machine where the Tailscale CLI is unavailable, tells us
 * nothing about whether that host is up -- reporting it as offline would be a
 * claim we cannot support.
 */
export function presenceFor(host: string, status: TailscaleStatus | null): Presence {
  if (!status || !status.available) {
    return {
      state: 'unknown',
      peer: null,
      lastSeen: null,
      reason: status?.reason ?? 'Tailscale status is unavailable.'
    }
  }

  const peers = status.self ? [status.self, ...status.peers] : status.peers
  const peer = findPeerForHost(host, peers)
  if (!peer) {
    return { state: 'unknown', peer: null, lastSeen: null, reason: 'Not a machine on this tailnet.' }
  }

  // This machine is necessarily reachable from itself.
  if (peer.self || peer.online) {
    return { state: 'online', peer, lastSeen: null, reason: null }
  }

  return { state: 'offline', peer, lastSeen: parseLastSeen(peer.lastSeen), reason: null }
}

/**
 * Tailscale reports LastSeen as an RFC 3339 timestamp, and uses the zero time
 * ("0001-01-01T00:00:00Z") for a peer it has never seen. Both that sentinel and
 * an unparseable value yield null, so callers can say "unknown" rather than
 * rendering a date in the year 1.
 */
export function parseLastSeen(value: string | undefined): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  if (Number.isNaN(ms)) return null
  // Anything before 1980 is a sentinel, not a real observation.
  if (ms < Date.UTC(1980, 0, 1)) return null
  return ms
}
