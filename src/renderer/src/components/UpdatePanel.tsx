import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Info,
  RefreshCw,
  RotateCw
} from 'lucide-react'
import { useApp } from '../store'
import { errorText } from '../actions'
import { formatBytes, formatRate, formatRelative } from '../lib/format'
import type { UpdateState } from '@shared/types'

/**
 * Release notes arrive from whatever server hosts the update feed, so they are
 * rendered as plain text and never as HTML. Tags are stripped rather than
 * escaped so a note written in HTML still reads sensibly.
 */
function plainNotes(notes: string): string {
  return notes
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|h\d)>/gi, '\n')
    .replace(/<li>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function UpdatePanel() {
  const toast = useApp((s) => s.toast)
  const [update, setUpdate] = useState<UpdateState | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void window.rd.updates.state().then(setUpdate).catch(() => {})
    // Download progress is pushed from the main process rather than polled.
    return window.rd.events.onUpdateState(setUpdate)
  }, [])

  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    try {
      await fn()
    } catch (err) {
      toast('error', errorText(err))
    } finally {
      setBusy(false)
    }
  }

  if (!update) return null

  const phase = update.phase
  const working = busy || phase === 'checking' || phase === 'downloading'

  return (
    <div className="section">
      <h3>Updates</h3>

      {phase === 'unsupported' ? (
        <div className="notice info">
          <span className="ic">
            <Info size={15} />
          </span>
          <span>{update.reason}</span>
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <button
              className="btn"
              disabled={working}
              onClick={() => void run(() => window.rd.updates.check())}
            >
              <RefreshCw size={14} className={phase === 'checking' ? 'spin' : undefined} />
              {phase === 'checking' ? 'Checking…' : 'Check for updates'}
            </button>
            <span className="sub">
              {phase === 'checking'
                ? 'Asking the update server…'
                : update.lastCheckedAt
                  ? `Last checked ${formatRelative(update.lastCheckedAt)}`
                  : 'Not checked yet'}
            </span>
          </div>

          {phase === 'current' && (
            <div className="notice ok">
              <span className="ic">
                <CheckCircle2 size={15} />
              </span>
              <span>RemoteDeck {update.currentVersion} is the latest version.</span>
            </div>
          )}

          {phase === 'available' && update.release && (
            <div className="notice info" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
              <div style={{ display: 'flex', gap: 10 }}>
                <span className="ic">
                  <Download size={15} />
                </span>
                <span>
                  <strong>Version {update.release.version}</strong> is available
                  {update.release.size ? ` (${formatBytes(update.release.size)} installer)` : ''}.
                  Only the parts that changed are downloaded.
                </span>
              </div>
              {update.release.releaseNotes && (
                <pre className="release-notes">{plainNotes(update.release.releaseNotes)}</pre>
              )}
              <div style={{ marginTop: 10 }}>
                <button
                  className="btn primary"
                  disabled={working}
                  onClick={() => void run(() => window.rd.updates.download())}
                >
                  <Download size={14} /> Download update
                </button>
              </div>
            </div>
          )}

          {phase === 'downloading' && (
            <div>
              <div className="upd-bar">
                <i style={{ width: `${Math.round(update.progress?.percent ?? 0)}%` }} />
              </div>
              <span className="sub">
                {update.progress
                  ? `${Math.round(update.progress.percent)}% · ${formatBytes(
                      update.progress.transferred
                    )} of ${formatBytes(update.progress.total)} · ${formatRate(
                      update.progress.bytesPerSecond
                    )}`
                  : 'Starting download…'}
              </span>
            </div>
          )}

          {phase === 'downloaded' && update.release && (
            <div className="notice ok" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
              <div style={{ display: 'flex', gap: 10 }}>
                <span className="ic">
                  <CheckCircle2 size={15} />
                </span>
                <span>
                  <strong>Version {update.release.version}</strong> is downloaded and will install
                  the next time you close RemoteDeck — your open sessions are left alone until then.
                </span>
              </div>
              <div style={{ marginTop: 10 }}>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => void run(() => window.rd.updates.installNow())}
                >
                  <RotateCw size={14} /> Install and restart now
                </button>
              </div>
            </div>
          )}

          {phase === 'error' && (
            <div className="notice warn">
              <span className="ic">
                <AlertTriangle size={15} />
              </span>
              <span>Could not check for updates: {update.error}</span>
            </div>
          )}

          {update.feed && (
            <span className="hint" style={{ display: 'block', marginTop: 10 }}>
              Updates come from {update.feed}
            </span>
          )}
        </>
      )}
    </div>
  )
}
