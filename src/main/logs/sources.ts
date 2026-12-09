/**
 * What gets collected from a host, and where it is filed.
 *
 * Pure and free of Electron and ssh2 so the verification harness can exercise
 * it: the command strings and the path sanitising are where this goes wrong
 * quietly, and both are worth testing.
 */

export interface LogSource {
  /** Base name of the file the output is written to. */
  name: string
  /** Command producing the log on stdout. */
  command: string
  /** A short line shown in the UI when this source yields nothing. */
  description: string
}

/**
 * Cap on bytes fetched per source.
 *
 * Applied on the remote side rather than after transfer: a busy journal can run
 * to hundreds of megabytes, and the point is to avoid pulling that over the
 * link at all, not to throw it away once it has arrived. The tail is kept
 * rather than the head because recent entries are what troubleshooting needs.
 */
export const MAX_BYTES_PER_SOURCE = 2_000_000

/**
 * Read the first of several candidate paths, letting the real error through.
 *
 * The obvious `cat a 2>/dev/null || cat b` is wrong here: on Debian
 * /var/log/syslog exists but is mode 640 root:adm, so the first cat fails with
 * "Permission denied", the error is swallowed, and the fallback then reports
 * "no such file" about a different file entirely. Picking the first path that
 * exists and then letting cat's stderr through reports the actual reason --
 * which for a troubleshooting tool is the whole point.
 */
function firstReadable(paths: string[], maxBytes: number): string {
  const list = paths.map((p) => `"${p}"`).join(' ')
  return (
    `for f in ${list}; do ` +
    `if [ -e "$f" ]; then cat "$f" | tail -c ${maxBytes}; exit 0; fi; ` +
    `done; ` +
    `echo "none of ${paths.join(', ')} exist" >&2; exit 1`
  )
}

export function linuxSources(sinceHours: number, maxBytes = MAX_BYTES_PER_SOURCE): LogSource[] {
  const cap = `tail -c ${maxBytes}`
  return [
    {
      name: 'summary',
      description: 'Host, kernel, uptime, disk and memory',
      // Deliberately first and tiny: when something else fails, this still
      // records what the machine looked like at collection time.
      command: [
        'echo "=== uname ==="; uname -a',
        'echo "=== uptime ==="; uptime',
        'echo "=== disk ==="; df -h 2>/dev/null',
        'echo "=== memory ==="; free -h 2>/dev/null',
        'echo "=== who ==="; who 2>/dev/null'
      ].join('; ')
    },
    {
      name: 'journal',
      description: 'systemd journal',
      command: `journalctl --since "${sinceHours} hours ago" --no-pager | ${cap}`
    },
    {
      name: 'syslog',
      description: 'syslog or messages',
      command: firstReadable(['/var/log/syslog', '/var/log/messages'], maxBytes)
    },
    {
      name: 'auth',
      description: 'Authentication log',
      command: firstReadable(['/var/log/auth.log', '/var/log/secure'], maxBytes)
    },
    {
      name: 'kernel',
      description: 'Kernel ring buffer',
      // dmesg is restricted to root on most current kernels
      // (kernel.dmesg_restrict), so try an unprompted sudo before giving up.
      // Whichever error comes last is the one reported.
      command: `{ dmesg 2>/dev/null || sudo -n dmesg; } | ${cap}`
    },
    {
      name: 'xorg',
      description: 'X server log, for display problems',
      command: firstReadable(
        ['/var/log/Xorg.0.log', `${'$HOME'}/.local/share/xorg/Xorg.0.log`],
        maxBytes
      )
    }
  ]
}

/**
 * Windows sources, as PowerShell. The caller encodes these for
 * -EncodedCommand, which avoids every layer of quoting between here and the
 * remote shell.
 */
export function windowsSources(sinceHours: number, maxEvents = 3000): LogSource[] {
  const since = `(Get-Date).AddHours(-${sinceHours})`
  const events = (log: string): string =>
    `Get-WinEvent -FilterHashtable @{LogName='${log}'; StartTime=${since}} ` +
    `-MaxEvents ${maxEvents} -ErrorAction SilentlyContinue | ` +
    `Select-Object TimeCreated,LevelDisplayName,ProviderName,Id,Message | ` +
    `Format-Table -AutoSize -Wrap | Out-String -Width 200`

  return [
    {
      name: 'summary',
      description: 'OS, uptime, disk and memory',
      command: [
        '$os = Get-CimInstance Win32_OperatingSystem',
        '"=== host ==="',
        '"$($env:COMPUTERNAME)  $($os.Caption)  $($os.Version)"',
        '"=== uptime ==="',
        '"Booted $($os.LastBootUpTime)"',
        '"=== disk ==="',
        'Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,@{n="FreeGB";e={[math]::Round($_.FreeSpace/1GB,1)}},@{n="SizeGB";e={[math]::Round($_.Size/1GB,1)}} | Format-Table -AutoSize | Out-String',
        '"=== memory ==="',
        '"Free $([math]::Round($os.FreePhysicalMemory/1MB,1)) GB of $([math]::Round($os.TotalVisibleMemorySize/1MB,1)) GB"'
      ].join('; ')
    },
    { name: 'system-events', description: 'System event log', command: events('System') },
    {
      name: 'application-events',
      description: 'Application event log',
      command: events('Application')
    }
  ]
}

/**
 * Turn a host into a single safe path segment.
 *
 * A saved host is free text and may be an IPv6 literal, so it can contain
 * colons and other characters Windows forbids in a file name. Anything outside
 * a conservative set becomes an underscore, and the result is length-capped and
 * guarded against the Windows reserved device names, which cannot be used even
 * with an extension.
 */
export function hostSegment(host: string): string {
  const cleaned = host
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 64)

  if (!cleaned) return 'unknown-host'

  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/
  return reserved.test(cleaned) ? `${cleaned}_` : cleaned
}

/** Folder name for a collection run: one per calendar day, local time. */
export function dayFolder(when: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`
}

/** Parse a day folder back to local midnight, or null when it is not one. */
export function parseDayFolder(name: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(name)
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(y, mo - 1, d)
  // Reject impossible dates that Date would roll over, e.g. 2026-02-30.
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) {
    return null
  }
  return date
}

/**
 * Which day folders are older than the retention window and should go.
 *
 * Anything unrecognised is left alone: the log directory is user-configurable
 * and may well contain folders this app did not create, which it has no
 * business deleting.
 */
export function foldersToPrune(names: string[], retentionDays: number, now: Date): string[] {
  if (retentionDays <= 0) return []
  const cutoff = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  cutoff.setDate(cutoff.getDate() - (retentionDays - 1))

  return names.filter((name) => {
    const day = parseDayFolder(name)
    return day !== null && day.getTime() < cutoff.getTime()
  })
}
