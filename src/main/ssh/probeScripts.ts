/**
 * Shell/PowerShell payloads used to interrogate a remote host for displays,
 * monitors and running RFB servers. Each script emits delimited sections so a
 * single exec round trip yields everything we need.
 */

export const SECTION = '###RD:'

/**
 * POSIX probe.
 *
 * X authority is the awkward part: querying a display we do not own needs the
 * right XAUTHORITY file, and where that lives depends on the display manager.
 * We try a list of candidates per display and keep the first that answers.
 */
export const LINUX_PROBE = String.raw`
emit() { printf '%s%s\n' '###RD:' "$1"; }

emit OS
uname -s 2>/dev/null

emit PRETTY
if [ -r /etc/os-release ]; then
  . /etc/os-release 2>/dev/null
  [ -z "$PRETTY_NAME" ] && PRETTY_NAME="$NAME"
  [ -z "$PRETTY_NAME" ] && PRETTY_NAME=$(uname -sr 2>/dev/null)
  printf '%s\n' "$PRETTY_NAME"
else
  uname -sr 2>/dev/null
fi

emit HOST
hostname 2>/dev/null || cat /proc/sys/kernel/hostname 2>/dev/null

emit TOOLS
for t in xrandr vncserver x0vncserver Xvnc import scrot maim xwd gnome-screenshot ss netstat loginctl; do
  command -v "$t" >/dev/null 2>&1 && printf '%s\n' "$t"
done

emit XSOCKETS
ls -1 /tmp/.X11-unix 2>/dev/null | sed 's/^X//'

emit VNCLIST
vncserver -list 2>/dev/null

emit LISTEN
if command -v ss >/dev/null 2>&1; then
  ss -ltnp 2>/dev/null
elif command -v netstat >/dev/null 2>&1; then
  netstat -ltnp 2>/dev/null
fi

emit SESSIONS
if command -v loginctl >/dev/null 2>&1; then
  for s in $(loginctl list-sessions --no-legend 2>/dev/null | awk '{print $1}'); do
    loginctl show-session "$s" -p Id -p Name -p Type -p Display -p State -p Remote 2>/dev/null |
      tr '\n' ';'
    printf '\n'
  done
fi

emit DISPLAYS
try_xauth() {
  # $1 = display number. Prints the XAUTHORITY that worked, or nothing.
  d=":$1"
  for xa in \
    "$XAUTHORITY" \
    "$HOME/.Xauthority" \
    "/run/user/$(id -u 2>/dev/null)/gdm/Xauthority" \
    "/run/user/$(id -u 2>/dev/null)/.mutter-Xwaylandauth."* \
    "/var/run/lightdm/root/$d" \
    "/var/lib/sddm/.Xauthority" \
    "/var/run/sddm/"* \
    ""; do
    [ -n "$xa" ] && [ ! -r "$xa" ] && continue
    if [ -z "$xa" ]; then
      if DISPLAY="$d" xrandr --listmonitors >/dev/null 2>&1; then printf 'NONE\n'; return 0; fi
    else
      if DISPLAY="$d" XAUTHORITY="$xa" xrandr --listmonitors >/dev/null 2>&1; then
        printf '%s\n' "$xa"; return 0
      fi
    fi
  done
  return 1
}

for n in $(ls -1 /tmp/.X11-unix 2>/dev/null | sed 's/^X//'); do
  printf -- '--DISPLAY %s\n' "$n"
  if ! command -v xrandr >/dev/null 2>&1; then
    printf -- '--ERROR xrandr is not installed on the remote host\n'
    continue
  fi
  xa=$(try_xauth "$n")
  if [ -z "$xa" ]; then
    printf -- '--ERROR could not authorise against display :%s (no usable Xauthority)\n' "$n"
    continue
  fi
  [ "$xa" = "NONE" ] && xa=""
  if [ -n "$xa" ]; then
    printf -- '--XAUTH %s\n' "$xa"
  else
    printf -- '--XAUTH (none)\n'
  fi
  printf -- '--MONITORS\n'
  if [ -n "$xa" ]; then
    DISPLAY=":$n" XAUTHORITY="$xa" xrandr --listmonitors 2>/dev/null
    printf -- '--SCREEN\n'
    DISPLAY=":$n" XAUTHORITY="$xa" xrandr --current 2>/dev/null | grep -E '^Screen'
    printf -- '--MODES\n'
    DISPLAY=":$n" XAUTHORITY="$xa" xrandr --current 2>/dev/null |
      grep -E '^[A-Za-z0-9_@-]+ (connected|disconnected)|^[[:space:]]+[0-9]+x[0-9]+.*\*'
  else
    DISPLAY=":$n" xrandr --listmonitors 2>/dev/null
    printf -- '--SCREEN\n'
    DISPLAY=":$n" xrandr --current 2>/dev/null | grep -E '^Screen'
    printf -- '--MODES\n'
    DISPLAY=":$n" xrandr --current 2>/dev/null |
      grep -E '^[A-Za-z0-9_@-]+ (connected|disconnected)|^[[:space:]]+[0-9]+x[0-9]+.*\*'
  fi
done

emit END
`

