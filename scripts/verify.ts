/**
 * Verification harness for the logic that cannot be exercised by clicking:
 * the remote probe parsers, the path and mode helpers, the WebSocket bridge,
 * and the local Tailscale CLI integration.
 *
 * Run with: npm run verify
 */
import { strict as assert } from 'assert'
import { createServer, type Server } from 'net'
import { WebSocket } from 'ws'
import { parseSections } from '../src/main/ssh/probeScripts'
import {
  extractMarkerBlock,
  parseDisplayBlock,
  parseLinuxListeners,
  parseListMonitors,
  parseRefreshRates,
  parseScreenSize,
  parseSessions,
  parseVncServerList,
  parseWindowsListeners,
  parseWindowsScreens,
  parseWindowsVideoControllers
} from '../src/main/ssh/probeParse'
import { modeToString, parseMode } from '../src/main/files/modes'
import * as p from '../src/main/files/posixPath'
import { tailscaleStatus } from '../src/main/tailscale'
import { WsTcpBridge, truncateReason } from '../src/main/vnc/wsBridge'
import { findPeerForHost, parseLastSeen, presenceFor } from '../src/shared/tailscalePresence'
import {
  MAX_BYTES_PER_SOURCE,
  dayFolder,
  foldersToPrune,
  hostSegment,
  linuxSources,
  parseDayFolder,
  windowsSources
} from '../src/main/logs/sources'
import type { TailscalePeer, TailscaleStatus } from '../src/shared/types'

let passed = 0
let failed = 0

function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(
      () => {
        passed++
        console.log(`  ok  ${name}`)
      },
      (err: Error) => {
        failed++
        console.error(`  FAIL ${name}`)
        console.error(`       ${err.message.split('\n').join('\n       ')}`)
      }
    )
}

function section(name: string): void {
  console.log(`\n${name}`)
}

// ---------------------------------------------------------------------------
// Captured command output, as the real tools emit it.
// ---------------------------------------------------------------------------

const XRANDR_LISTMONITORS = `Monitors: 3
 0: +*DP-1 2560/597x1440/336+0+0  DP-1
 1: +HDMI-A-1 1920/509x1080/286+2560+180  HDMI-A-1
 2: +DP-2 1920x1080+-1920+0  DP-2`

const XRANDR_CURRENT = `Screen 0: minimum 320 x 200, current 4480 x 1620, maximum 16384 x 16384
DP-1 connected primary 2560x1440+0+0 (normal left inverted right x axis y axis) 597mm x 336mm
HDMI-A-1 connected 1920x1080+2560+180 (normal left inverted right x axis y axis) 509mm x 286mm
DP-3 disconnected (normal left inverted right x axis y axis)`

// xrandr prints the active mode indented under its connector, marked with `*`
// and with no "Hz" suffix. The probe greps for exactly these two line shapes.
const XRANDR_MODES = `DP-1 connected primary 2560x1440+0+0 (normal left inverted right x axis y axis) 597mm x 336mm
   2560x1440    143.86*+  59.95
HDMI-A-1 connected 1920x1080+2560+180 (normal left inverted right x axis y axis) 509mm x 286mm
   1920x1080     60.00*+
DP-3 disconnected (normal left inverted right x axis y axis)`

const SS_OUTPUT = `State   Recv-Q  Send-Q   Local Address:Port    Peer Address:Port  Process
LISTEN  0       128          0.0.0.0:22           0.0.0.0:*      users:(("sshd",pid=701,fd=3))
LISTEN  0       5          127.0.0.1:5901           0.0.0.0:*      users:(("Xvnc",pid=1842,fd=8))
LISTEN  0       5              [::1]:5901              [::]:*      users:(("Xvnc",pid=1842,fd=9))
LISTEN  0       5            0.0.0.0:5900           0.0.0.0:*      users:(("x0vncserver",pid=2290,fd=6))
LISTEN  0       128          0.0.0.0:8080           0.0.0.0:*      users:(("node",pid=3001,fd=20))`

const VNCSERVER_LIST = `TigerVNC server sessions:

X DISPLAY #     RFB PORT #      PROCESS ID
:1              5901            1842
:3              5903            1999`

const LOGINCTL = `Id=2;Name=seth;Type=x11;Display=:0;State=active;Remote=no
Id=5;Name=kiosk;Type=wayland;Display=:1;State=active;Remote=no`

