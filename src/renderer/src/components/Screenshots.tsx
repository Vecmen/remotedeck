import { useEffect, useState } from 'react'
import { Camera, FolderOpen, RefreshCw, Trash2 } from 'lucide-react'
import { useApp } from '../store'
import { errorText, refreshPrefs, refreshScreenshots } from '../actions'
import { formatBytes, formatDate } from '../lib/format'

export function Screenshots() {
  const screenshots = useApp((s) => s.screenshots)
  const prefs = useApp((s) => s.prefs)
  const toast = useApp((s) => s.toast)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [lightbox, setLightbox] = useState<string | null>(null)

  useEffect(() => {
    void refreshScreenshots()
  }, [])

  // Load images lazily so a large library does not stall the first paint.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      for (const shot of screenshots.slice(0, 60)) {
        if (cancelled) return
        if (thumbs[shot.id]) continue
        try {
          const dataUrl = await window.rd.screenshots.read(shot.id)
          if (cancelled) return
          setThumbs((prev) => ({ ...prev, [shot.id]: dataUrl }))
        } catch {
          // The file was moved or deleted outside the app; leave it blank.
        }
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screenshots])

  const remove = async (id: string): Promise<void> => {
    try {
      await window.rd.screenshots.remove(id)
      setThumbs((prev) => {
        const next = { ...prev }
        delete next[id]
        return next
      })
      await refreshScreenshots()
    } catch (err) {
      toast('error', errorText(err))
    }
  }

  const chooseDir = async (): Promise<void> => {
    const updated = await window.rd.screenshots.chooseDir()
    if (updated) {
      await refreshPrefs()
      toast('success', 'Screenshot folder updated.')
    }
  }

  return (
    <div className="home">
      <h1>Screenshots</h1>
      <p className="sub">
        Captured from the viewer, or taken on the remote host over SSH. Saved as PNG to{' '}
        <code style={{ fontFamily: 'var(--mono)' }}>{prefs?.screenshotDir}</code>
      </p>

      <div style={{ display: 'flex', gap: 8, marginBottom: 18 }}>
        <button className="btn" onClick={() => void refreshScreenshots()}>
          <RefreshCw size={14} /> Refresh
        </button>
        <button className="btn" onClick={() => void chooseDir()}>
          <FolderOpen size={14} /> Change folder
        </button>
      </div>

      {screenshots.length === 0 ? (
        <div className="empty" style={{ height: 'auto', paddingTop: 60 }}>
          <Camera size={28} />
          <h3>No screenshots yet</h3>
          <p>
            Open a desktop and press the camera button, or Ctrl+Shift+S. The second camera button
            captures a display on the remote host over SSH, which works even for displays you are
            not viewing.
          </p>
        </div>
      ) : (
        <div className="shot-grid">
          {screenshots.map((shot) => (
            <div className="shot" key={shot.id}>
              <div
                className="thumb"
                onClick={() => thumbs[shot.id] && setLightbox(thumbs[shot.id])}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && thumbs[shot.id]) setLightbox(thumbs[shot.id])
                }}
              >
                {thumbs[shot.id] ? (
                  <img src={thumbs[shot.id]} alt={`Screenshot of ${shot.connectionName}`} />
                ) : (
                  <span style={{ color: 'var(--text-faint)', fontSize: 11 }}>file missing</span>
                )}
              </div>
              <div className="sh-meta">
                <span className="t">{shot.connectionName}</span>
                <span className="d">
                  {formatDate(shot.takenAt)} · {shot.width}
                  {'×'}
                  {shot.height} · {formatBytes(shot.bytes)}
                </span>
                <span className="d">
                  <span className="badge">{shot.source === 'remote' ? 'remote capture' : 'viewer'}</span>
                  {shot.displayId ? <span className="badge">{shot.displayId}</span> : null}
                  {shot.monitorName ? <span className="badge">{shot.monitorName}</span> : null}
                </span>
              </div>
              <div className="sh-actions">
                <button
                  className="btn sm"
                  onClick={() => void window.rd.screenshots.reveal(shot.id)}
                >
                  <FolderOpen size={12} /> Show in folder
                </button>
                <button className="btn sm danger" onClick={() => void remove(shot.id)}>
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {lightbox ? (
        <div className="lightbox" onClick={() => setLightbox(null)}>
          <img src={lightbox} alt="Screenshot" />
        </div>
      ) : null}
    </div>
  )
}
