import {
  ChevronDown,
  ChevronUp,
  Download,
  Upload,
  X,
  CheckCircle2,
  AlertCircle,
  Ban
} from 'lucide-react'
import { useApp } from '../store'
import { refreshTransfers } from '../actions'
import { formatBytes, formatEta, formatRate } from '../lib/format'
import type { TransferTask } from '@shared/types'

function Row({ task }: { task: TransferTask }) {
  const pct = task.total > 0 ? Math.min(100, (task.bytes / task.total) * 100) : 0
  const icon =
    task.status === 'done' ? (
      <CheckCircle2 size={13} color="var(--ok)" />
    ) : task.status === 'error' ? (
      <AlertCircle size={13} color="var(--error)" />
    ) : task.status === 'cancelled' ? (
      <Ban size={13} color="var(--text-faint)" />
    ) : task.direction === 'upload' ? (
      <Upload size={13} color="var(--accent)" />
    ) : (
      <Download size={13} color="var(--accent)" />
    )

  return (
    <div className={`xfer${task.status === 'error' ? ' error' : ''}`}>
      <span>{icon}</span>
      <span className="nm" title={task.direction === 'upload' ? task.remotePath : task.localPath}>
        {task.name}
        {task.isDirectory ? '/' : ''}
      </span>
      <span className="meta">
        {task.status === 'active'
          ? `${formatBytes(task.bytes)} / ${formatBytes(task.total)} · ${formatRate(task.rate)}`
          : task.status === 'queued'
            ? 'queued'
            : task.status === 'done'
              ? formatBytes(task.total)
              : task.status}
      </span>
      {task.status === 'active' || task.status === 'queued' ? (
        <button
          className="btn ghost icon sm"
          title="Cancel"
          onClick={() => void window.rd.transfers.cancel(task.id)}
        >
          <X size={12} />
        </button>
      ) : (
        <span className="meta">{formatEta(task.bytes, task.total, task.rate)}</span>
      )}
      {task.status === 'active' || task.status === 'queued' ? (
        <div className="bar">
          <i style={{ width: `${pct}%` }} />
        </div>
      ) : null}
      {task.error ? <div className="err">{task.error}</div> : null}
    </div>
  )
}

export function TransferDock() {
  const transfers = useApp((s) => s.transfers)
  const open = useApp((s) => s.transferDockOpen)
  const setOpen = useApp((s) => s.setTransferDockOpen)

  if (transfers.length === 0) return null

  const active = transfers.filter((t) => t.status === 'active' || t.status === 'queued')
  const totalBytes = active.reduce((sum, t) => sum + t.total, 0)
  const doneBytes = active.reduce((sum, t) => sum + t.bytes, 0)
  const pct = totalBytes > 0 ? Math.round((doneBytes / totalBytes) * 100) : 100

  return (
    <div className="dock">
      <div
        className="dock-head"
        onClick={() => setOpen(!open)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') setOpen(!open)
        }}
      >
        {open ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
        <span className="title">Transfers</span>
        <span style={{ color: 'var(--text-faint)', fontSize: 11 }}>
          {active.length > 0
            ? `${active.length} in progress · ${pct}%`
            : `${transfers.length} finished`}
        </span>
        <span className="spacer" style={{ flex: 1 }} />
        {transfers.some((t) => t.status !== 'active' && t.status !== 'queued') ? (
          <button
            className="btn ghost sm"
            onClick={(e) => {
              e.stopPropagation()
              void window.rd.transfers.clearFinished().then(refreshTransfers)
            }}
          >
            Clear finished
          </button>
        ) : null}
      </div>
      {open ? (
        <div className="dock-list">
          {transfers.map((task) => (
            <Row key={task.id} task={task} />
          ))}
        </div>
      ) : null}
    </div>
  )
}
