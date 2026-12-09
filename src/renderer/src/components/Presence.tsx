import { useApp } from '../store'
import { presenceFor } from '@shared/tailscalePresence'
import { formatDate, formatRelative } from '../lib/format'

/**
 * Whether a saved host is currently reachable on the tailnet.
 *
 * Three states, not two. 'unknown' covers both "Tailscale is not available
 * here" and "this host is not a machine on the tailnet" -- in neither case do
 * we know anything about whether the host is up, and showing it as offline
 * would be asserting more than we can see.
 */
export function PresenceBadge({ host, compact }: { host: string; compact?: boolean }) {
  const tailscale = useApp((s) => s.tailscale)
  const presence = presenceFor(host, tailscale)

  if (presence.state === 'unknown') {
    // Nothing to show in a tight row; the detail view explains it.
    if (compact) return null
    return (
      <span className="presence unknown" title={presence.reason ?? undefined}>
        <i /> Not on the tailnet
      </span>
    )
  }

  if (presence.state === 'online') {
    const label = presence.peer?.self ? 'This machine' : 'Online'
    return (
      <span className="presence online" title={`${label} on Tailscale`}>
        <i />
        {compact ? null : label}
      </span>
    )
  }

  const seen = presence.lastSeen
  const title = seen
    ? `Last seen on Tailscale ${formatDate(seen)}`
    : 'Offline; Tailscale has no record of when it was last seen'

  return (
    <span className="presence offline" title={title}>
      <i />
      {compact ? null : seen ? `Last seen ${formatRelative(seen)}` : 'Offline'}
    </span>
  )
}
