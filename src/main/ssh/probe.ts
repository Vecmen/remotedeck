import { sshManager, type SshSession } from './manager'
import { LINUX_PROBE, windowsProbeCommand, parseSections } from './probeScripts'
import {
  parseDisplayBlock,
  parseLinuxListeners,
  parseSessions,
  parseVncServerList,
  parseWindowsListeners,
  parseWindowsScreens,
  parseWindowsVideoControllers
} from './probeParse'
import type {
  ProbeResult,
  RemoteCapabilities,
  RemoteDisplay,
  RemoteMonitor,
  VncServerProcess
} from '@shared/types'

// ---------------------------------------------------------------------------
// Linux
// ---------------------------------------------------------------------------

async function probeLinux(session: SshSession): Promise<ProbeResult> {
  const warnings: string[] = []
  const res = await session.exec(LINUX_PROBE, 45_000)
  const sections = parseSections(res.stdout)

  if (!('END' in sections)) {
    warnings.push('The remote probe did not finish cleanly; results may be incomplete.')
  }

  const tools = new Set(
    (sections.TOOLS ?? '')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
  )

  const capabilities: RemoteCapabilities = {
    xrandr: tools.has('xrandr'),
    vncserverCli: tools.has('vncserver'),
    screenshotTool: (['maim', 'import', 'scrot', 'gnome-screenshot', 'xwd'] as const).find((t) =>
      tools.has(t)
    ),
    wayland: false
  }

  if (!capabilities.xrandr) {
    warnings.push(
      'xrandr is not installed on the remote host, so individual monitors cannot be detected. ' +
        'Install x11-xserver-utils (Debian/Ubuntu) or xorg-x11-server-utils (RHEL/Fedora).'
    )
  }
  if (!capabilities.screenshotTool) {
    warnings.push(
      'No remote screenshot tool was found. Install ImageMagick (import), maim or scrot to ' +
        'capture displays you are not currently viewing.'
    )
  }

  const listeners = parseLinuxListeners(sections.LISTEN ?? '')
  const vncList = parseVncServerList(sections.VNCLIST ?? '')
  const sessionsByDisplay = parseSessions(sections.SESSIONS ?? '')

  // Merge `vncserver -list` into the listener set: a session can be running on
  // a host where `ss` and `netstat` are both missing.
  const vncServers: VncServerProcess[] = [...listeners]
  for (const entry of vncList) {
    if (!vncServers.some((v) => v.port === entry.port)) {
      vncServers.push({
        port: entry.port,
        displayNumber: entry.displayNumber,
        process: 'Xvnc',
        pid: entry.pid,
        loopbackOnly: false
      })
    }
  }

  const displays: RemoteDisplay[] = []
  const blocks = (sections.DISPLAYS ?? '').split(/^--DISPLAY /m).slice(1)
  const virtualDisplayNumbers = new Set(vncList.map((v) => v.displayNumber))

  for (const block of blocks) {
    const newline = block.indexOf('\n')
    const header = (newline === -1 ? block : block.slice(0, newline)).trim()
    const displayNumber = Number(header)
    if (!Number.isFinite(displayNumber)) continue

    const parsed = parseDisplayBlock(newline === -1 ? '' : block.slice(newline + 1))
    if (parsed.error) warnings.push(`Display :${displayNumber}: ${parsed.error}`)

    const isVirtual = virtualDisplayNumbers.has(displayNumber)
    const sessionInfo = sessionsByDisplay.get(`:${displayNumber}`)
    const port =
      vncList.find((v) => v.displayNumber === displayNumber)?.port ??
      vncServers.find((v) => v.displayNumber === displayNumber)?.port

    const monitorCount = parsed.monitors.length
    displays.push({
      id: `:${displayNumber}`,
      displayNumber,
      kind: isVirtual ? 'x11-virtual' : 'x11-physical',
      label: isVirtual ? `Virtual :${displayNumber}` : `Display :${displayNumber}`,
      description: isVirtual
        ? `TigerVNC virtual session${port ? ` on port ${port}` : ''}`
        : `Physical X display${
            monitorCount ? ` with ${monitorCount} monitor${monitorCount > 1 ? 's' : ''}` : ''
          }`,
      vncPort: port,
      width: parsed.screen?.width,
      height: parsed.screen?.height,
      sessionUser: sessionInfo?.user,
      monitors: parsed.monitors
    })
  }

  // A virtual session can exist with no socket under /tmp/.X11-unix, so add any
  // the display walk missed.
  for (const entry of vncList) {
    if (displays.some((d) => d.displayNumber === entry.displayNumber)) continue
    displays.push({
      id: `:${entry.displayNumber}`,
      displayNumber: entry.displayNumber,
      kind: 'x11-virtual',
      label: `Virtual :${entry.displayNumber}`,
      description: `TigerVNC virtual session on port ${entry.port}`,
      vncPort: entry.port,
      monitors: []
    })
  }

  for (const [, info] of sessionsByDisplay) {
    if (info.type === 'wayland') capabilities.wayland = true
  }
  if (capabilities.wayland) {
    warnings.push(
      'A Wayland session is running. TigerVNC’s x0vncserver cannot attach to Wayland; use a ' +
        'virtual Xvnc session, or the compositor’s own RFB backend such as GNOME Remote Desktop.'
    )
  }

  if (displays.length === 0) {
    warnings.push(
      'No X displays were found. If this host is headless, start a virtual session with ' +
        '`vncserver -localhost yes :1` and probe again.'
    )
  }

  return {
    os: 'linux',
    osDescription: (sections.PRETTY ?? 'Linux').trim(),
    hostname: (sections.HOST ?? '').trim(),
    displays: displays.sort((a, b) => (a.displayNumber ?? 0) - (b.displayNumber ?? 0)),
    vncServers: vncServers.sort((a, b) => a.port - b.port),
    capabilities,
    warnings,
    probedAt: Date.now()
  }
}

