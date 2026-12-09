import { useEffect, useState } from 'react'
import { Loader2, Monitor, X } from 'lucide-react'
import { Sidebar } from './components/Sidebar'
import { Home } from './components/Home'
import { PanelView } from './components/PanelView'
import { Screenshots } from './components/Screenshots'
import { Settings } from './components/Settings'
import { ConnectionEditor } from './components/ConnectionEditor'
import { TailscaleBrowser } from './components/TailscaleBrowser'
import { TransferDock } from './components/TransferDock'
import { Toasts } from './components/Toasts'
import { Modal } from './components/Modal'
import { useApp } from './store'
import {
  closePanelAndSessions,
  refreshConnections,
  refreshPrefs,
  refreshScreenshots,
  refreshTailscale,
  refreshTransfers
} from './actions'

interface PendingPrompt {
  sessionId: string
  requestId: string
  name: string
  instructions: string
  prompts: { prompt: string; echo: boolean }[]
}

function TabStrip() {
  const panels = useApp((s) => s.panels)
  const connections = useApp((s) => s.connections)
  const activePanelId = useApp((s) => s.activePanelId)
  const setActivePanel = useApp((s) => s.setActivePanel)
  const view = useApp((s) => s.view)

  if (panels.length === 0) return null

  return (
    <div className="tabstrip">
      {panels.map((panel) => {
        const connection = connections.find((c) => c.id === panel.connectionId)
        const isActive = view === 'panel' && activePanelId === panel.id
        const dotClass =
          panel.vncStatus === 'error' || panel.sshStatus === 'error'
            ? 'dot err'
            : panel.vncStatus === 'connecting' || panel.sshStatus === 'connecting'
              ? 'dot busy'
              : panel.vncStatus === 'connected' || panel.sshStatus === 'connected'
                ? 'dot ok'
                : 'dot'
        return (
          <button
            key={panel.id}
            className={`tab${isActive ? ' active' : ''}`}
            onClick={() => setActivePanel(panel.id)}
          >
            <span className={dotClass} />
            <span className="tab-name">{connection?.name ?? 'Unknown host'}</span>
            <span
              className="tab-close"
              role="button"
              tabIndex={-1}
              title="Close and disconnect"
              onClick={(e) => {
                e.stopPropagation()
                void closePanelAndSessions(panel.id)
              }}
            >
              <X size={12} />
            </span>
          </button>
        )
      })}
    </div>
  )
}

