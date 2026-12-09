import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Loader2, PlugZap, TerminalSquare } from 'lucide-react'
import { useApp, type Panel } from '../store'
import { ensureSsh, errorText } from '../actions'

interface Props {
  panel: Panel
  visible: boolean
}

const DARK_THEME = {
  background: '#0f1115',
  foreground: '#e4e7ec',
  cursor: '#4c8dff',
  cursorAccent: '#0f1115',
  selectionBackground: '#2f5fb0aa',
  black: '#1a1d23',
  red: '#f4636b',
  green: '#38c172',
  yellow: '#e0a83c',
  blue: '#4c8dff',
  magenta: '#c08bf0',
  cyan: '#35b8c4',
  white: '#c7ccd6',
  brightBlack: '#5c6472',
  brightRed: '#ff8088',
  brightGreen: '#5bd98c',
  brightYellow: '#f0c160',
  brightBlue: '#78a9ff',
  brightMagenta: '#d4a8f7',
  brightCyan: '#5cd0da',
  brightWhite: '#f2f4f8'
}

const LIGHT_THEME = {
  background: '#ffffff',
  foreground: '#1a1d23',
  cursor: '#2563eb',
  cursorAccent: '#ffffff',
  selectionBackground: '#93b4f588'
}

/** Decode base64 shell output into the bytes xterm expects. */
function decodeBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function SshTerminal({ panel, visible }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const shellIdRef = useRef<string | null>(null)
  const prefs = useApp((s) => s.prefs)
  const toast = useApp((s) => s.toast)
  const sessionId = panel.sshSessionId
  const connected = panel.sshStatus === 'connected'

  // Create the terminal once.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const term = new Terminal({
      fontFamily: "'Cascadia Mono', Consolas, 'SF Mono', Menlo, monospace",
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 10_000,
      allowProposedApi: true,
      theme: prefs?.theme === 'light' ? LIGHT_THEME : DARK_THEME
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new WebLinksAddon((_event, uri) => void window.rd.app.openExternal(uri)))
    term.open(host)
    termRef.current = term
    fitRef.current = fit

    const resizeObserver = new ResizeObserver(() => {
      // Fitting a hidden element yields nonsense dimensions.
      if (host.clientWidth > 0 && host.clientHeight > 0) {
        try {
          fit.fit()
        } catch {
          /* layout not settled yet */
        }
      }
    })
    resizeObserver.observe(host)

    return () => {
      resizeObserver.disconnect()
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Follow the theme.
  useEffect(() => {
    if (termRef.current) {
      termRef.current.options.theme = prefs?.theme === 'light' ? LIGHT_THEME : DARK_THEME
    }
  }, [prefs?.theme])

  // Re-fit when this pane comes to the front.
  useEffect(() => {
    if (!visible) return
    const timer = setTimeout(() => {
      try {
        fitRef.current?.fit()
        const term = termRef.current
        if (term && sessionId && shellIdRef.current) {
          void window.rd.ssh.resizeShell(sessionId, shellIdRef.current, term.cols, term.rows)
        }
        term?.focus()
      } catch {
        /* ignore */
      }
    }, 30)
    return () => clearTimeout(timer)
  }, [visible, sessionId])

  // Open the remote shell once SSH is up.
  useEffect(() => {
    const term = termRef.current
    if (!term || !sessionId || !connected || shellIdRef.current) return

    let cancelled = false
    void (async () => {
      try {
        fitRef.current?.fit()
        const shellId = await window.rd.ssh.openShell(
          sessionId,
          Math.max(20, term.cols),
          Math.max(5, term.rows)
        )
        if (cancelled) {
          void window.rd.ssh.closeShell(sessionId, shellId)
          return
        }
        shellIdRef.current = shellId
      } catch (err) {
        term.writeln(`\r\n\x1b[31mCould not open a shell: ${errorText(err)}\x1b[0m`)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [sessionId, connected])

  // Close the shell when SSH goes away, so a reconnect opens a fresh one.
  useEffect(() => {
    if (connected) return
    shellIdRef.current = null
    termRef.current?.writeln('\r\n\x1b[33m— session closed —\x1b[0m')
  }, [connected])

  // Stream remote output in, and local keystrokes out.
  useEffect(() => {
    const term = termRef.current
    if (!term) return

    const offData = window.rd.events.onSshData((payload) => {
      if (payload.sessionId !== sessionId) return
      if (shellIdRef.current && payload.shellId !== shellIdRef.current) return
      term.write(decodeBase64(payload.data))
    })

    const offClosed = window.rd.events.onSshShellClosed((payload) => {
      if (payload.shellId === shellIdRef.current) {
        shellIdRef.current = null
        term.writeln('\r\n\x1b[33m— shell exited —\x1b[0m')
      }
    })

    const dataSub = term.onData((data) => {
      if (sessionId && shellIdRef.current) {
        void window.rd.ssh.writeShell(sessionId, shellIdRef.current, data)
      }
    })

    const resizeSub = term.onResize(({ cols, rows }) => {
      if (sessionId && shellIdRef.current) {
        void window.rd.ssh.resizeShell(sessionId, shellIdRef.current, cols, rows)
      }
    })

    return () => {
      offData()
      offClosed()
      dataSub.dispose()
      resizeSub.dispose()
    }
  }, [sessionId])

  const reconnect = async (): Promise<void> => {
    shellIdRef.current = null
    termRef.current?.clear()
    const id = await ensureSsh(panel.connectionId)
    if (!id) toast('error', 'Could not reconnect the SSH session.')
  }

  return (
    <div className="term-wrap">
      {!sessionId || !connected ? (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '7px 10px',
            borderBottom: '1px solid var(--border)',
            background: 'var(--bg-raised)',
            flex: 'none'
          }}
        >
          {panel.sshStatus === 'connecting' ? (
            <>
              <Loader2 size={14} className="spin" />
              <span>Connecting over SSH…</span>
            </>
          ) : (
            <>
              <TerminalSquare size={14} color="var(--text-faint)" />
              <span style={{ color: 'var(--text-dim)' }}>
                {panel.sshError ?? 'SSH is not connected.'}
              </span>
              <span className="spacer" style={{ flex: 1 }} />
              <button className="btn sm" onClick={() => void reconnect()}>
                <PlugZap size={13} /> Connect
              </button>
            </>
          )}
        </div>
      ) : null}
      <div className="term-host" ref={hostRef} />
    </div>
  )
}
