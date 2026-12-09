import { useMemo, useRef } from 'react'
import {
  Camera,
  Copy,
  Monitor,
  MonitorPlay,
  Pencil,
  Plus,
  Search,
  Settings,
  Star,
  Terminal,
  Trash2,
  Network
} from 'lucide-react'
import { useApp, type Panel } from '../store'
import { connectPanel, deleteConnection, ensureSsh, refreshConnections } from '../actions'
import type { Connection } from '@shared/types'
import { PresenceBadge } from './Presence'

/** Connection state at a glance: grey idle, blue connecting, green up, red failed. */
function StatusDot({ panel }: { panel?: Panel }): JSX.Element {
  if (!panel) return <span className="dot" title="Not open" />
  if (panel.sshStatus === 'connecting' || panel.vncStatus === 'connecting') {
    return <span className="dot busy" title="Connecting" />
  }
  if (panel.sshStatus === 'error' || panel.vncStatus === 'error') {
    return <span className="dot err" title="Connection failed" />
  }
  if (panel.sshStatus === 'connected' || panel.vncStatus === 'connected') {
    return <span className="dot ok" title="Connected" />
  }
  return <span className="dot" title="Open, not connected" />
}

export function Sidebar() {
  const connections = useApp((s) => s.connections)
  const search = useApp((s) => s.search)
  const setSearch = useApp((s) => s.setSearch)
  const openEditor = useApp((s) => s.openEditor)
  const setTailscaleBrowserOpen = useApp((s) => s.setTailscaleBrowserOpen)
  const view = useApp((s) => s.view)
  const setView = useApp((s) => s.setView)
  const activePanelId = useApp((s) => s.activePanelId)
  const panels = useApp((s) => s.panels)
  const prefs = useApp((s) => s.prefs)
  const toast = useApp((s) => s.toast)

  const sidebarRef = useRef<HTMLDivElement>(null)

  const groups = useMemo(() => {
    const needle = search.trim().toLowerCase()
    const filtered = needle
      ? connections.filter((c) =>
          [c.name, c.host, c.group, c.notes, ...c.tags]
            .join(' ')
            .toLowerCase()
            .includes(needle)
        )
      : connections

    const map = new Map<string, Connection[]>()
    for (const c of filtered) {
      const key = c.favorite ? '★ Favourites' : c.group || 'Ungrouped'
      const list = map.get(key) ?? []
      list.push(c)
      map.set(key, list)
    }
    return [...map.entries()].sort(([a], [b]) => {
      if (a.startsWith('★')) return -1
      if (b.startsWith('★')) return 1
      if (a === 'Ungrouped') return 1
      if (b === 'Ungrouped') return -1
      return a.localeCompare(b)
    })
  }, [connections, search])

  const startResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = sidebarRef.current?.offsetWidth ?? 280

    const onMove = (ev: MouseEvent): void => {
      const next = Math.min(460, Math.max(200, startWidth + (ev.clientX - startX)))
      if (sidebarRef.current) sidebarRef.current.style.width = `${next}px`
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      const width = sidebarRef.current?.offsetWidth
      if (width) void window.rd.prefs.set({ sidebarWidth: width })
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const toggleFavourite = async (connection: Connection): Promise<void> => {
    await window.rd.connections.update(connection.id, { favorite: !connection.favorite })
    await refreshConnections()
  }

  const duplicate = async (connection: Connection): Promise<void> => {
    await window.rd.connections.duplicate(connection.id)
    await refreshConnections()
    toast('success', `Duplicated "${connection.name}".`)
  }

  return (
    <>
      <div
        className="sidebar"
        ref={sidebarRef}
        style={{ width: prefs?.sidebarWidth ?? 280 }}
      >
        <div className="sidebar-head">
          <div className="brand">
            <span className="logo">
              <MonitorPlay size={17} />
            </span>
            RemoteDeck
          </div>
          <div className="search-row">
            <div style={{ position: 'relative', flex: 1 }}>
              <Search
                size={13}
                style={{
                  position: 'absolute',
                  left: 7,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--text-faint)',
                  pointerEvents: 'none'
                }}
              />
              <input
                type="text"
                placeholder="Search hosts…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                style={{ paddingLeft: 24 }}
              />
            </div>
            <button
              className="btn icon"
              title="New connection"
              onClick={() => openEditor(null)}
            >
              <Plus size={15} />
            </button>
            <button
              className="btn icon"
              title="Browse Tailscale network"
              onClick={() => setTailscaleBrowserOpen(true)}
            >
              <Network size={15} />
            </button>
          </div>
        </div>

        <div className="sidebar-list">
          {connections.length === 0 ? (
            <div style={{ padding: '24px 12px', textAlign: 'center', color: 'var(--text-faint)' }}>
              <p style={{ lineHeight: 1.6 }}>
                No saved hosts yet. Add one, or import your Tailscale machines.
              </p>
              <button className="btn primary" onClick={() => setTailscaleBrowserOpen(true)}>
                <Network size={14} /> Browse Tailscale
              </button>
            </div>
          ) : null}

          {groups.map(([group, items]) => (
            <div key={group}>
              <div className="group-label">{group}</div>
              {items.map((connection) => {
                const panel = panels.find((p) => p.id === connection.id)
                const isActive = activePanelId === connection.id && view === 'panel'
                return (
                  <div
                    key={connection.id}
                    className={`conn-item${isActive ? ' active' : ''}`}
                    onDoubleClick={() => void connectPanel(connection.id)}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (panel) useApp.getState().setActivePanel(connection.id)
                      else void connectPanel(connection.id)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void connectPanel(connection.id)
                    }}
                  >
                    <StatusDot panel={panel} />
                    <span className="name">
                      <span className="name-line">
                        {connection.name}
                        <PresenceBadge host={connection.host} compact />
                      </span>
                      <span className="host">{connection.host || 'no address'}</span>
                    </span>
                    <span className="row-actions">
                      <button
                        className="btn ghost icon sm"
                        title={connection.favorite ? 'Remove favourite' : 'Add favourite'}
                        onClick={(e) => {
                          e.stopPropagation()
                          void toggleFavourite(connection)
                        }}
                      >
                        <Star
                          size={13}
                          fill={connection.favorite ? 'currentColor' : 'none'}
                        />
                      </button>
                      <button
                        className="btn ghost icon sm"
                        title="Edit"
                        onClick={(e) => {
                          e.stopPropagation()
                          openEditor(connection.id)
                        }}
                      >
                        <Pencil size={13} />
                      </button>
                      <button
                        className="btn ghost icon sm"
                        title="Duplicate"
                        onClick={(e) => {
                          e.stopPropagation()
                          void duplicate(connection)
                        }}
                      >
                        <Copy size={13} />
                      </button>
                      <button
                        className="btn ghost icon sm"
                        title="Delete"
                        onClick={(e) => {
                          e.stopPropagation()
                          void deleteConnection(connection.id)
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </span>
                  </div>
                )
              })}
            </div>
          ))}
        </div>

        <div className="sidebar-foot">
          <button
            className={`btn ghost${view === 'home' ? ' active' : ''}`}
            onClick={() => setView('home')}
            title="Overview"
          >
            <Monitor size={14} />
          </button>
          <button
            className={`btn ghost${view === 'screenshots' ? ' active' : ''}`}
            onClick={() => setView('screenshots')}
            title="Screenshots"
          >
            <Camera size={14} />
          </button>
          <button
            className={`btn ghost${view === 'settings' ? ' active' : ''}`}
            onClick={() => setView('settings')}
            title="Settings"
          >
            <Settings size={14} />
          </button>
        </div>
      </div>
      <div className="resizer" onMouseDown={startResize} />
    </>
  )
}

/** Quick-connect buttons shown on the overview cards. */
export function QuickActions({ connection }: { connection: Connection }) {
  const openPanel = useApp((s) => s.openPanel)
  return (
    <div style={{ display: 'flex', gap: 4 }}>
      {connection.vnc.enabled ? (
        <button
          className="btn sm"
          onClick={(e) => {
            e.stopPropagation()
            void connectPanel(connection.id)
          }}
        >
          <MonitorPlay size={12} /> Desktop
        </button>
      ) : null}
      {connection.ssh.enabled ? (
        <button
          className="btn sm"
          onClick={(e) => {
            e.stopPropagation()
            openPanel(connection.id, 'terminal')
            void ensureSsh(connection.id)
          }}
        >
          <Terminal size={12} /> Shell
        </button>
      ) : null}
    </div>
  )
}
