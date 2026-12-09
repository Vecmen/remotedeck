import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'
import { useApp } from '../store'

export function Toasts() {
  const toasts = useApp((s) => s.toasts)
  const dismiss = useApp((s) => s.dismissToast)
  if (toasts.length === 0) return null

  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span className="ic">
            {t.kind === 'error' ? (
              <AlertCircle size={15} />
            ) : t.kind === 'success' ? (
              <CheckCircle2 size={15} />
            ) : (
              <Info size={15} />
            )}
          </span>
          <span className="msg">{t.message}</span>
          <button className="btn ghost icon sm" onClick={() => dismiss(t.id)} title="Dismiss">
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  )
}