const WINDOWS_LISTEN = `0.0.0.0|5900|4812|tvnserver
127.0.0.1|5800|4812|tvnserver`

const WINDOWS_SCREENS = `\\\\.\\DISPLAY1|2560|1440|0|0|True
\\\\.\\DISPLAY2|1920|1080|2560|200|False`

const WINDOWS_WMI = `NVIDIA GeForce RTX 3060|2560|1440|144
Intel UHD Graphics|1920|1080|60`

// ---------------------------------------------------------------------------

async function run(): Promise<void> {
  section('probe: section splitting')

  await test('splits delimited sections and drops the delimiter lines', () => {
    const sections = parseSections(
      ['###RD:OS', 'Linux', '###RD:HOST', 'build-01', '###RD:END', ''].join('\n')
    )
    assert.equal(sections.OS, 'Linux')
    assert.equal(sections.HOST, 'build-01')
    assert.ok('END' in sections)
  })

  await test('ignores output printed before the first section', () => {
    const sections = parseSections('motd noise\n###RD:OS\nLinux\n')
    assert.equal(sections.OS, 'Linux')
    assert.equal(Object.keys(sections).length, 1)
  })

  section('probe: xrandr')

  await test('reads monitors, primary flag and physical size', () => {
    const monitors = parseListMonitors(XRANDR_LISTMONITORS)
    assert.equal(monitors.length, 3)
    assert.deepEqual(
      monitors.map((m) => m.name),
      ['DP-1', 'HDMI-A-1', 'DP-2']
    )
    assert.equal(monitors[0].primary, true)
    assert.equal(monitors[1].primary, false)
    assert.equal(monitors[0].width, 2560)
    assert.equal(monitors[0].height, 1440)
    assert.equal(monitors[0].widthMm, 597)
    assert.equal(monitors[0].heightMm, 336)
  })

  await test('reads monitor offsets, including a negative one', () => {
    const monitors = parseListMonitors(XRANDR_LISTMONITORS)
    assert.deepEqual({ x: monitors[1].x, y: monitors[1].y }, { x: 2560, y: 180 })
    // A monitor left of the origin reports a negative x.
    assert.equal(monitors[2].x, -1920)
  })

  await test('handles a monitor line with no millimetre figures', () => {
    const monitors = parseListMonitors(XRANDR_LISTMONITORS)
    assert.equal(monitors[2].width, 1920)
    assert.equal(monitors[2].widthMm, undefined)
  })

  await test('reads the combined screen size', () => {
    assert.deepEqual(parseScreenSize(XRANDR_CURRENT), { width: 4480, height: 1620 })
  })

  await test('reads the active refresh rate per connector', () => {
    const rates = parseRefreshRates(XRANDR_MODES)
    assert.equal(rates.get('DP-1'), 144)
    assert.equal(rates.get('HDMI-A-1'), 60)
    assert.equal(rates.has('DP-3'), false, 'disconnected outputs are skipped')
  })

  await test('extracts a marker block without swallowing it whole', () => {
    const body = ['--MONITORS', 'a', 'b', '--SCREEN', 'c'].join('\n')
    assert.equal(extractMarkerBlock(body, '--MONITORS'), 'a\nb')
    assert.equal(extractMarkerBlock(body, '--SCREEN'), 'c')
    assert.equal(extractMarkerBlock(body, '--MISSING'), '')
  })

  await test('assembles a whole display block', () => {
    const body = [
      '--XAUTH /home/seth/.Xauthority',
      '--MONITORS',
      XRANDR_LISTMONITORS,
      '--SCREEN',
      'Screen 0: minimum 320 x 200, current 4480 x 1620, maximum 16384 x 16384',
      '--MODES',
      XRANDR_MODES
    ].join('\n')
    const parsed = parseDisplayBlock(body)
    assert.equal(parsed.error, undefined)
    assert.equal(parsed.monitors.length, 3)
    assert.deepEqual(parsed.screen, { width: 4480, height: 1620 })
    assert.equal(parsed.monitors[0].refreshHz, 144)
  })

  await test('surfaces an Xauthority failure for a display', () => {
    const parsed = parseDisplayBlock('--ERROR could not authorise against display :0\n')
    assert.match(parsed.error ?? '', /could not authorise/)
    assert.equal(parsed.monitors.length, 0)
  })

  section('probe: listening RFB servers')

  await test('finds only ports in the RFB range', () => {
    const servers = parseLinuxListeners(SS_OUTPUT)
    assert.deepEqual(
      servers.map((s) => s.port),
      [5900, 5901]
    )
  })

  await test('derives the display number from the port', () => {
    const servers = parseLinuxListeners(SS_OUTPUT)
    assert.equal(servers.find((s) => s.port === 5901)?.displayNumber, 1)
    assert.equal(servers.find((s) => s.port === 5900)?.displayNumber, 0)
  })

  await test('reads the owning process and pid from ss output', () => {
    const servers = parseLinuxListeners(SS_OUTPUT)
    const xvnc = servers.find((s) => s.port === 5901)
    assert.equal(xvnc?.process, 'Xvnc')
    assert.equal(xvnc?.pid, 1842)
  })

  await test('marks a loopback-bound server as tunnel-only', () => {
    const servers = parseLinuxListeners(SS_OUTPUT)
    // 5901 is bound to 127.0.0.1 and [::1] only.
    assert.equal(servers.find((s) => s.port === 5901)?.loopbackOnly, true)
    // 5900 is bound to 0.0.0.0, so it is exposed.
    assert.equal(servers.find((s) => s.port === 5900)?.loopbackOnly, false)
  })

  await test('treats a port bound both ways as exposed', () => {
    const servers = parseLinuxListeners(
      'LISTEN 0 5 127.0.0.1:5902 0.0.0.0:* users:(("Xvnc",pid=1,fd=1))\n' +
        'LISTEN 0 5 0.0.0.0:5902 0.0.0.0:* users:(("Xvnc",pid=1,fd=2))'
    )
    assert.equal(servers[0].loopbackOnly, false)
  })

  await test('falls back to netstat output', () => {
    const servers = parseLinuxListeners(
      'tcp  0  0 127.0.0.1:5901  0.0.0.0:*  LISTEN  1842/Xvnc'
    )
    assert.equal(servers.length, 1)
    assert.equal(servers[0].process, 'Xvnc')
    assert.equal(servers[0].pid, 1842)
    assert.equal(servers[0].loopbackOnly, true)
  })

  await test('reads TigerVNC vncserver -list', () => {
    const list = parseVncServerList(VNCSERVER_LIST)
    assert.deepEqual(list, [
      { displayNumber: 1, port: 5901, pid: 1842 },
      { displayNumber: 3, port: 5903, pid: 1999 }
    ])
  })

  section('probe: sessions')

  await test('maps displays to session owner and type', () => {
    const sessions = parseSessions(LOGINCTL)
    assert.equal(sessions.get(':0')?.user, 'seth')
    assert.equal(sessions.get(':0')?.type, 'x11')
    assert.equal(sessions.get(':1')?.type, 'wayland')
  })

  section('probe: Windows')

  await test('reads Windows RFB listeners', () => {
    const servers = parseWindowsListeners(WINDOWS_LISTEN)
    assert.deepEqual(
      servers.map((s) => s.port),
      [5800, 5900]
    )
    assert.equal(servers.find((s) => s.port === 5900)?.process, 'tvnserver')
    assert.equal(servers.find((s) => s.port === 5900)?.loopbackOnly, false)
    assert.equal(servers.find((s) => s.port === 5800)?.loopbackOnly, true)
  })

  await test('falls back to netstat -ano on Windows', () => {
    const servers = parseWindowsListeners('  TCP    0.0.0.0:5900    0.0.0.0:0    LISTENING    4812')
    assert.equal(servers.length, 1)
    assert.equal(servers[0].pid, 4812)
  })

  await test('reads .NET screen geometry with real offsets', () => {
    const monitors = parseWindowsScreens(WINDOWS_SCREENS)
    assert.equal(monitors.length, 2)
    assert.equal(monitors[0].name, 'DISPLAY1')
    assert.equal(monitors[0].primary, true)
    assert.deepEqual({ x: monitors[1].x, y: monitors[1].y }, { x: 2560, y: 200 })
  })

  await test('returns nothing when the .NET probe errored', () => {
    assert.deepEqual(parseWindowsScreens('--ERROR Could not load System.Windows.Forms'), [])
  })

  await test('lays WMI resolutions out left to right as a fallback', () => {
    const monitors = parseWindowsVideoControllers(WINDOWS_WMI)
    assert.equal(monitors.length, 2)
    assert.equal(monitors[0].x, 0)
    assert.equal(monitors[1].x, 2560)
    assert.equal(monitors[0].refreshHz, 144)
  })

  section('files: POSIX paths')

  await test('joins and normalises remote paths', () => {
    assert.equal(p.join('/home/seth', 'docs'), '/home/seth/docs')
    assert.equal(p.join('/home/seth/', '/docs'), '/home/seth/docs')
    assert.equal(p.join('/home', 'seth', '..', 'root'), '/home/root')
  })

  await test('finds the parent of a remote path', () => {
    assert.equal(p.parentOf('/home/seth/docs'), '/home/seth')
    assert.equal(p.parentOf('/home'), '/')
    assert.equal(p.parentOf('/'), null)
  })

  await test('takes the basename of a remote path', () => {
    assert.equal(p.basename('/home/seth/notes.txt'), 'notes.txt')
    assert.equal(p.basename('/'), '/')
  })

  await test('never uses a backslash, even on Windows', () => {
    // Node's path.join would produce backslashes here and break SFTP.
    assert.equal(p.join('/srv', 'www', 'index.html'), '/srv/www/index.html')
  })

  section('files: modes')

  await test('renders modes the way ls -l does', () => {
    assert.equal(modeToString(0o755, true, false), 'drwxr-xr-x')
    assert.equal(modeToString(0o644, false, false), '-rw-r--r--')
    assert.equal(modeToString(0o777, false, true), 'lrwxrwxrwx')
    assert.equal(modeToString(0o4755, false, false), '-rwsr-xr-x')
    assert.equal(modeToString(0o1777, true, false), 'drwxrwxrwt')
  })

  await test('parses octal and symbolic modes', () => {
    assert.equal(parseMode('755'), 0o755)
    assert.equal(parseMode('0644'), 0o644)
    assert.equal(parseMode('rwxr-xr-x'), 0o755)
    assert.equal(parseMode('rw-r--r--'), 0o644)
  })

  await test('rejects nonsense modes rather than guessing', () => {
    assert.equal(parseMode('999'), null)
    assert.equal(parseMode('hello'), null)
    assert.equal(parseMode(''), null)
  })

  section('vnc bridge: WebSocket to TCP')

  await test('binds to loopback only, with a random token in the path', async () => {
    const fixture = await startBridge()
    try {
      const url = await fixture.bridge.start()
      assert.match(url, /^ws:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{48}$/)
    } finally {
      await fixture.stop()
    }
  })

  await test('pipes bytes to the server and back to the client', async () => {
    const fixture = await startBridge()
    try {
      const url = await fixture.bridge.start()
      // The echo server uppercases what it receives, so a correct round trip
      // proves both directions carried the exact bytes.
      const received = await roundTrip(url, Buffer.from('RFB 003.008\n'))
      assert.equal(received.toString(), 'RFB 003.008\n'.toUpperCase())
      assert.equal(fixture.upstreamConnections(), 1)
    } finally {
      await fixture.stop()
    }
  })

  await test('carries binary payloads larger than one frame intact', async () => {
    const fixture = await startBridge({ echo: 'raw' })
    try {
      const url = await fixture.bridge.start()
      // 512 KiB of pseudo-random bytes, as a framebuffer update would be.
      const payload = Buffer.alloc(512 * 1024)
      for (let i = 0; i < payload.length; i++) payload[i] = (i * 31 + 7) & 0xff
      const received = await roundTrip(url, payload, payload.length)
      assert.equal(received.length, payload.length, 'byte count preserved')
      assert.ok(received.equals(payload), 'bytes preserved exactly')
    } finally {
      await fixture.stop()
    }
  })

  await test('refuses a WebSocket that presents the wrong token', async () => {
    const fixture = await startBridge()
    try {
      const url = await fixture.bridge.start()
      const wrong = url.replace(/\/[0-9a-f]+$/, `/${'0'.repeat(48)}`)
      await assert.rejects(() => connectOnce(wrong))
      assert.equal(fixture.upstreamConnections(), 0, 'no upstream opened for a bad token')
    } finally {
      await fixture.stop()
    }
  })

  await test('reports an upstream failure as a close reason, not a hang', async () => {
    // No upstream at all: opening it rejects, which must surface to the client.
    const bridge = new WsTcpBridge(() => Promise.reject(new Error('Connection refused by host')))
    try {
      const url = await bridge.start()
      const reason = await closeReason(url)
      assert.match(reason, /Connection refused by host/)
    } finally {
      bridge.close()
    }
  })

  await test('truncates a close reason to the 123-byte protocol limit', () => {
    const long = 'x'.repeat(500)
    assert.ok(Buffer.byteLength(truncateReason(long)) <= 123)
    assert.equal(truncateReason('short  message'), 'short message')
  })

  await test('lets a replacement client take over without a new bridge', async () => {
    const fixture = await startBridge()
    try {
      const url = await fixture.bridge.start()
      const first = await roundTrip(url, Buffer.from('one'))
      assert.equal(first.toString(), 'ONE')
      // A viewer remount reconnects to the same URL; it must still work.
      const second = await roundTrip(url, Buffer.from('two'))
      assert.equal(second.toString(), 'TWO')
    } finally {
      await fixture.stop()
    }
  })

  await test('closes itself when no client connects before the idle timeout', async () => {
    let closedId: string | null = null
    const bridge = new WsTcpBridge(
      () => Promise.reject(new Error('never used')),
      (id) => {
        closedId = id
      },
      150
    )
    const url = await bridge.start()
    await new Promise((resolve) => setTimeout(resolve, 400))
    assert.equal(closedId, bridge.id, 'onClosed fired')
    await assert.rejects(() => connectOnce(url), 'port no longer accepts connections')
  })

  section('log collection')

  await test('builds Linux sources that cap what they pull', () => {
    const sources = linuxSources(25)
    const names = sources.map((s) => s.name)
    assert.ok(names.includes('journal'), 'collects the journal')
    assert.ok(names.includes('summary'), 'records a host summary')

    // Every log source must bound its output: an unbounded journal can be
    // hundreds of megabytes, and the cap has to be applied remotely so the
    // bytes are never pulled over the link at all.
    for (const source of sources) {
      if (source.name === 'summary') continue
      assert.ok(
        source.command.includes(`tail -c ${MAX_BYTES_PER_SOURCE}`),
        `${source.name} caps its output`
      )
    }
  })

  await test('lets the real error through instead of hiding it', () => {
    // /var/log/syslog exists but is unreadable to a normal user on Debian.
    // Silencing the first attempt and falling through would report "no such
    // file" about /var/log/messages, which is not what went wrong.
    const syslog = linuxSources(25).find((s) => s.name === 'syslog')
    assert.ok(syslog)
    assert.ok(!syslog.command.includes('cat "$f" 2>/dev/null'), 'cat errors are not swallowed')
    assert.ok(syslog.command.includes('[ -e "$f" ]'), 'picks the first path that exists')
  })

  await test('asks the journal for the window it was given', () => {
    const [journal] = linuxSources(25).filter((s) => s.name === 'journal')
    assert.ok(journal.command.includes('--since "25 hours ago"'))
    assert.ok(journal.command.includes('--no-pager'), 'never blocks on a pager')
  })

  await test('builds Windows sources that bound the event count', () => {
    const sources = windowsSources(25, 3000)
    const system = sources.find((s) => s.name === 'system-events')
    assert.ok(system)
    assert.ok(system.command.includes('-MaxEvents 3000'))
    assert.ok(system.command.includes('AddHours(-25)'))
  })

  await test('turns hosts into safe single path segments', () => {
    assert.equal(hostSegment('BV-Project.tailed8d52.ts.net'), 'bv-project.tailed8d52.ts.net')
    // An IPv6 literal is a legal host and an illegal Windows filename.
    // Runs of illegal characters collapse to one underscore, so "::" is a
    // single separator rather than two.
    assert.equal(hostSegment('fd7a:115c::53e'), 'fd7a_115c_53e')
    // Separators must never survive, or a host could write outside its folder.
    assert.ok(!hostSegment('../../etc/passwd').includes('/'))
    assert.ok(!hostSegment(String.raw`..\..\windows`).includes('\\'))
    assert.equal(hostSegment(''), 'unknown-host')
  })

  await test('escapes Windows reserved device names', () => {
    // "con.log" is not a file on Windows; it is the console.
    assert.equal(hostSegment('con'), 'con_')
    assert.equal(hostSegment('LPT1'), 'lpt1_')
    assert.equal(hostSegment('console'), 'console')
  })

  await test('round-trips day folders and rejects impossible dates', () => {
    assert.equal(dayFolder(new Date(2026, 11, 9)), '2026-12-09')
    assert.equal(parseDayFolder('2026-12-09')?.getDate(), 9)
    assert.equal(parseDayFolder('2026-02-30'), null)
    assert.equal(parseDayFolder('not-a-day'), null)
    assert.equal(parseDayFolder('2026-12-9'), null)
  })

  await test('prunes only day folders past the window', () => {
    const now = new Date(2026, 11, 9)
    const names = ['2026-12-09', '2026-12-08', '2026-11-25', 'notes', 'README.txt']

    const doomed = foldersToPrune(names, 3, now)
    assert.deepEqual(doomed, ['2026-11-25'])

    // Anything that is not a day folder is left alone: the log directory is
    // user-chosen and may hold files this app has no business deleting.
    assert.ok(!doomed.includes('notes'))
    assert.ok(!doomed.includes('README.txt'))
  })

  await test('keeps everything when retention is zero or negative', () => {
    const now = new Date(2026, 11, 9)
    assert.deepEqual(foldersToPrune(['2020-01-01'], 0, now), [])
    assert.deepEqual(foldersToPrune(['2020-01-01'], -5, now), [])
  })

  await test('retention of 1 keeps today and drops yesterday', () => {
    const now = new Date(2026, 11, 9)
    assert.deepEqual(foldersToPrune(['2026-12-09', '2026-12-08'], 1, now), ['2026-12-08'])
  })

  section('tailscale presence')

  const peer = (over: Partial<TailscalePeer>): TailscalePeer => ({
    id: 'n1',
    hostName: 'host',
    dnsName: 'host.tailnet.ts.net',
    ips: ['100.64.0.1'],
    os: 'linux',
    online: true,
    exitNode: false,
    self: false,
    tags: [],
    ...over
  })

  const PEERS: TailscalePeer[] = [
    peer({ id: 'a', hostName: 'bv-project', dnsName: 'bv-project.tailed8d52.ts.net', ips: ['100.64.0.10'] }),
    peer({ id: 'b', hostName: 'web', dnsName: 'web.tailed8d52.ts.net', ips: ['100.64.0.11'], online: false, lastSeen: '2026-12-08T17:04:05Z' })
  ]

  await test('matches a saved host by its MagicDNS name', () => {
    assert.equal(findPeerForHost('bv-project.tailed8d52.ts.net', PEERS)?.id, 'a')
  })

  await test('matches by address and by short hostname', () => {
    assert.equal(findPeerForHost('100.64.0.11', PEERS)?.id, 'b')
    assert.equal(findPeerForHost('bv-project', PEERS)?.id, 'a')
  })

  await test('ignores case and a trailing dot', () => {
    assert.equal(findPeerForHost('BV-Project.TAILED8D52.ts.net.', PEERS)?.id, 'a')
  })

  await test('never matches a short peer name against a different domain', () => {
    // "web.example.com" is someone else's host; matching it to the tailnet peer
    // "web" would show presence for an entirely unrelated machine.
    assert.equal(findPeerForHost('web.example.com', PEERS), null)
  })

  await test('returns null for an unknown host or empty input', () => {
    assert.equal(findPeerForHost('nowhere.ts.net', PEERS), null)
    assert.equal(findPeerForHost('   ', PEERS), null)
  })

  await test('reports online, offline with a last-seen time, and unknown', () => {
    const status: TailscaleStatus = { available: true, peers: PEERS }
    assert.equal(presenceFor('bv-project.tailed8d52.ts.net', status).state, 'online')

    const off = presenceFor('web.tailed8d52.ts.net', status)
    assert.equal(off.state, 'offline')
    assert.equal(off.lastSeen, Date.parse('2026-12-08T17:04:05Z'))

    assert.equal(presenceFor('somewhere.else', status).state, 'unknown')
  })

  await test('a host off the tailnet is unknown, never offline', () => {
    // Claiming "offline" for a machine Tailscale knows nothing about would be
    // asserting something we cannot observe.
    const p = presenceFor('192.168.1.50', { available: true, peers: PEERS })
    assert.equal(p.state, 'unknown')
    assert.equal(p.lastSeen, null)
  })

  await test('treats this machine as online regardless of its Online flag', () => {
    const self = peer({ id: 's', hostName: 'me', dnsName: 'me.tailed8d52.ts.net', self: true, online: false })
    const status: TailscaleStatus = { available: true, peers: [], self }
    assert.equal(presenceFor('me.tailed8d52.ts.net', status).state, 'online')
  })

  await test('unknown when Tailscale itself is unavailable', () => {
    const p = presenceFor('bv-project', { available: false, reason: 'not installed', peers: [] })
    assert.equal(p.state, 'unknown')
    assert.equal(p.reason, 'not installed')
  })

  await test('rejects the zero timestamp Tailscale uses for never-seen peers', () => {
    assert.equal(parseLastSeen('0001-01-01T00:00:00Z'), null)
    assert.equal(parseLastSeen(undefined), null)
    assert.equal(parseLastSeen('not a date'), null)
    assert.equal(parseLastSeen('2026-12-08T17:04:05Z'), Date.parse('2026-12-08T17:04:05Z'))
  })

  section('tailscale')

  await test('queries the local Tailscale CLI', async () => {
    const status = await tailscaleStatus()
    if (!status.available) {
      console.log(`       (skipped: ${status.reason})`)
      return
    }
    assert.ok(typeof status.backendState === 'string')
    assert.ok(Array.isArray(status.peers))
    for (const peer of status.peers) {
      assert.ok(peer.id.length > 0, 'peer has an id')
      assert.ok(!peer.dnsName.endsWith('.'), 'trailing dot stripped from MagicDNS name')
    }
    console.log(
      `       state=${status.backendState} peers=${status.peers.length} ` +
        `self=${status.self?.dnsName ?? 'n/a'}`
    )
  })

  console.log(`\n${passed} passed, ${failed} failed`)
  if (failed > 0) process.exitCode = 1
}

