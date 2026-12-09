import { useEffect, type ReactNode } from 'react'
import { X } from 'lucide-react'

interface Props {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  width?: 'narrow' | 'normal' | 'wide'
  icon?: ReactNode
}

export function Modal({ title, onClose, children, footer, width = 'normal', icon }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const cls = width === 'narrow' ? 'modal narrow' : width === 'wide' ? 'modal wide' : 'modal'

  return (
    <div
      className="scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className={cls} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          {icon}
          <h2>{title}</h2>
          <button className="btn ghost icon" onClick={onClose} title="Close">
            <X size={15} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  )
}

/** A yes/no confirmation that states plainly what will happen. */
export function ConfirmModal({
  title,
  message,
  confirmLabel,
  danger,
  onConfirm,
  onCancel
}: {
  title: string
  message: ReactNode
  confirmLabel: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <Modal
      title={title}
      width="narrow"
      onClose={onCancel}
      footer={
        <>
          <button className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button className={danger ? 'btn danger' : 'btn primary'} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <div style={{ lineHeight: 1.6 }}>{message}</div>
    </Modal>
  )
}

/** A single-line text prompt, used for new-folder and rename. */
export function PromptModal({
  title,
  label,
  initialValue,
  confirmLabel,
  hint,
  onConfirm,
  onCancel
}: {
  title: string
  label: string
  initialValue: string
  confirmLabel: string
  hint?: string
  onConfirm: (value: string) => void
  onCancel: () => void
}) {
  return (
    <Modal title={title} width="narrow" onClose={onCancel}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          const value = new FormData(e.currentTarget).get('value')
          if (typeof value === 'string' && value.trim()) onConfirm(value.trim())
        }}
      >
        <div className="field">
          <label htmlFor="prompt-value">{label}</label>
          <input
            id="prompt-value"
            name="value"
            type="text"
            defaultValue={initialValue}
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
          />
          {hint ? <span className="hint">{hint}</span> : null}
        </div>
        <div className="modal-foot" style={{ margin: '16px -16px -16px' }}>
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary">
            {confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  )
}
