# RemoteDeck

A remote desktop client for Windows that connects to machines over **VNC** and **SSH**, designed
around a Tailscale network. It saves connection details, tunnels VNC inside SSH by default, moves
files both ways through a dual-pane GUI, takes screenshots, and detects and switches between the
displays and monitors attached to the remote machine.

![Overview](docs/overview.png)

---

## Why it is built this way

**TigerVNC is the right server for your Linux hosts**, and RemoteDeck speaks standard RFB, so
`Xvnc` (virtual sessions) and `x0vncserver` (the physical screen) both work. Two things are worth
knowing:

- **TigerVNC ships no Windows server.** For Windows hosts, use **TightVNC Server** or **UltraVNC** —
  RemoteDeck connects to either, because they all speak RFB. If a Windows machine is only ever used
  by one person at a time, plain RDP is usually a better experience than VNC; RemoteDeck does not
  do RDP.
- **RFB is not a secure protocol.** It is unencrypted, and the standard VNC password scheme is DES
  with an 8-character key — trivially broken, and many servers silently truncate longer passwords.
  Tailscale encrypts the transport, which handles the wire, but it does not stop anything *inside*
  your tailnet from reaching an open port 5900.

So RemoteDeck **tunnels VNC inside the SSH connection by default**. The VNC server only has to
listen on the remote machine's loopback interface, nothing binds to the network, and you get one
authenticated channel that also carries the shell, file transfers, display probing and remote
screenshots. You can turn tunnelling off per connection if you need to.

---

## Features

| | |
|---|---|
| **Saved connections** | Name, group, tags, notes, favourites, search. Credentials in an OS-encrypted vault. |
| **Tailscale discovery** | Reads `tailscale status`, lists your tailnet, imports machines by MagicDNS name. |
| **VNC viewer** | noVNC-based RFB client with scaling, quality/compression control, view-only, clipboard sync, Ctrl+Alt+Del. |
| **SSH terminal** | Full xterm.js terminal with resize, scrollback and clickable links. |
| **File transfer** | Dual-pane local/remote browser over SFTP, with drag-and-drop, recursive directory transfer, progress, cancel, rename, delete, chmod. |
| **Display detection** | Finds every X display, TigerVNC virtual session, attached monitor and listening RFB server. |
| **Display switching** | Switch between whole displays (reconnecting to the right port) or crop the view to a single monitor. |
| **Screenshots** | Capture the viewer, or capture a display on the remote host over SSH — including displays you are not currently viewing. |
| **Presence** | Saved hosts show whether they are up on the tailnet, and when they were last seen if not. |
| **Clipboard** | Copy and paste text both ways, in the desktop viewer and the terminal. |
| **Themes** | Dark, Light, OLED true black, Matrix, Amber CRT, Nord, Gruvbox, Synthwave, or follow the system. |
| **Log collection** | Optional daily sweep of every saved host's system logs into dated folders, with retention. |

---

## Requirements

**On this machine**

- Windows 10/11 (the app also builds for Linux and macOS)
- Node.js 20+ to build from source
- Tailscale, if you want tailnet discovery (optional — you can type addresses by hand)
- An SSH agent, if you want agent authentication:
  ```powershell
  Start-Service ssh-agent; Set-Service ssh-agent -StartupType Automatic; ssh-add
  ```

**On a Linux host**

```bash
sudo apt install tigervnc-standalone-server tigervnc-common x11-xserver-utils imagemagick
```

- `tigervnc-standalone-server` — `Xvnc` and `vncserver`
- `x11-xserver-utils` — `xrandr`, used to detect monitors
- `imagemagick` — `import`, used for remote screenshots (`maim` or `scrot` work too)

**On a Windows host**

- OpenSSH Server (`Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0`)
- TightVNC Server or UltraVNC

---

## Setting up the remote side

### A virtual desktop (headless servers, or a session of your own)

```bash
vncserver -localhost yes :1
```

`-localhost yes` binds only to loopback, which is exactly what you want when RemoteDeck tunnels
over SSH. Display `:1` serves RFB on port **5901**, `:2` on 5902, and so on. List what is running
with `vncserver -list`; stop one with `vncserver -kill :1`.

### The physical screen (take over the monitor someone is sitting at)

```bash
x0vncserver -display :0 -localhost -rfbport 5900 -PasswordFile ~/.vnc/passwd
```

This attaches to the running X session rather than creating a new one, so you see the real desktop
on the real monitors — which is what makes per-monitor switching useful.