// ---------------------------------------------------------------------------
// Windows
// ---------------------------------------------------------------------------

async function probeWindows(session: SshSession): Promise<ProbeResult> {
  const warnings: string[] = []
  const res = await session.exec(windowsProbeCommand(), 60_000)
  const sections = parseSections(res.stdout)

  if (!('END' in sections)) {
    warnings.push(
      'The Windows probe did not finish. Confirm PowerShell is on the PATH for the SSH user; ' +
        'the OpenSSH default shell may be cmd.exe, which is fine, but powershell.exe must resolve.'
    )
  }

  const toolLines = (sections.TOOLS ?? '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)

  const vncServers = parseWindowsListeners(sections.LISTEN ?? '')

  // Prefer the .NET screen list, which carries real positions.
  let monitors: RemoteMonitor[] = parseWindowsScreens(sections.MONITORS_NET ?? '')
  const geometryTrusted = monitors.length > 0

  if (!geometryTrusted) {
    monitors = parseWindowsVideoControllers(sections.MONITORS_WMI ?? '')
    if (monitors.length > 1) {
      warnings.push(
        'Monitor positions could not be read over SSH, because the SSH session does not own the ' +
          'console desktop. Monitors were laid out left to right by resolution, so a cropped ' +
          'single-monitor view may be offset. Choose "Full desktop" if a monitor view looks wrong.'
      )
    }
  }

  // Friendly EDID names, matched positionally as a best effort.
  const friendly = (sections.MONITOR_IDS ?? '')
    .split('\n')
    .map((line) => line.trim().split('|')[1])
    .filter(Boolean)
  monitors.forEach((monitor, i) => {
    if (friendly[i]) monitor.name = `${friendly[i]} (${monitor.name})`
  })

  const totalWidth = monitors.reduce((max, m) => Math.max(max, m.x + m.width), 0)
  const totalHeight = monitors.reduce((max, m) => Math.max(max, m.y + m.height), 0)
  const consoleUser = /^\s*>?\s*console\s+(\S+)/im.exec(sections.SESSIONS ?? '')?.[1]

  const displays: RemoteDisplay[] = [
    {
      id: 'console',
      kind: 'windows-console',
      label: 'Console desktop',
      description: monitors.length
        ? `${monitors.length} monitor${monitors.length > 1 ? 's' : ''}, ` +
          `${totalWidth}×${totalHeight} combined`
        : 'Interactive desktop',
      vncPort: vncServers[0]?.port,
      width: totalWidth || undefined,
      height: totalHeight || undefined,
      sessionUser: consoleUser,
      monitors
    }
  ]

  if (vncServers.length === 0) {
    warnings.push(
      'No RFB server is listening on this Windows host. TigerVNC ships no Windows server; ' +
        'install TightVNC Server or UltraVNC, or use RDP for this machine instead.'
    )
  }

  for (const line of toolLines) {
    if (line.startsWith('service:') && /stopped/i.test(line)) {
      warnings.push(`VNC service ${line.split(':')[1]} is installed but stopped.`)
    }
  }

  return {
    os: 'windows',
    osDescription: (sections.PRETTY ?? 'Windows').trim(),
    hostname: (sections.HOST ?? '').trim(),
    displays,
    vncServers,
    capabilities: {
      xrandr: false,
      vncserverCli: false,
      screenshotTool: 'powershell',
      wayland: false
    },
    warnings,
    probedAt: Date.now()
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** Detect the remote OS when the connection is set to "auto". */
async function detectOs(session: SshSession): Promise<'linux' | 'windows' | 'macos' | 'unknown'> {
  try {
    const res = await session.exec('uname -s', 10_000)
    const out = res.stdout.trim()
    if (/darwin/i.test(out)) return 'macos'
    if (/linux|bsd|sunos/i.test(out)) return 'linux'
  } catch {
    /* a Windows shell will not have uname */
  }
  try {
    // cmd.exe expands this; a POSIX shell echoes it back literally.
    const res = await session.exec('echo %OS%', 10_000)
    if (/Windows_NT/i.test(res.stdout)) return 'windows'
  } catch {
    /* fall through */
  }
  try {
    const res = await session.exec('powershell -NoProfile -Command "$env:OS"', 15_000)
    if (/Windows_NT/i.test(res.stdout)) return 'windows'
  } catch {
    /* fall through */
  }
  return 'unknown'
}

async function probeMacos(session: SshSession): Promise<ProbeResult> {
  const res = await session.exec('sw_vers -productVersion 2>/dev/null; hostname', 30_000)
  const lines = res.stdout.split('\n')
  return {
    os: 'macos',
    osDescription: `macOS ${lines[0]?.trim() ?? ''}`.trim(),
    hostname: lines[1]?.trim() ?? '',
    displays: [
      {
        id: 'console',
        kind: 'macos-console',
        label: 'Console desktop',
        description: 'Apple Screen Sharing serves the whole desktop on port 5900',
        vncPort: 5900,
        monitors: []
      }
    ],
    vncServers: [{ port: 5900, loopbackOnly: false }],
    capabilities: {
      xrandr: false,
      vncserverCli: false,
      screenshotTool: undefined,
      wayland: false
    },
    warnings: [
      'macOS support covers the console desktop only; per-monitor cropping is not detected.'
    ],
    probedAt: Date.now()
  }
}

export async function probeHost(connectionId: string): Promise<ProbeResult> {
  const session = await sshManager.ensure(connectionId)
  const configured = session.connection.remoteOs
  const os = configured === 'auto' ? await detectOs(session) : configured

  switch (os) {
    case 'linux':
      return probeLinux(session)
    case 'windows':
      return probeWindows(session)
    case 'macos':
      return probeMacos(session)
    default:
      throw new Error(
        'Could not determine the remote operating system. Set it explicitly in the connection settings.'
      )
  }
}
