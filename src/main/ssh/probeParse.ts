/**
 * Pure parsers for remote probe output. Kept free of Electron and ssh2 imports
 * so they can be exercised directly against captured command output.
 */
import type { RemoteMonitor, VncServerProcess } from '@shared/types'

/**
 * `xrandr --listmonitors` emits one line per monitor:
 *   ` 0: +*DP-1 2560/597x1440/336+0+0  DP-1`
 * where `*` marks the primary and the slashes carry physical millimetres.
 * The millimetre parts are absent on some drivers, hence the optional groups.
 */
export function parseListMonitors(text: string): RemoteMonitor[] {
  const monitors: RemoteMonitor[] = []
  const re =
    /^\s*(\d+):\s+([+*]*)(\S+)\s+(\d+)(?:\/(\d+))?x(\d+)(?:\/(\d+))?\+(-?\d+)\+(-?\d+)/
  for (const line of text.split('\n')) {
    const m = re.exec(line)
    if (!m) continue
    const [, , flags, name, w, wmm, h, hmm, x, y] = m
    monitors.push({
      name,
      primary: flags.includes('*'),
      width: Number(w),
      height: Number(h),
      x: Number(x),
      y: Number(y),
      widthMm: wmm ? Number(wmm) : undefined,
      heightMm: hmm ? Number(hmm) : undefined
    })
  }
  return monitors
}

/** `Screen 0: minimum 320 x 200, current 4480 x 1440, maximum 16384 x 16384` */
export function parseScreenSize(text: string): { width: number; height: number } | undefined {
  const m = /current\s+(\d+)\s*x\s*(\d+)/i.exec(text)
  return m ? { width: Number(m[1]), height: Number(m[2]) } : undefined
}

/**
 * Pull the active refresh rate out of `xrandr --current`.
 *
 * xrandr prints a connector line, then its modes indented beneath it, with the
 * current one marked by `*`. There is no "Hz" suffix, so we follow the layout:
 *
 *   DP-1 connected primary 2560x1440+0+0 (normal) 597mm x 336mm
 *      2560x1440    143.86*+  59.95
 */
export function parseRefreshRates(text: string): Map<string, number> {
  const rates = new Map<string, number>()
  let connector: string | null = null

  for (const line of text.split('\n')) {
    const header = /^(\S+)\s+(connected|disconnected)/.exec(line)
    if (header) {
      connector = header[2] === 'connected' ? header[1] : null
      continue
    }
    if (!connector) continue
    // An indented mode line; the rate marked with `*` is the active one.
    const mode = /^\s+\d+x\d+\s+(.*)$/.exec(line)
    if (!mode) continue
    const active = /(\d+(?:\.\d+)?)\s*\*/.exec(mode[1])
    if (active) {
      rates.set(connector, Math.round(Number(active[1])))
      connector = null
    }
  }
  return rates
}

/**
 * `vncserver -list` on TigerVNC:
 *   X DISPLAY #     RFB PORT #      PROCESS ID
 *   :1              5901            12345
 */
export function parseVncServerList(
  text: string
): { displayNumber: number; port: number; pid: number }[] {
  const out: { displayNumber: number; port: number; pid: number }[] = []
  for (const line of text.split('\n')) {
    const m = /^\s*:(\d+)\s+(\d+)\s+(\d+)/.exec(line)
    if (m) {
      out.push({ displayNumber: Number(m[1]), port: Number(m[2]), pid: Number(m[3]) })
    }
  }
  return out
}

export function isLoopback(addr: string): boolean {
  const a = addr.replace(/^\[|\]$/g, '')
  return a === '127.0.0.1' || a === '::1' || a.startsWith('127.')
}

/** Parse `ss -ltnp` / `netstat -ltnp` output for RFB listeners. */
export function parseLinuxListeners(text: string): VncServerProcess[] {
  const found = new Map<number, VncServerProcess>()
  for (const line of text.split('\n')) {
    if (!/LISTEN/i.test(line)) continue
    // The local address is the first address:port pair on the line. `ss` writes
    // `*:5901`, `127.0.0.1:5901` or `[::1]:5901`; netstat uses `0.0.0.0:5901`.
    const addrMatch = /(\[[0-9a-fA-F:]+\]|[0-9a-zA-Z.*:]+):(\d{2,5})(?=\s)/.exec(line)
    if (!addrMatch) continue
    const addr = addrMatch[1]
    const port = Number(addrMatch[2])
    if (port < 5800 || port > 5999) continue

    let process: string | undefined
    let pid: number | undefined
    const ssProc = /users:\(\("([^"]+)",pid=(\d+)/.exec(line)
    if (ssProc) {
      process = ssProc[1]
      pid = Number(ssProc[2])
    } else {
      const netstatProc = /\s(\d+)\/(\S+)\s*$/.exec(line)
      if (netstatProc) {
        pid = Number(netstatProc[1])
        process = netstatProc[2]
      }
    }

    const loopbackOnly = isLoopback(addr)
    const existing = found.get(port)
    if (existing) {
      // A port bound on both loopback and a real interface is reachable.
      existing.loopbackOnly = existing.loopbackOnly && loopbackOnly
      existing.process ??= process
      existing.pid ??= pid
    } else {
      found.set(port, {
        port,
        displayNumber: port >= 5900 && port <= 5999 ? port - 5900 : undefined,
        process,
        pid,
        loopbackOnly
      })
    }
  }
  return [...found.values()].sort((a, b) => a.port - b.port)
}

