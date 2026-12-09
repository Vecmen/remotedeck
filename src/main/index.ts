import { app, BrowserWindow, shell, Menu } from 'electron'
import { writeFileSync } from 'fs'
import { join } from 'path'
import { registerIpc, shutdown } from './ipc'
import { prefsStore } from './store/prefs'

const isDev = !app.isPackaged

/**
 * The window's initial background, matched to the saved theme. Without this the
 * frame paints the default colour for a moment before the renderer loads, which
 * on the true-black themes is a visible grey flash.
 */
function windowBackground(): string {
  switch (prefsStore.get().theme) {
    case 'light':
      return '#f4f5f7'
    case 'oled':
    case 'matrix':
      return '#000000'
    case 'amber':
      return '#0d0a04'
    case 'nord':
      return '#2e3440'
    case 'gruvbox':
      return '#282828'
    case 'synthwave':
      return '#1a1033'
    default:
      return '#14161a'
  }
}

let mainWindow: BrowserWindow | null = null

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: windowBackground(),
    autoHideMenuBar: true,
    title: 'RemoteDeck',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      // The renderer handles remote pixel data and remote file names, so it
      // gets no Node access at all; everything goes through the preload bridge.
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())

  // Surface renderer problems on the terminal; without this a blank window
  // gives no clue what went wrong.
  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    if (level >= 2) {
      console.error(`[renderer] ${message} (${sourceId}:${line})`)
    }
  })
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[renderer] process gone:', details.reason, details.exitCode)
  })
  mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error(`[preload] ${preloadPath} failed:`, error)
  })
  mainWindow.webContents.on('did-fail-load', (_event, code, description, url) => {
    console.error(`[renderer] failed to load ${url}: ${description} (${code})`)
  })

  // Nothing in this app should ever open a new Electron window, and any
  // external link belongs in the user's browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:') || url.startsWith('http:')) void shell.openExternal(url)
    return { action: 'deny' }
  })

  // Block in-page navigation away from our own UI.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const devServer = process.env.ELECTRON_RENDERER_URL
    const allowed = devServer ? url.startsWith(devServer) : url.startsWith('file://')
    if (!allowed) event.preventDefault()
  })

  if (isDev && process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // Smoke-test hook: RD_SMOKE_SHOT=<path> renders the window, writes a PNG of
  // it and quits. Lets a build pipeline prove the UI painted without a human.
  const smokeShot = process.env.RD_SMOKE_SHOT
  if (smokeShot) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        void mainWindow?.webContents
          .capturePage()
          .then((image) => writeFileSync(smokeShot, image.toPNG()))
          .catch((err) => console.error('[smoke] capture failed:', err))
          .finally(() => app.quit())
      }, 2500)
    })
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

function buildMenu(): void {
  // A minimal menu: the app's own UI carries the actions, but the accelerators
  // for copy/paste and devtools still need to exist.
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [{ role: 'quit' }]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// Only one instance may hold the vault and the SSH sessions.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  void app.whenReady().then(() => {
    registerIpc()
    buildMenu()
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', () => shutdown())
}