> **Wayland** sessions cannot be shared with `x0vncserver`. Either log in with an X11 session, or
> use the desktop's own RFB backend (GNOME Remote Desktop, `krfb`). RemoteDeck detects a Wayland
> session and says so rather than failing silently.

### Running it on boot

```ini
# /etc/systemd/system/x0vncserver.service
[Unit]
Description=TigerVNC on the physical display
After=graphical.target

[Service]
Type=simple
User=YOUR_USER
Environment=HOME=/home/YOUR_USER
ExecStart=/usr/bin/x0vncserver -display :0 -localhost -rfbport 5900 -PasswordFile /home/YOUR_USER/.vnc/passwd
Restart=on-failure

[Install]
WantedBy=graphical.target
```

---

## Using it

1. **Add a host.** Either press **+** and type an address, or press the network icon to browse your
   tailnet and import machines. Imported machines need an SSH username filling in.
2. **Connect.** RemoteDeck opens SSH, probes the host for displays, picks the display that has an
   RFB server, and opens the viewer on that port through the tunnel.
3. **Switch displays.** The **Display** dropdown in the toolbar lists every X display and virtual
   session found, with its RFB port. Choosing one reconnects the viewer to that port.
4. **Switch monitors.** When a display has several monitors, the **Monitor** dropdown crops the
   view to just one of them. "Full desktop" shows everything again. Nothing is renegotiated with
   the server — the crop is local, so switching is instant.
5. **Move files.** The **Files** tab is a dual-pane browser: this PC on the left, the remote host on
   the right. Select and use the arrows, or drag files from Explorer straight onto the remote pane.
   Directories transfer recursively, with progress in the dock at the bottom.
6. **Take screenshots.** The camera button saves what the viewer is showing. The second camera
   button captures the selected display *on the remote host over SSH* — which works for displays
   you are not viewing, and for headless sessions.

### Keyboard

| Shortcut | Action |
|---|---|
| `Ctrl+Shift+S` | Screenshot the viewer |
| `Ctrl+Alt+End` | Send Ctrl+Alt+Del to the remote |
| `Ctrl+Shift+V` | Send the clipboard to the remote (desktop tab, or paste into the terminal) |
| `Ctrl+Shift+C` | Copy the terminal selection |
| Right-click | Paste into the terminal |

---

## How the pieces fit

```
┌─ Renderer (React) ─────────────┐     ┌─ Main process (Node) ──────────────┐
│  noVNC  ──── ws://127.0.0.1 ───┼────▶│  WsTcpBridge                       │
│  xterm.js                      │     │     └─ ssh2 direct-tcpip ──────────┼──▶ :5901 (loopback)
│  dual-pane file manager        │     │  SshSession (shell, exec, SFTP)    │
│                                │◀────┤  connection store + DPAPI vault    │
└────────────────────────────────┘ IPC └────────────────────────────────────┘
```

The renderer has no Node access. Everything crosses a `contextBridge` preload whose shape is
defined once in `src/shared/api.ts` and checked against the implementation.

**The one deliberate exception:** noVNC performs the RFB authentication handshake itself, in the
renderer, so the VNC password has to cross the bridge. It is handed over only when a server
actually asks for it, through a channel that returns nothing else. SSH passwords and key
passphrases never leave the main process.

### Clipboard, and what "paste" means over RFB

Copying out of a remote desktop is automatic: the RFB protocol pushes the remote
selection to the client, and RemoteDeck mirrors it onto your clipboard.

Going the other way is not a paste. RFB has no paste operation — it only carries
a clipboard — so `Ctrl+Shift+V` *sets the remote selection*, and you then press
paste on the remote side, exactly as you would between two local applications.
A viewer that claimed to paste directly would be lying about what the protocol
can do.

The terminal uses `Ctrl+Shift+C` / `Ctrl+Shift+V` rather than the unshifted
pair, because `Ctrl+C` must keep sending SIGINT. `Ctrl+Shift+C` with nothing
selected is passed through to the remote program rather than swallowed.

Both paths read and write the clipboard in the main process rather than through
`navigator.clipboard`, because reading from a renderer needs a permission that
is not reliably granted.

### Daily log collection

Off by default. It opens an SSH session to every saved host on a timer, which is
not a thing to start doing silently — turn it on in Settings.

**It only runs while RemoteDeck is open.** This is a timer inside the app, not a
Windows scheduled task, and the app catches up rather than pretending otherwise:
on launch, and hourly after that, it asks whether today has been collected and
runs if not. Open the app once a week and you get one collection a week. A
manual *Collect now* counts as that day's run.

