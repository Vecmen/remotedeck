import { useEffect, useState } from 'react'
import { FolderOpen, Loader2, RefreshCw, ScrollText } from 'lucide-react'
import { useApp } from '../store'
import { errorText, refreshPrefs } from '../actions'
import { formatBytes, formatDate } from '../lib/format'
import type { LogCollectionState, LogHostResult, Preferences } from '@shared/types'

/** One host's line in the last-run summary. */
function HostRow({ result }: { result: LogHostResult }): JSX.Element {
  const collected = result.files.filter((f) => f.bytes > 0)
  const total = collected.reduce((sum, f) => sum + f.bytes, 0)

  const detail =
    result.status === 'ok'
      ? `${collected.length} ${collected.length === 1 ? 'file' : 'files'} · ${formatBytes(total)}`
      : (result.detail ?? '')

  return (
    <div className="log-row">
      <span className={`log-dot ${result.status}`} />
      <span className="log-name">{result.name}</span>
      <span className="log-detail">{detail}</span>
      {result.dir ? (
        <button
          className="btn ghost icon sm"
          title="Open this host's folder"
          onClick={() => void window.rd.logs.openFolder(result.dir)}
        >
          <FolderOpen size={13} />
        </button>
      ) : null}
    </div>
  )
}

export function LogPanel({
  patch
}: {
  patch: (p: Partial<Preferences>) => Promise<void>
}): JSX.Element | null {
  const prefs = useApp((s) => s.prefs)
  const toast = useApp((s) => s.toast)
  const [state, setState] = useState<LogCollectionState | null>(null)

  useEffect(() => {
    void window.rd.logs.state().then(setState)
    return window.rd.events.onLogsState(setState)
  }, [])

  if (!prefs) return null

  const last = state?.runs[0]
  const running = state?.running ?? false

  return (
    <div className="section">
      <h3>Log collection</h3>

      <label className="checkbox" style={{ marginBottom: 12 }}>
        <input
          type="checkbox"
          checked={prefs.logCollectionEnabled}
          onChange={(e) => void patch({ logCollectionEnabled: e.target.checked })}
        />
        <span>
          <span className="label-text">Collect logs from saved hosts once a day</span>
          <span className="sub">
            Opens an SSH session to each host and copies its system logs. Only runs while
            RemoteDeck is open — it catches up on launch if a day was missed. Hosts Tailscale
            reports as offline, and hosts that would need a password typed, are skipped.
          </span>
        </span>
      </label>

      <div className="field">
        <label htmlFor="st-logdir">Folder</label>
        <div style={{ display: 'flex', gap: 6 }}>
          <input
            id="st-logdir"
            type="text"
            value={prefs.logDir}
            readOnly
            style={{ fontFamily: 'var(--mono)', fontSize: 12 }}
          />
          <button
            className="btn"
            onClick={async () => {
              const updated = await window.rd.logs.chooseFolder()
              if (updated) await refreshPrefs()
            }}
          >
            <FolderOpen size={14} /> Change
          </button>
        </div>
      </div>

      <div className="field">
        <label htmlFor="st-logkeep">Keep for</label>
        <input
          id="st-logkeep"
          type="number"
          min={0}
          max={365}
          value={prefs.logRetentionDays}
          onChange={(e) => void patch({ logRetentionDays: Number(e.target.value) })}
          style={{ maxWidth: 120 }}
        />
        <span className="hint">
          Days. Older folders are deleted after each run; 0 keeps everything. Folders this app
          did not create are never touched.
        </span>
      </div>

      <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
        <button
          className="btn"
          disabled={running}
          onClick={async () => {
            try {
              await window.rd.logs.collectNow()
              toast('success', 'Log collection finished.')
            } catch (err) {
              toast('error', errorText(err))
            }
          }}
        >
          {running ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
          {running ? 'Collecting…' : 'Collect now'}
        </button>
        <button className="btn ghost" onClick={() => void window.rd.logs.openFolder()}>
          <ScrollText size={14} /> Open log folder
        </button>
      </div>

      {last ? (
        <div className="log-last">
          <span className="hint" style={{ display: 'block', marginBottom: 6 }}>
            Last collected {formatDate(Date.parse(last.finishedAt))} ({last.trigger})
          </span>
          {last.results.map((result) => (
            <HostRow key={result.connectionId} result={result} />
          ))}
        </div>
      ) : (
        <span className="hint" style={{ display: 'block', marginTop: 8 }}>
          Nothing collected yet.
        </span>
      )}
    </div>
  )
}