export function App() {
  const view = useApp((s) => s.view)
  const panels = useApp((s) => s.panels)
  const connections = useApp((s) => s.connections)
  const activePanelId = useApp((s) => s.activePanelId)
  const prefs = useApp((s) => s.prefs)
  const patchPanel = useApp((s) => s.patchPanel)
  const upsertTransfer = useApp((s) => s.upsertTransfer)
  const setEncryptionAvailable = useApp((s) => s.setEncryptionAvailable)
  const toast = useApp((s) => s.toast)

  const [ready, setReady] = useState(false)
  const [prompt, setPrompt] = useState<PendingPrompt | null>(null)
  const [answers, setAnswers] = useState<string[]>([])

  // Initial load.
  useEffect(() => {
    void (async () => {
      try {
        await Promise.all([
          refreshConnections(),
          refreshPrefs(),
          refreshTransfers(),
          refreshScreenshots()
        ])
        const info = await window.rd.app.info()
        setEncryptionAvailable(info.encryptionAvailable)
        void refreshTailscale()
      } catch (err) {
        toast('error', err instanceof Error ? err.message : String(err))
      } finally {
        setReady(true)
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Keep Tailscale presence current.
  //
  // Polled rather than pushed: `tailscale status` is a local CLI call against
  // the daemon on this machine, so it is cheap, and the daemon has no event
  // stream we can subscribe to. 30s is frequent enough for an at-a-glance
  // indicator without spawning processes constantly. Paused while the window
  // is hidden, since nobody is looking at the dots.
  useEffect(() => {
    const INTERVAL = 30_000
    let timer: ReturnType<typeof setInterval> | null = null

    const start = (): void => {
      if (timer !== null) return
      timer = setInterval(() => void refreshTailscale(), INTERVAL)
    }
    const stop = (): void => {
      if (timer === null) return
      clearInterval(timer)
      timer = null
    }

    const onVisibility = (): void => {
      if (document.hidden) {
        stop()
      } else {
        void refreshTailscale()
        start()
      }
    }

    if (!document.hidden) start()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stop()
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  // Apply the theme to the document root.
  useEffect(() => {
    const theme = prefs?.theme ?? 'dark'
    const root = document.documentElement
    if (theme === 'system') {
      const media = window.matchMedia('(prefers-color-scheme: light)')
      const apply = (): void => {
        root.dataset.theme = media.matches ? 'light' : 'dark'
      }
      apply()
      media.addEventListener('change', apply)
      return () => media.removeEventListener('change', apply)
    }
    root.dataset.theme = theme
    return undefined
  }, [prefs?.theme])

  // Main-process events.
  useEffect(() => {
    const offStatus = window.rd.events.onSshStatus((info) => {
      const panel = useApp.getState().panels.find((p) => p.connectionId === info.connectionId)
      if (!panel) return
      patchPanel(panel.id, {
        sshSessionId: info.status === 'connected' ? info.sessionId : panel.sshSessionId,
        sshStatus: info.status,
        sshError: info.error
      })
      if (info.status === 'error' && info.error) {
        toast('error', `SSH (${info.connectionId}): ${info.error}`)
      }
    })

    const offProgress = window.rd.events.onTransferProgress(({ task }) => {
      upsertTransfer(task)
      if (task.status === 'error' && task.error) {
        toast('error', `Transfer of "${task.name}" failed.\n${task.error}`)
      }
    })

    const offProbe = window.rd.events.onProbeResult(({ connectionId, result }) => {
      const panel = useApp.getState().panels.find((p) => p.connectionId === connectionId)
      if (panel) patchPanel(panel.id, { probe: result })
    })

    const offPrompt = window.rd.events.onSshPrompt((payload) => {
      setPrompt(payload)
      setAnswers(payload.prompts.map(() => ''))
    })

    return () => {
      offStatus()
      offProgress()
      offProbe()
      offPrompt()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (!ready) {
    return (
      <div className="empty">
        <Loader2 size={24} className="spin" />
        <p>Starting RemoteDeck…</p>
      </div>
    )
  }

  return (
    <div className="app">
      <Sidebar />
      <div className="main">
        <TabStrip />
        {view === 'panel' ? (
          <div className="panel-stack">
            {panels.map((panel) => {
              const connection = connections.find((c) => c.id === panel.connectionId)
              if (!connection) return null
              return (
                <PanelView
                  key={panel.id}
                  panel={panel}
                  connection={connection}
                  visible={activePanelId === panel.id}
                />
              )
            })}
            {panels.length === 0 ? (
              <div className="empty">
                <Monitor size={26} />
                <p>Nothing open. Pick a host from the list.</p>
              </div>
            ) : null}
          </div>
        ) : view === 'screenshots' ? (
          <Screenshots />
        ) : view === 'settings' ? (
          <Settings />
        ) : (
          <Home />
        )}
        <TransferDock />
      </div>

      <ConnectionEditor />
      <TailscaleBrowser />
      <Toasts />

      {prompt ? (
        <Modal
          title={prompt.name || 'The server is asking for something'}
          width="narrow"
          onClose={() => {
            // Answer with blanks rather than leaving the handshake hanging.
            void window.rd.ssh.answerPrompt(
              prompt.sessionId,
              prompt.requestId,
              prompt.prompts.map(() => '')
            )
            setPrompt(null)
          }}
          footer={
            <button
              className="btn primary"
              onClick={() => {
                void window.rd.ssh.answerPrompt(prompt.sessionId, prompt.requestId, answers)
                setPrompt(null)
              }}
            >
              Send
            </button>
          }
        >
          {prompt.instructions ? (
            <p style={{ marginTop: 0, whiteSpace: 'pre-wrap' }}>{prompt.instructions}</p>
          ) : null}
          {prompt.prompts.map((p, i) => (
            <div className="field" key={i} style={{ marginBottom: 10 }}>
              <label htmlFor={`kbi-${i}`}>{p.prompt}</label>
              <input
                id={`kbi-${i}`}
                type={p.echo ? 'text' : 'password'}
                value={answers[i] ?? ''}
                autoFocus={i === 0}
                onChange={(e) =>
                  setAnswers((prev) => {
                    const next = [...prev]
                    next[i] = e.target.value
                    return next
                  })
                }
              />
            </div>
          ))}
        </Modal>
      ) : null}
    </div>
  )
}
