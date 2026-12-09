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

/**
 * Build xterm's palette from the active theme's CSS variables.
 *
 * xterm renders to a canvas and cannot read CSS variables itself, so every
 * colour has to be resolved to a concrete value and handed over. Driving it
 * from the same custom properties the rest of the UI uses means a new theme
 * only has to define variables -- no terminal-specific code changes.
 */
function readTerminalTheme(): Record<string, string> {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string, fallback: string): string => {
    const value = css.getPropertyValue(name).trim()
    return value || fallback
  }
  const background = v('--term-bg', '#0f1115')
  return {
    background,
    foreground: v('--term-fg', '#e4e7ec'),
    cursor: v('--term-cursor', '#4c8dff'),
    cursorAccent: background,
    selectionBackground: v('--term-selection', '#2f5fb0aa'),
    black: v('--term-black', '#1a1d23'),
    red: v('--term-red', '#f4636b'),
    green: v('--term-green', '#38c172'),
    yellow: v('--term-yellow', '#e0a83c'),
    blue: v('--term-blue', '#4c8dff'),
    magenta: v('--term-magenta', '#c08bf0'),
    cyan: v('--term-cyan', '#35b8c4'),
    white: v('--term-white', '#c7ccd6'),
    brightBlack: v('--term-bright-black', '#5c6472'),
    brightRed: v('--term-bright-red', '#ff8088'),
    brightGreen: v('--term-bright-green', '#5bd98c'),
    brightYellow: v('--term-bright-yellow', '#f0c160'),
    brightBlue: v('--term-bright-blue', '#78a9ff'),
    brightMagenta: v('--term-bright-magenta', '#d4a8f7'),
    brightCyan: v('--term-bright-cyan', '#5cd0da'),
    brightWhite: v('--term-bright-white', '#f2f4f8')
  }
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
  const sessionIdRef = useRef<string | null>(null)
  const toast = useApp((s) => s.toast)
  const sessionId = panel.sshSessionId
  const connected = panel.sshStatus === 'connected'
  sessionIdRef.current = sessionId ?? null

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
      theme: readTerminalTheme()
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new WebLinksAddon((_event, uri) => void window.rd.app.openExternal(uri)))
    term.open(host)
    termRef.current = term
    fitRef.current = fit

    /*
     * Terminal clipboard.
     *
     * Ctrl+Shift+C / Ctrl+Shift+V rather than Ctrl+C / Ctrl+V, because Ctrl+C
     * must keep sending SIGINT -- that is the whole reason terminals use the
     * shifted pair. Ctrl+Shift+C with no selection is passed through rather
     * than swallowed, so it still reaches the remote program.
     *
     * Returning false tells xterm not to process the event itself.
     */
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown' || !event.ctrlKey || !event.shiftKey) return true
      const key = event.key.toLowerCase()

      if (key === 'c') {
        const selection = term.getSelection()
        if (!selection) return true
        void window.rd.clipboard.write(selection)
        return false
      }

      if (key === 'v') {
        void window.rd.clipboard
          .read()
          .then((text) => {
            const session = sessionIdRef.current
            if (!text || !session || !shellIdRef.current) return
            return window.rd.ssh.writeShell(session, shellIdRef.current, text)
          })
          .catch(() => undefined)
        return false
      }

      return true
    })

    // Right-click pastes, the Windows console convention. Selecting text does
    // not auto-copy, so this cannot clobber what the user just selected.
    const onContextMenu = (event: MouseEvent): void => {
      event.preventDefault()
      void window.rd.clipboard
        .read()
        .then((text) => {
          const session = sessionIdRef.current
          if (!text || !session || !shellIdRef.current) return
          return window.rd.ssh.writeShell(session, shellIdRef.current, text)
        })
        .catch(() => undefined)
    }
    host.addEventListener('contextmenu', onContextMenu)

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
      host.removeEventListener('contextmenu', onContextMenu)
      resizeObserver.disconnect()
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Follow the theme.
  //
  // Watching the root element rather than reacting to `prefs.theme` directly:
  // the attribute is set by an effect in App, and a child's effect runs before
  // its parent's, so reading the variables here on a prefs change would pick up
  // the previous theme's values. The observer fires after the attribute lands.
  useEffect(() => {
    const apply = (): void => {
      if (termRef.current) termRef.current.options.theme = readTerminalTheme()
    }
    apply()
    const observer = new MutationObserver(apply)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    })
    return () => observer.disconnect()
  }, [])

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