Logs land in `<folder>/YYYY-MM-DD/<host>/<source>.log`. Day folders past the
retention window are deleted after each run; anything that is not a day folder
is left alone, because the log directory is user-chosen and may hold files this
app did not create.

Two kinds of host are skipped, each with a reason shown in Settings:

- **Offline on Tailscale**, so the run does not sit waiting on a dead host.
- **Anything that would need a password typed.** An unattended run that hit a
  keyboard-interactive prompt would wait forever, so hosts without agent auth, a
  key, or a saved password are skipped rather than risked.

Collected per host: a summary (kernel, uptime, disk, memory), the systemd
journal, syslog, the auth log, the kernel ring buffer and the X server log on
Linux; a summary plus the System and Application event logs on Windows. Each
source is capped at 2 MB, applied *on the remote side* — a busy journal runs to
hundreds of megabytes, and the point is not to pull that over the link at all.

When a source yields nothing, the reason is recorded rather than a bare "nothing
to collect": `/var/log/syslog` and `/var/log/auth.log` are mode 640 root:adm on
Debian, and `dmesg` is root-only on most current kernels, so a normal login gets
"Permission denied" — which is a different answer from "this host has no such
log", and only one of them is worth acting on.

### Presence, and the difference between offline and unknown

A saved host is matched to a tailnet peer by MagicDNS name, then by address,
then by short hostname — short names only when the saved host has no dots of its
own, so `web.example.com` never matches a tailnet peer called `web`.

Presence has three states, not two. **Unknown** means either Tailscale is
unavailable here, or the host simply is not a machine on this tailnet. Neither
tells us whether the host is up, so reporting it as offline would be asserting
something RemoteDeck cannot observe. Only a peer Tailscale knows about and
reports as down is shown as offline, with the time it was last seen.

Status is polled every 30 seconds, and paused while the window is hidden.
`tailscale status` is a local call to the daemon on this machine, so it is
cheap, but there is no event stream to subscribe to.

### Why monitor cropping works the way it does

noVNC maps pointer input through `getBoundingClientRect()` divided by its own internal scale
factor. A CSS `transform: scale()` on an ancestor changes the bounding rect but not noVNC's scale,
which skews every click by the scale factor.

So the viewer sizes the RFB container to the *whole* framebuffer at the chosen scale and offsets it
with `left`/`top` inside a clipping window. noVNC derives the scale it expects from that container,
layout offsets do not affect the ratio, and pointer coordinates stay exact at any crop or zoom.

---

## Security

- **Credentials** are encrypted with Electron `safeStorage` — DPAPI on Windows, tied to your user
  account — and decrypted only in the main process. If OS encryption is unavailable the app
  refuses to save secrets rather than writing them in the clear.
- **SSH host keys** are trusted on first use and pinned. A changed key aborts the connection with
  the old and new fingerprints; clearing it takes a deliberate delete and re-add, because a key
  that changes on a machine you did not rebuild means someone is in the middle.
- **The VNC bridge** listens on `127.0.0.1` only, on an ephemeral port, behind a 192-bit random
  token in the URL path.
- **The probe** flags any RFB server bound to a network interface rather than loopback, because
  that port is attackable by anything that can route to it.
- **The renderer** runs with `nodeIntegration` off, `contextIsolation` on, a strict CSP, and both
  new-window and in-page navigation blocked.

---

## Development

```powershell
npm install
npm run dev
```

| Command | What it does |
|---|---|
| `npm run dev` | Hot-reloading development build |
| `npm run build` | Production bundles into `out/` |
| `npm run typecheck` | Typecheck main, preload and renderer |
| `npm run verify` | Run the verification suite |
| `npm run icon` | Regenerate `build/icon.ico` and `build/icon.png` |
| `npm run precache` | Prime electron-builder's cache (see below) |
| `npm run dist` | Build a Windows installer into `release/` |
| `npm run release` | Build and publish a release to GitHub (CI uses this on tags) |

### Building the installer

`npm run dist` produces `release/RemoteDeck-<version>-setup.exe`, an unsigned NSIS installer that
installs per-user and lets you choose the directory.

On a Windows machine **without Developer Mode enabled**, the first run fails like this:

```
⨯ cannot execute  cause=exit status 2
  ERROR: Cannot create symbolic link : A required privilege is not held by the client.
         ...winCodeSign\<id>\darwin\10.12\lib\libcrypto.dylib
```

electron-builder downloads a code-signing bundle and extracts all of it, including a macOS OpenSSL
tree containing two symlinks. Creating a symlink on Windows needs a privilege an ordinary account
only holds with Developer Mode on, so 7-Zip exits non-zero and electron-builder gives up — over two
files Windows never reads.