/** Parse the `loginctl show-session` rows, one session per line. */
export function parseSessions(text: string): Map<string, { user?: string; type?: string }> {
  const byDisplay = new Map<string, { user?: string; type?: string }>()
  for (const row of text.split('\n')) {
    if (!row.trim()) continue
    const fields: Record<string, string> = {}
    for (const pair of row.split(';')) {
      const idx = pair.indexOf('=')
      if (idx > 0) fields[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim()
    }
    if (fields.Display) {
      byDisplay.set(fields.Display, { user: fields.Name, type: fields.Type })
    }
  }
  return byDisplay
}

/** Windows `Get-NetTCPConnection` rows, with a `netstat -ano` fallback. */
export function parseWindowsListeners(text: string): VncServerProcess[] {
  const found = new Map<number, VncServerProcess>()
  for (const line of text.split('\n')) {
    const parts = line.trim().split('|')
    if (parts.length >= 2 && /^\d+$/.test(parts[1])) {
      const port = Number(parts[1])
      if (port < 5800 || port > 5999) continue
      const addr = parts[0]
      const loopbackOnly = isLoopback(addr)
      const existing = found.get(port)
      if (existing) {
        existing.loopbackOnly = existing.loopbackOnly && loopbackOnly
      } else {
        found.set(port, {
          port,
          displayNumber: port >= 5900 && port <= 5999 ? port - 5900 : undefined,
          pid: parts[2] ? Number(parts[2]) : undefined,
          process: parts[3] || undefined,
          loopbackOnly
        })
      }
      continue
    }
    // netstat -ano fallback: "  TCP  0.0.0.0:5900  0.0.0.0:0  LISTENING  1234"
    const m = /TCP\s+(\S+):(\d+)\s+\S+\s+LISTENING\s+(\d+)/i.exec(line)
    if (m) {
      const port = Number(m[2])
      if (port < 5800 || port > 5999) continue
      if (!found.has(port)) {
        found.set(port, {
          port,
          displayNumber: port >= 5900 && port <= 5999 ? port - 5900 : undefined,
          pid: Number(m[3]),
          loopbackOnly: isLoopback(m[1])
        })
      }
    }
  }
  return [...found.values()].sort((a, b) => a.port - b.port)
}

/** Parse the `[System.Windows.Forms.Screen]::AllScreens` rows. */
export function parseWindowsScreens(text: string): RemoteMonitor[] {
  const monitors: RemoteMonitor[] = []
  if (!text || text.includes('--ERROR')) return monitors
  for (const line of text.split('\n')) {
    const parts = line.trim().split('|')
    if (parts.length < 6) continue
    const [name, w, h, x, y, primary] = parts
    const width = Number(w)
    const height = Number(h)
    if (!width || !height) continue
    monitors.push({
      name: name.replace(/^\\\\\.\\/, ''),
      primary: /true/i.test(primary),
      width,
      height,
      x: Number(x) || 0,
      y: Number(y) || 0
    })
  }
  return monitors
}

/** Parse `Get-CimInstance Win32_VideoController` rows, laid out left to right. */
export function parseWindowsVideoControllers(text: string): RemoteMonitor[] {
  const monitors: RemoteMonitor[] = []
  let offsetX = 0
  for (const line of text.split('\n')) {
    const parts = line.trim().split('|')
    if (parts.length < 3) continue
    const width = Number(parts[1])
    const height = Number(parts[2])
    if (!width || !height) continue
    monitors.push({
      name: parts[0],
      primary: monitors.length === 0,
      width,
      height,
      x: offsetX,
      y: 0,
      refreshHz: parts[3] ? Number(parts[3]) || undefined : undefined
    })
    offsetX += width
  }
  return monitors
}

/**
 * Take the lines after a `--MARKER` line, up to the next line beginning `--`.
 *
 * Done by walking lines rather than with a regex: a lookahead of `(?=^--|$)`
 * under the `m` flag matches the end of the *first* line, which silently
 * yields an empty block.
 */
export function extractMarkerBlock(body: string, marker: string): string {
  const lines = body.split('\n')
  const start = lines.findIndex((line) => line.trimEnd() === marker)
  if (start === -1) return ''
  const collected: string[] = []
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i].startsWith('--')) break
    collected.push(lines[i])
  }
  return collected.join('\n')
}

/** Split one display's block out of the DISPLAYS section. */
export function parseDisplayBlock(body: string): {
  error?: string
  monitors: RemoteMonitor[]
  screen?: { width: number; height: number }
  rates: Map<string, number>
} {
  const error = /^--ERROR (.+)$/m.exec(body)?.[1]
  const monitorsText = extractMarkerBlock(body, '--MONITORS')
  const screenText = extractMarkerBlock(body, '--SCREEN')
  const modesText = extractMarkerBlock(body, '--MODES')

  const monitors = parseListMonitors(monitorsText)
  const rates = parseRefreshRates(modesText)
  for (const monitor of monitors) {
    const hz = rates.get(monitor.name)
    if (hz) monitor.refreshHz = hz
  }

  return { error, monitors, screen: parseScreenSize(screenText), rates }
}
