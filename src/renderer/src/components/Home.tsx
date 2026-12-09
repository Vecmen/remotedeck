import { Monitor, MonitorPlay, Network, Plus, Server, TerminalSquare } from 'lucide-react'
import { useApp } from '../store'
import { QuickActions } from './Sidebar'
import { formatRelative } from '../lib/format'
import { PresenceBadge } from './Presence'

export function Home() {
  const connections = useApp((s) => s.connections)
  const openEditor = useApp((s) => s.openEditor)
  const setTailscaleBrowserOpen = useApp((s) => s.setTailscaleBrowserOpen)
  const tailscale = useApp((s) => s.tailscale)

  const recent = [...connections]
    .filter((c) => c.lastConnectedAt)
    .sort((a, b) => (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0))
    .slice(0, 8)

  return (
    <div className="home">
      <h1>RemoteDeck</h1>
      <p className="sub">
        Remote desktops over VNC and shells over SSH, tunnelled through SSH by default and happiest
        on a tailnet.
      </p>

      {connections.length === 0 ? (
        <div className="empty" style={{ height: 'auto', paddingTop: 50 }}>
          <Monitor size={30} />
          <h3>No hosts saved yet</h3>
          <p>
            Add a machine by hand, or pull in everything on your tailnet and fill in the SSH
            username afterwards.
          </p>
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <button className="btn primary" onClick={() => setTailscaleBrowserOpen(true)}>
              <Network size={14} /> Browse Tailscale
            </button>
            <button className="btn" onClick={() => openEditor(null)}>
              <Plus size={14} /> New connection
            </button>
          </div>
        </div>
      ) : (
        <>
          {recent.length > 0 ? (
            <div className="section">
              <h3>Recent</h3>
              <div className="card-grid">
                {recent.map((connection) => (
                  <div className="card" key={connection.id}>
                    <span className="ct">
                      <Server size={14} color="var(--accent)" />
                      <span className="nm">{connection.name}</span>
                    </span>
                    <span className="ch">{connection.host}</span>
                    <PresenceBadge host={connection.host} />
                    <span className="cm">
                      <span>{formatRelative(connection.lastConnectedAt)}</span>
                      {connection.vnc.enabled ? (
                        <span className="badge">
                          <MonitorPlay size={10} /> :{connection.vnc.port}
                        </span>
                      ) : null}
                      {connection.ssh.enabled ? (
                        <span className="badge">
                          <TerminalSquare size={10} /> {connection.ssh.username || '?'}
                        </span>
                      ) : null}
                      {connection.vnc.tunnelOverSsh && connection.vnc.enabled ? (
                        <span className="badge ok">tunnelled</span>
                      ) : connection.vnc.enabled ? (
                        <span className="badge warn">direct</span>
                      ) : null}
                    </span>
                    <QuickActions connection={connection} />
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <div className="section">
            <h3>All hosts ({connections.length})</h3>
            <div className="card-grid">
              {connections.map((connection) => (
                <div className="card" key={connection.id}>
                  <span className="ct">
                    <Server size={14} color="var(--text-faint)" />
                    <span className="nm">{connection.name}</span>
                  </span>
                  <span className="ch">{connection.host}</span>
                  <PresenceBadge host={connection.host} />
                  <span className="cm">
                    {connection.group ? <span className="badge">{connection.group}</span> : null}
                    <span className="badge">{connection.remoteOs}</span>
                    {connection.tags.slice(0, 2).map((tag) => (
                      <span className="badge" key={tag}>
                        {tag}
                      </span>
                    ))}
                  </span>
                  <QuickActions connection={connection} />
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {tailscale && !tailscale.available && tailscale.reason ? (
        <div className="notice warn" style={{ marginTop: 20, maxWidth: 680 }}>
          <span className="ic">
            <Network size={15} />
          </span>
          <span>{tailscale.reason}</span>
        </div>
      ) : null}
    </div>
  )
}
