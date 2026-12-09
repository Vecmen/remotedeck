import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import RFB from '@novnc/novnc'
import { AlertCircle, Loader2, MonitorOff, Power } from 'lucide-react'
import { useApp, type Panel } from '../store'
import { errorText } from '../actions'
import { useMeasure } from '../hooks/useMeasure'
import type { Connection, RemoteMonitor } from '@shared/types'

interface Props {
  panel: Panel
  connection: Connection
  /** Rendered but hidden when another tab is in front; keeps the session alive. */
  visible: boolean
  /** Called when the server wants credentials and none are saved. */
  onRequestCredentials: (types: string[]) => void
  registerViewer: (handle: ViewerHandle | null) => void
}

export interface ViewerHandle {
  /** PNG data URL of the current framebuffer, or null when not connected. */
  capture: () => string | null
  sendCtrlAltDel: () => void
  pasteToRemote: (text: string) => void
  focus: () => void
  /** Answer a pending credentialsrequired event on the live session. */
  sendPassword: (password: string) => void
  /** Framebuffer size, or null before the first update. */
  framebuffer: () => { width: number; height: number } | null
}

/** Pick the monitor rect to show, or the whole framebuffer. */
function cropRect(
  monitors: RemoteMonitor[],
  selected: string | null,
  fb: { width: number; height: number }
): { x: number; y: number; width: number; height: number } {
  if (selected === null) return { x: 0, y: 0, width: fb.width, height: fb.height }
  const monitor = monitors.find((m) => m.name === selected)
  if (!monitor) return { x: 0, y: 0, width: fb.width, height: fb.height }

  // Clamp to the framebuffer: a probe can report geometry that no longer
  // matches the server's current framebuffer (for example after a resize).
  const x = Math.max(0, Math.min(monitor.x, Math.max(0, fb.width - 1)))
  const y = Math.max(0, Math.min(monitor.y, Math.max(0, fb.height - 1)))
  return {
    x,
    y,
    width: Math.max(1, Math.min(monitor.width, fb.width - x)),
    height: Math.max(1, Math.min(monitor.height, fb.height - y))
  }
}

