import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Loader2, Network, RefreshCw } from 'lucide-react'
import { Modal } from './Modal'
import { useApp } from '../store'
import { errorText, refreshConnections, refreshTailscale } from '../actions'

export function TailscaleBrowser() {
  const open = useApp((s) => s.tailscaleBrowserOpen)
  const setOpen = useApp((s) => s.setTailscaleBrowserOpen)
  const status = useApp((s) => s.tailscale)
  const connections = useApp((s) => s.connections)
  const toast = useApp((s) => s.toast)

  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [importing, setImporting] = useState(false)
  const [search, setSearch] = useState('')

  useEffect(() => {
    if (!open) return
    setSelected(new Set())
    setLoading(true)
    void refreshTailscale().finally(() => setLoading(false))
  }, [open])

  const importedIds = useMemo(
    () => new Set(connections.map((c) => c.tailscaleNodeId).filter(Boolean) as string[]),
    [connections]
  )

  const peers = useMemo(() => {
    if (!status) return []
    const all = status.self ? [status.self, ...status.peers] : status.peers
    const needle = search.trim().toLowerCase()
    return needle
      ? all.filter((p) =>
          [p.hostName, p.dnsName, p.os, ...p.ips, ...p.tags]
            .join(' ')
            .toLowerCase()
            .includes(needle)
        )
      : all
  }, [status, search])

  if (!open) return null

  const toggle = (id: string): void =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const doImport = async (): Promise<void> => {
    setImporting(true)
    try {
      const created = await window.rd.connections.importTailscale([...selected])
      await refreshConnections()
      toast(
        'success',
        created.length === 0
          ? 'Nothing new to import — those machines are already saved.'
          : `Imported ${created.length} machine${created.length > 1 ? 's' : ''}. Set the SSH username on each before connecting.`
      )
      setOpen(false)
    } catch (err) {
      toast('error', errorText(err))
    } finally {
      setImporting(false)
    }
  }

  const importable = peers.filter((p) => !importedIds.has(p.id))

  return (
    <Modal
      title="Tailscale network"
      icon={<Network size={15} />}
      onClose={() => setOpen(false)}
      footer={
        <>
          <span className="left" style={{ fontSize: 11, color: 'var(--text-faint)' }}>
            {status?.version ? `tailscaled ${status.version.split('-')[0]}` : null}
            {status?.magicDnsSuffix ? ` · ${status.magicDnsSuffix}` : null}
          </span>
          <button
            className="btn"
            onClick={() => {
              setLoading(true)
              void refreshTailscale().finally(() => setLoading(false))
            }}
          >
            <RefreshCw size={14} /> Refresh
          </button>
          <button className="btn" onClick={() => setOpen(false)}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={selected.size === 0 || importing}
            onClick={() => void doImport()}
          >
            {importing ? 'Importing…' : `Import ${selected.size || ''}`.trim()}
          </button>
        </>
      }
    >
      {loading && !status ? (
        <div className="empty">
          <Loader2 size={22} className="spin" />
          <p>Reading your tailnet…</p>
        </div>
      ) : !status?.available ? (
        <div className="notice warn">
          <span className="ic">
            <AlertTriangle size={15} />
          </span>
          <span>
            {status?.reason ??
              'Tailscale is not available. Install it and sign in, then try again.'}
          </span>
        </div>
      ) : (
        <>
          <div className="field" style={{ marginBottom: 12 }}>
            <input
              type="text"
              placeholder="Filter machines…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          {importable.length > 1 ? (
            <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
              <button
                className="btn sm"
                onClick={() => setSelected(new Set(importable.map((p) => p.id)))}
              >
                Select all {importable.length}
              </button>
              <button className="btn sm" onClick={() => setSelected(new Set())}>
                Clear
              </button>
            </div>
          ) : null}

          <div className="peer-list">
            {peers.map((peer) => {
              const already = importedIds.has(peer.id)
              return (
                <div className="peer" key={peer.id}>
                  <input
                    type="checkbox"
                    checked={selected.has(peer.id)}
                    disabled={already}
                    onChange={() => toggle(peer.id)}
                    style={{ width: 14, height: 14, accentColor: 'var(--accent)' }}
                  />
                  <span className={peer.online ? 'dot ok' : 'dot'} title={peer.online ? 'Online' : 'Offline'} />
                  <span className="info">
                    <div className="hn">
                      {peer.hostName}
                      {peer.self ? <span className="badge accent">this machine</span> : null}
                      {peer.exitNode ? <span className="badge">exit node</span> : null}
                    </div>
                    <div className="dn">{peer.dnsName || peer.ips[0]}</div>
                  </span>
                  <span className="badge">{peer.os || 'unknown'}</span>
                  {already ? <span className="badge ok">saved</span> : null}
                </div>
              )
            })}
            {peers.length === 0 ? (
              <div style={{ padding: 16, color: 'var(--text-faint)' }}>
                No machines matched.
              </div>
            ) : null}
          </div>

          <p style={{ color: 'var(--text-faint)', fontSize: 11.5, lineHeight: 1.6 }}>
            Imported machines use their MagicDNS name, so they keep working when a node's address
            changes. Each one needs an SSH username before it will connect — and VNC must be
            running on the far end.
          </p>
        </>
      )}
    </Modal>
  )
}