Rather than requiring Developer Mode, run this once:

```powershell
npm run precache
```

It extracts the same archive into the same cache directory while skipping the macOS tree, so
electron-builder finds a populated cache and never runs the extraction that fails. It touches
nothing outside the build cache, needs no elevation, and is safe to re-run.

The icon is generated from code rather than checked in as a binary — `scripts/makeIcon.ts` draws it
with signed distance fields and renders each size at its own resolution, so the 16px icon stays
legible instead of being a downscale of the 256px one.

### Releasing and automatic updates

RemoteDeck checks for updates through [electron-updater], reading a manifest published
alongside each GitHub release. **Settings -> Updates** has a *Check for updates* button; nothing is
ever downloaded until you ask for it, and a downloaded update installs when you next close the app
rather than interrupting a live session.

Updates are differential. electron-builder writes a `.blockmap` next to the installer describing its
contents block by block; the updater fetches the new blockmap, compares it with the installed one
and downloads only what changed. A release that only touches application code transfers a few MB
instead of the full ~80 MB, because Chromium, ffmpeg and ICU are byte-identical between builds.

**Before the first release**, point the project at its repository -- electron-builder reads the
owner and repo from this field and bakes them into the packaged app:

```json
"repository": {
  "type": "git",
  "url": "https://github.com/<owner>/remotedeck.git"
}
```

Then cut a release by tagging:

```powershell
npm version minor; git push --follow-tags
```

The tag triggers the `installer` job in CI, which builds and publishes the installer, its blockmap
and `latest.yml` to a GitHub release. Installed copies find it on their next check.

> **The installer is not code-signed.** Windows SmartScreen warns on first install, and update
> integrity rests on the HTTPS connection to GitHub rather than on a verified publisher identity.
> For an app that holds SSH keys and a credential vault that is worth understanding: anyone able to
> serve a forged `latest.yml` could push code to every install. Signing closes that gap, and
> `electron-builder.yml` is where a certificate would be configured.

If `Check for updates` reports that no feed is configured, the build was packaged without the
`publish` block. To see which feed a build actually carries, read
`resources/app-update.yml` inside the installed app -- a wrong `repository` value shows up there.

[electron-updater]: https://www.electron.build/auto-update

### The verification suite

`npm run verify` exercises the logic that clicking cannot reach: every remote-probe parser against
captured `xrandr`, `ss`, `netstat`, `vncserver -list`, `loginctl` and PowerShell output; the POSIX
path and file-mode helpers; the real `WsTcpBridge` against a throwaway TCP echo server, including
binary fidelity, token rejection, failure reporting and client replacement; and the live Tailscale
CLI on this machine.

It is a real harness, not decoration — it caught three genuine bugs during development, including a
race where the bridge could drop a client's opening bytes because its message handler was attached
after an `await`.

### Layout

```
src/
  main/            Electron main process
    ssh/           Connection manager, host-key pinning, remote probing
    vnc/           WebSocket↔TCP bridge
    files/         SFTP, local filesystem, transfer queue
    store/         Connections, preferences, encrypted vault
  preload/         contextBridge surface
  renderer/        React UI
  shared/          Types, IPC channel names, the preload contract
scripts/
  verify.ts        Verification suite
  makeIcon.ts      Generates the icon set
  preCache.ts      Works around the electron-builder symlink failure
.github/workflows/ci.yml   Typecheck, verify and build; installer on tags
```

### A smoke-test hook

Setting `RD_SMOKE_SHOT=<path>` makes the app render, write a PNG of its window and quit — enough
for a build pipeline to prove the UI painted without a human watching.

```powershell
$env:RD_SMOKE_SHOT = "C:\temp\ui.png"; npx electron .
```

---

## Known limits

- **Windows monitor offsets** cannot be read reliably over SSH, because an SSH login does not own
  the console desktop. RemoteDeck falls back to laying monitors out left to right by resolution and
  tells you it has done so. Single-monitor Windows hosts are unaffected.
- **Windows remote screenshots** over SSH only work when the SSH user owns an interactive session;
  a service-context login sees a blank desktop. The app detects this and says so instead of saving
  a black rectangle. Use the viewer screenshot button on those hosts.
- **Wayland** cannot be shared by `x0vncserver`; use a virtual session or the compositor's own RFB
  backend.
- **macOS** hosts connect and transfer files, but only the single console desktop is detected.
- **No RDP.** For Windows-only fleets, RDP is likely the better protocol.

---

## Licence

MIT. See [LICENSE](LICENSE).