// ---------------------------------------------------------------------------
// Bridge test scaffolding: a minimal stand-in that exercises the same
// WebSocket-to-TCP plumbing without needing Electron or a real VNC server.
// ---------------------------------------------------------------------------

interface BridgeFixture {
  bridge: WsTcpBridge
  /** How many times the bridge opened an upstream connection. */
  upstreamConnections: () => number
  stop: () => Promise<void>
}

/**
 * A real WsTcpBridge wired to a throwaway TCP server standing in for a VNC
 * server. `echo: 'upper'` uppercases what it receives, which proves bytes
 * travelled both ways; `echo: 'raw'` mirrors them, for binary fidelity checks.
 */
async function startBridge(options: { echo?: 'upper' | 'raw' } = {}): Promise<BridgeFixture> {
  const mode = options.echo ?? 'upper'
  const upstream: Server = createServer((socket) => {
    socket.on('error', () => undefined)
    socket.on('data', (chunk) => {
      socket.write(mode === 'upper' ? Buffer.from(chunk.toString().toUpperCase()) : chunk)
    })
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const port = (upstream.address() as { port: number }).port

  let opened = 0
  const bridge = new WsTcpBridge(async () => {
    opened++
    const { Socket } = await import('net')
    const socket = new Socket()
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve)
      socket.once('error', reject)
      socket.connect(port, '127.0.0.1')
    })
    return socket
  })

  return {
    bridge,
    upstreamConnections: () => opened,
    stop: async () => {
      bridge.close()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  }
}

