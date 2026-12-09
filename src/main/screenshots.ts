import { randomUUID } from 'crypto'
import { promises as fs } from 'fs'
import { join } from 'path'
import { shell } from 'electron'
import { JsonFile } from './store/jsonFile'
import { SCREENSHOT_INDEX_FILE, ensureDir } from './store/paths'
import { prefsStore } from './store/prefs'
import { connectionStore } from './store/connections'
import { sshManager } from './ssh/manager'
import { encodePowerShell } from './ssh/probeScripts'
import type { Screenshot } from '@shared/types'

interface Doc {
  version: 1
  screenshots: Screenshot[]
}

const index = new JsonFile<Doc>(
  SCREENSHOT_INDEX_FILE,
  () => ({ version: 1, screenshots: [] }),
  (raw) => ({ version: 1, screenshots: (raw as Partial<Doc>)?.screenshots ?? [] })
)

function timestampName(prefix: string): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    `${prefix}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.png`
  )
}

function sanitize(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 48) || 'host'
}

async function record(entry: Screenshot): Promise<Screenshot> {
  index.update((doc) => ({ ...doc, screenshots: [entry, ...doc.screenshots].slice(0, 500) }))
  return entry
}

/** Read the PNG header to recover the pixel dimensions. */
function pngSize(buffer: Buffer): { width: number; height: number } {
  if (buffer.length < 24 || buffer.toString('ascii', 1, 4) !== 'PNG') {
    return { width: 0, height: 0 }
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

export const screenshots = {
  /** Save a PNG captured from the viewer canvas in the renderer. */
  async saveFromViewer(input: {
    connectionId: string
    dataUrl: string
    displayId?: string
    monitorName?: string
  }): Promise<Screenshot> {
    const connection = connectionStore.require(input.connectionId)
    const base64 = input.dataUrl.replace(/^data:image\/png;base64,/, '')
    const buffer = Buffer.from(base64, 'base64')
    if (buffer.length === 0) throw new Error('The viewer produced an empty image.')

    const dir = ensureDir(prefsStore.get().screenshotDir)
    const file = join(dir, timestampName(sanitize(connection.name)))
    await fs.writeFile(file, buffer)

    const { width, height } = pngSize(buffer)
    return record({
      id: randomUUID(),
      file,
      connectionId: connection.id,
      connectionName: connection.name,
      displayId: input.displayId,
      monitorName: input.monitorName,
      source: 'viewer',
      width,
      height,
      bytes: buffer.length,
      takenAt: Date.now()
    })
  },

  /**
   * Capture a display on the remote host over SSH, without needing a VNC
   * session for it. This is how you grab a display you are not viewing, or a
   * headless virtual session.
   */
  async captureRemote(input: {
    connectionId: string
    displayId: string
    monitorName?: string
    /** Crop region inside the display's framebuffer, in pixels. */
    region?: { x: number; y: number; width: number; height: number }
  }): Promise<Screenshot> {
    const session = await sshManager.ensure(input.connectionId)
    const connection = session.connection
    const os = connection.remoteOs

    const dir = ensureDir(prefsStore.get().screenshotDir)
    const file = join(dir, timestampName(`${sanitize(connection.name)}-remote`))

    let buffer: Buffer

    if (os === 'windows') {
      buffer = await captureWindows(session, input.region)
    } else {
      buffer = await captureX11(session, input.displayId, input.region)
    }

    if (buffer.length === 0) {
      throw new Error('The remote capture returned no image data.')
    }
    await fs.writeFile(file, buffer)

    const { width, height } = pngSize(buffer)
    return record({
      id: randomUUID(),
      file,
      connectionId: connection.id,
      connectionName: connection.name,
      displayId: input.displayId,
      monitorName: input.monitorName,
      source: 'remote',
      width,
      height,
      bytes: buffer.length,
      takenAt: Date.now()
    })
  },

  list(): Screenshot[] {
    return index.read().screenshots
  },

  async remove(id: string): Promise<void> {
    const entry = index.read().screenshots.find((s) => s.id === id)
    index.update((doc) => ({ ...doc, screenshots: doc.screenshots.filter((s) => s.id !== id) }))
    if (entry) {
      await fs.rm(entry.file, { force: true }).catch(() => undefined)
    }
  },

  /** Return a screenshot as a data URL so the renderer can display it. */
  async read(id: string): Promise<string> {
    const entry = index.read().screenshots.find((s) => s.id === id)
    if (!entry) throw new Error('That screenshot is no longer in the library.')
    const buffer = await fs.readFile(entry.file)
    return `data:image/png;base64,${buffer.toString('base64')}`
  },

  reveal(id: string): void {
    const entry = index.read().screenshots.find((s) => s.id === id)
    if (entry) shell.showItemInFolder(entry.file)
  }
}

// ---------------------------------------------------------------------------
// Remote capture back ends
// ---------------------------------------------------------------------------

/**
 * Capture an X display and stream the PNG back base64-encoded over the exec
 * channel. Base64 costs a third more bytes than binary, but it keeps us clear
 * of any shell or SFTP temp-file handling and works identically on every host.
 */
async function captureX11(
  session: Awaited<ReturnType<typeof sshManager.ensure>>,
  displayId: string,
  region?: { x: number; y: number; width: number; height: number }
): Promise<Buffer> {
  const display = displayId.startsWith(':') ? displayId : `:${displayId}`
  const crop = region
    ? `-crop ${region.width}x${region.height}+${region.x}+${region.y} +repage`
    : ''

  // Try the available tools in order of fidelity. `import -window root` is the
  // most widely installed; maim and scrot are faster when present.
  const script = `
set -e
export DISPLAY='${display}'
for xa in "$XAUTHORITY" "$HOME/.Xauthority" "/run/user/$(id -u)/gdm/Xauthority" ""; do
  if [ -n "$xa" ] && [ ! -r "$xa" ]; then continue; fi
  [ -n "$xa" ] && export XAUTHORITY="$xa" || unset XAUTHORITY
  if command -v maim >/dev/null 2>&1; then
    if maim --quiet /tmp/.rd-shot.png 2>/dev/null; then break; fi
  fi
  if command -v import >/dev/null 2>&1; then
    if import -silent -window root /tmp/.rd-shot.png 2>/dev/null; then break; fi
  fi
  if command -v scrot >/dev/null 2>&1; then
    if scrot -o /tmp/.rd-shot.png 2>/dev/null; then break; fi
  fi
  if command -v gnome-screenshot >/dev/null 2>&1; then
    if gnome-screenshot -f /tmp/.rd-shot.png 2>/dev/null; then break; fi
  fi
done
if [ ! -s /tmp/.rd-shot.png ]; then
  echo "CAPTURE_FAILED" >&2
  exit 1
fi
${crop ? `command -v convert >/dev/null 2>&1 && convert /tmp/.rd-shot.png ${crop} /tmp/.rd-shot.png` : ''}
base64 /tmp/.rd-shot.png
rm -f /tmp/.rd-shot.png
`

  const res = await session.exec(script, 60_000)
  if (res.code !== 0 || res.stderr.includes('CAPTURE_FAILED')) {
    throw new Error(
      'Remote capture failed. Install ImageMagick (`import`), maim or scrot on the remote host, ' +
        `and make sure display ${display} is accessible to ${session.connection.ssh.username}. ` +
        (res.stderr.trim() ? `Remote error: ${res.stderr.trim().split('\n')[0]}` : '')
    )
  }
  return Buffer.from(res.stdout.replace(/\s+/g, ''), 'base64')
}

/**
 * Capture the Windows desktop. This only works when the SSH user owns an
 * interactive session; a service-context SSH login sees a blank desktop, which
 * we detect and report rather than silently saving a black rectangle.
 */
async function captureWindows(
  session: Awaited<ReturnType<typeof sshManager.ensure>>,
  region?: { x: number; y: number; width: number; height: number }
): Promise<Buffer> {
  const bounds = region
    ? `New-Object System.Drawing.Rectangle(${region.x}, ${region.y}, ${region.width}, ${region.height})`
    : '[System.Windows.Forms.SystemInformation]::VirtualScreen'

  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$b = ${bounds}
if ($b.Width -le 0 -or $b.Height -le 0) { Write-Error 'NO_DESKTOP'; exit 1 }
$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($b.X, $b.Y, 0, 0, $bmp.Size)
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
[Convert]::ToBase64String($ms.ToArray())
`

  const res = await session.exec(
    `powershell -NoProfile -NonInteractive -EncodedCommand ${encodePowerShell(script)}`,
    60_000
  )
  const data = res.stdout.replace(/\s+/g, '')
  if (res.code !== 0 || data.length === 0) {
    throw new Error(
      'Remote capture failed. On Windows the SSH user must own an interactive desktop session; ' +
        'an SSH login running in the service session cannot see the console desktop. ' +
        'Use the viewer screenshot button instead, or capture from a VNC session. ' +
        (res.stderr.trim() ? `Remote error: ${res.stderr.trim().split('\n')[0]}` : '')
    )
  }
  return Buffer.from(data, 'base64')
}