export function VncViewer({
  panel,
  connection,
  visible,
  onRequestCredentials,
  registerViewer
}: Props) {
  const patchPanel = useApp((s) => s.patchPanel)
  const toast = useApp((s) => s.toast)

  const stageRef = useRef<HTMLDivElement>(null)
  const rfbRef = useRef<RFB | null>(null)
  const [areaRef, areaSize] = useMeasure<HTMLDivElement>()
  const [framebuffer, setFramebuffer] = useState<{ width: number; height: number } | null>(null)

  const display = panel.probe?.displays.find((d) => d.id === panel.selectedDisplayId)
  const monitors = display?.monitors ?? []

  // --- RFB lifecycle -------------------------------------------------------

  useEffect(() => {
    const url = panel.vncUrl
    const target = stageRef.current
    if (!url || !target) return

    let rfb: RFB
    try {
      rfb = new RFB(target, url, {
        shared: connection.vnc.shared,
        credentials: connection.vnc.username ? { username: connection.vnc.username } : undefined
      })
    } catch (err) {
      patchPanel(panel.id, { vncStatus: 'error', vncError: errorText(err) })
      return
    }

    rfbRef.current = rfb
    rfb.background = '#000'
    rfb.viewOnly = connection.vnc.viewOnly
    rfb.qualityLevel = connection.vnc.quality
    rfb.compressionLevel = connection.vnc.compression
    rfb.focusOnClick = true
    // We size the stage ourselves and let noVNC scale the canvas into it; see
    // the crop-window comment in styles.css for why this must not be a CSS
    // transform.
    rfb.clipViewport = false
    rfb.scaleViewport = connection.vnc.scaling !== 'none'
    rfb.resizeSession = connection.vnc.scaling === 'remote'

    const readFramebuffer = (): void => {
      const canvas = target.querySelector('canvas')
      if (canvas && canvas.width > 0 && canvas.height > 0) {
        setFramebuffer((prev) =>
          prev?.width === canvas.width && prev.height === canvas.height
            ? prev
            : { width: canvas.width, height: canvas.height }
        )
      }
    }

    const onConnect = (): void => {
      patchPanel(panel.id, { vncStatus: 'connected', vncError: undefined })
      readFramebuffer()
    }

    const onDisconnect = (e: Event): void => {
      const detail = (e as CustomEvent<{ clean: boolean }>).detail
      patchPanel(panel.id, {
        vncStatus: detail?.clean ? 'disconnected' : 'error',
        vncError: detail?.clean
          ? undefined
          : 'The desktop connection dropped. The server may have stopped, or the tunnel closed.'
      })
      rfbRef.current = null
    }

    const onCredentials = (e: Event): void => {
      const types = (e as CustomEvent<{ types: string[] }>).detail?.types ?? ['password']
      // Try the saved password first; only bother the user when there is none.
      // The connection stays open while we fetch it, so sendCredentials works.
      void window.rd.secrets
        .vncPassword(connection.id)
        .then((saved) => {
          if (saved) {
            rfb.sendCredentials({
              password: saved,
              username: connection.vnc.username || undefined
            })
          } else {
            onRequestCredentials(types)
          }
        })
        .catch(() => onRequestCredentials(types))
    }

    const onSecurityFailure = (e: Event): void => {
      const detail = (e as CustomEvent<{ status: number; reason?: string }>).detail
      patchPanel(panel.id, {
        vncStatus: 'error',
        vncError:
          `The VNC server rejected authentication (status ${detail?.status}).` +
          (detail?.reason ? `\n${detail.reason}` : '') +
          '\nCheck the VNC password in this connection’s settings.'
      })
    }

    const onDesktopName = (e: Event): void => {
      const name = (e as CustomEvent<{ name: string }>).detail?.name
      patchPanel(panel.id, { vncDesktopName: name })
    }

    const onServerVerification = (): void => {
      // Only fires for RSA-AES security types. We already pin the SSH host key
      // and tunnel by default, so accept and let the user see the desktop.
      rfb.approveServer()
    }

    // The remote selection arrives as an RFB clipboard event. Mirrored to the
    // host clipboard through the main process rather than navigator.clipboard,
    // so copy out of a desktop and paste into one use the same path.
    const onClipboard = (e: Event): void => {
      const text = (e as CustomEvent<{ text: string }>).detail?.text
      if (typeof text === 'string' && text.length > 0) {
        void window.rd.clipboard.write(text).catch(() => undefined)
      }
    }

    rfb.addEventListener('connect', onConnect)
    rfb.addEventListener('disconnect', onDisconnect)
    rfb.addEventListener('credentialsrequired', onCredentials)
    rfb.addEventListener('securityfailure', onSecurityFailure)
    rfb.addEventListener('desktopname', onDesktopName)
    rfb.addEventListener('serververification', onServerVerification)
    rfb.addEventListener('clipboard', onClipboard)

    // The framebuffer size can change after connect (RandR resize), and noVNC
    // has no event for it, so watch the canvas element instead.
    const canvasObserver = new MutationObserver(readFramebuffer)
    canvasObserver.observe(target, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['width', 'height']
    })

    return () => {
      canvasObserver.disconnect()
      rfb.removeEventListener('connect', onConnect)
      rfb.removeEventListener('disconnect', onDisconnect)
      rfb.removeEventListener('credentialsrequired', onCredentials)
      rfb.removeEventListener('securityfailure', onSecurityFailure)
      rfb.removeEventListener('desktopname', onDesktopName)
      rfb.removeEventListener('serververification', onServerVerification)
      rfb.removeEventListener('clipboard', onClipboard)
      try {
        rfb.disconnect()
      } catch {
        /* already gone */
      }
      if (rfbRef.current === rfb) rfbRef.current = null
      setFramebuffer(null)
    }
    // Re-create the viewer only when the endpoint changes. Setting-level changes
    // are applied by the effect below without tearing down the session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel.vncUrl, panel.id])

  // Apply live setting changes to the running session.
  useEffect(() => {
    const rfb = rfbRef.current
    if (!rfb) return
    rfb.viewOnly = connection.vnc.viewOnly
    rfb.qualityLevel = connection.vnc.quality
    rfb.compressionLevel = connection.vnc.compression
    rfb.scaleViewport = connection.vnc.scaling !== 'none'
    rfb.resizeSession = connection.vnc.scaling === 'remote'
  }, [
    connection.vnc.viewOnly,
    connection.vnc.quality,
    connection.vnc.compression,
    connection.vnc.scaling
  ])

  // --- Imperative handle for the toolbar -----------------------------------

  const capture = useCallback((): string | null => {
    const rfb = rfbRef.current
    if (!rfb || panel.vncStatus !== 'connected') return null
    try {
      return rfb.toDataURL('image/png')
    } catch (err) {
      toast('error', `Could not capture the viewer: ${errorText(err)}`)
      return null
    }
  }, [panel.vncStatus, toast])

  useEffect(() => {
    const handle: ViewerHandle = {
      capture,
      sendCtrlAltDel: () => rfbRef.current?.sendCtrlAltDel(),
      pasteToRemote: (text) => rfbRef.current?.clipboardPasteFrom(text),
      focus: () => rfbRef.current?.focus(),
      sendPassword: (password) =>
        rfbRef.current?.sendCredentials({
          password,
          username: connection.vnc.username || undefined
        }),
      framebuffer: () => framebuffer
    }
    registerViewer(handle)
    return () => registerViewer(null)
  }, [capture, framebuffer, registerViewer, connection.vnc.username])

  // Keep remote keyboard focus in step with the visible tab, so typing in the
  // terminal never leaks keystrokes to the remote desktop.
  useEffect(() => {
    if (!rfbRef.current) return
    if (visible) rfbRef.current.focus()
    else rfbRef.current.blur()
  }, [visible, panel.vncStatus])

  // --- Geometry ------------------------------------------------------------

  const geometry = useMemo(() => {
    if (!framebuffer || areaSize.width < 1 || areaSize.height < 1) return null

    const rect = cropRect(monitors, panel.selectedMonitor, framebuffer)
    const oneToOne = connection.vnc.scaling === 'none'
    const scale = oneToOne
      ? 1
      : Math.min(areaSize.width / rect.width, areaSize.height / rect.height)

    return {
      rect,
      scale,
      // Visible window: the monitor rect at the chosen scale, never larger
      // than the area we have.
      windowWidth: Math.min(areaSize.width, Math.round(rect.width * scale)),
      windowHeight: Math.min(areaSize.height, Math.round(rect.height * scale)),
      // Stage holds the entire framebuffer scaled; noVNC derives its own scale
      // from this element's size, which keeps pointer mapping exact.
      stageWidth: Math.round(framebuffer.width * scale),
      stageHeight: Math.round(framebuffer.height * scale),
      offsetX: -Math.round(rect.x * scale),
      offsetY: -Math.round(rect.y * scale),
      oneToOne
    }
  }, [framebuffer, areaSize, monitors, panel.selectedMonitor, connection.vnc.scaling])

  // --- Render --------------------------------------------------------------

  const overlay = (() => {
    if (panel.vncStatus === 'error') {
      return (
        <div className="viewer-overlay">
          <AlertCircle size={28} color="var(--error)" />
          <h3>Cannot show this desktop</h3>
          <div className="err-text">{panel.vncError ?? 'Unknown error.'}</div>
        </div>
      )
    }
    if (panel.vncStatus === 'connecting') {
      return (
        <div className="viewer-overlay">
          <Loader2 size={26} className="spin" />
          <h3>Connecting to the desktop…</h3>
          <p>
            {panel.vncPort
              ? `Port ${panel.vncPort}${connection.vnc.tunnelOverSsh ? ' through the SSH tunnel' : ' directly'}.`
              : null}
          </p>
        </div>
      )
    }
    if (panel.vncStatus === 'disconnected') {
      return (
        <div className="viewer-overlay">
          <Power size={26} />
          <h3>Disconnected</h3>
          <p>The desktop session ended.</p>
        </div>
      )
    }
    if (panel.vncStatus === 'idle') {
      return (
        <div className="viewer-overlay">
          <MonitorOff size={26} />
          <h3>No desktop session</h3>
          <p>Use Connect in the toolbar above to open the remote desktop.</p>
        </div>
      )
    }
    if (!framebuffer) {
      return (
        <div className="viewer-overlay">
          <Loader2 size={26} className="spin" />
          <h3>Waiting for the first frame…</h3>
        </div>
      )
    }
    return null
  })()

  return (
    <div className="viewer-wrap">
      <div className="viewer-area" ref={areaRef}>
        <div
          className={`crop-window${geometry?.oneToOne ? ' scrollable' : ''}`}
          style={{
            width: geometry ? geometry.windowWidth : '100%',
            height: geometry ? geometry.windowHeight : '100%'
          }}
        >
          <div
            className="rfb-stage"
            ref={stageRef}
            style={{
              width: geometry ? geometry.stageWidth : '100%',
              height: geometry ? geometry.stageHeight : '100%',
              left: geometry ? geometry.offsetX : 0,
              top: geometry ? geometry.offsetY : 0
            }}
          />
        </div>
        {overlay}
      </div>
    </div>
  )
}