/** Send a payload and collect the reply, optionally waiting for a byte count. */
function roundTrip(url: string, payload: Buffer, expectBytes?: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    const chunks: Buffer[] = []
    let total = 0
    const timer = setTimeout(() => {
      ws.close()
      reject(new Error(`timed out after ${total} of ${expectBytes ?? '?'} bytes`))
    }, 10_000)

    ws.binaryType = 'nodebuffer'
    ws.on('open', () => ws.send(payload))
    ws.on('message', (data) => {
      const buf = data as Buffer
      chunks.push(buf)
      total += buf.length
      if (expectBytes === undefined || total >= expectBytes) {
        clearTimeout(timer)
        ws.close()
        resolve(Buffer.concat(chunks))
      }
    })
    ws.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

function connectOnce(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { handshakeTimeout: 4000 })
    const timer = setTimeout(() => reject(new Error('timed out')), 5000)
    ws.on('open', () => {
      clearTimeout(timer)
      ws.close()
      resolve()
    })
    ws.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    ws.on('close', () => {
      clearTimeout(timer)
      reject(new Error('closed without opening'))
    })
  })
}

/** Connect and return the reason the server gave for closing. */
function closeReason(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    const timer = setTimeout(() => reject(new Error('timed out')), 8000)
    ws.on('close', (_code, reason) => {
      clearTimeout(timer)
      resolve(reason.toString())
    })
    ws.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
  })
}

void run()