/**
 * Windows probe, run through powershell -EncodedCommand so no quoting from the
 * SSH command line can mangle it.
 *
 * Monitor offsets are the catch: an SSH session is non-interactive and does not
 * own the console desktop, so EnumDisplayMonitors may report nothing useful.
 * We try it anyway and fall back to WMI resolutions, flagging the difference so
 * the UI does not present a guess as fact.
 */
export const WINDOWS_PROBE = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
function Emit($s) { Write-Output ("###RD:" + $s) }

Emit 'OS'
Write-Output 'Windows_NT'

Emit 'PRETTY'
try {
  $os = Get-CimInstance Win32_OperatingSystem
  Write-Output ("{0} (build {1})" -f $os.Caption, $os.BuildNumber)
} catch { Write-Output 'Windows' }

Emit 'HOST'
Write-Output $env:COMPUTERNAME

Emit 'TOOLS'
Write-Output 'powershell'
foreach ($p in 'tvnserver','winvnc','vncserver','x11vnc') {
  if (Get-Process -Name $p -ErrorAction SilentlyContinue) { Write-Output ("process:" + $p) }
}
foreach ($svc in 'tvnserver','uvnc_service','TightVNC Server') {
  $s = Get-Service -Name $svc -ErrorAction SilentlyContinue
  if ($s) { Write-Output ("service:{0}:{1}" -f $s.Name, $s.Status) }
}

Emit 'LISTEN'
try {
  Get-NetTCPConnection -State Listen |
    Where-Object { $_.LocalPort -ge 5800 -and $_.LocalPort -le 5999 } |
    ForEach-Object {
      $proc = (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName
      "{0}|{1}|{2}|{3}" -f $_.LocalAddress, $_.LocalPort, $_.OwningProcess, $proc
    }
} catch {
  netstat -ano | Select-String 'LISTENING' | ForEach-Object { $_.ToString().Trim() }
}

Emit 'SESSIONS'
try { (qwinsta 2>$null) | ForEach-Object { $_.Trim() } } catch {}

Emit 'MONITORS_NET'
try {
  Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
  foreach ($s in [System.Windows.Forms.Screen]::AllScreens) {
    "{0}|{1}|{2}|{3}|{4}|{5}" -f $s.DeviceName, $s.Bounds.Width, $s.Bounds.Height,
      $s.Bounds.X, $s.Bounds.Y, $s.Primary
  }
} catch { Write-Output ("--ERROR " + $_.Exception.Message) }

Emit 'MONITORS_WMI'
try {
  Get-CimInstance Win32_VideoController | ForEach-Object {
    "{0}|{1}|{2}|{3}" -f $_.Name, $_.CurrentHorizontalResolution,
      $_.CurrentVerticalResolution, $_.CurrentRefreshRate
  }
} catch {}

Emit 'MONITOR_IDS'
try {
  Get-CimInstance -Namespace root\wmi -ClassName WmiMonitorID | ForEach-Object {
    $name = -join ($_.UserFriendlyName | Where-Object { $_ -gt 0 } |
      ForEach-Object { [char]$_ })
    "{0}|{1}" -f $_.InstanceName, $name
  }
} catch {}

Emit 'END'
`

/** Encode a PowerShell script the way -EncodedCommand expects (UTF-16LE base64). */
export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

/** Build the full remote command line for the Windows probe. */
export function windowsProbeCommand(): string {
  return `powershell -NoProfile -NonInteractive -EncodedCommand ${encodePowerShell(
    WINDOWS_PROBE
  )}`
}

/** Split probe output into its named sections. */
export function parseSections(stdout: string): Record<string, string> {
  const sections: Record<string, string> = {}
  let current: string | null = null
  const buffer: string[] = []

  const flush = () => {
    if (current !== null) sections[current] = buffer.join('\n').trim()
    buffer.length = 0
  }

  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith(SECTION)) {
      flush()
      current = line.slice(SECTION.length).trim()
    } else if (current !== null) {
      buffer.push(line)
    }
  }
  flush()
  return sections
}
