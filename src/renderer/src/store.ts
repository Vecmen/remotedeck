import { create } from 'zustand'
import type {
  Connection,
  Preferences,
  ProbeResult,
  Screenshot,
  SessionStatus,
  TailscaleStatus,
  TransferTask
} from '@shared/types'

export type PanelTab = 'desktop' | 'terminal' | 'files'
export type MainView = 'home' | 'panel' | 'screenshots' | 'settings'

export type VncStatus = 'idle' | 'connecting' | 'connected' | 'error' | 'disconnected'

export interface Panel {
  /** Equal to the connection id; one panel per saved connection. */
  id: string
  connectionId: string
  activeTab: PanelTab

  sshSessionId?: string
  sshStatus: SessionStatus
  sshError?: string

  probe?: ProbeResult
  probing: boolean
  probeError?: string

  /** Bridge session id returned by the main process. */
  vncBridgeId?: string
  vncUrl?: string
  vncStatus: VncStatus
  vncError?: string
  /** Remote port the current viewer is attached to. */
  vncPort?: number
  vncDesktopName?: string

  /** Display the viewer is showing, e.g. ":0". */
  selectedDisplayId?: string
  /** Monitor name to crop to, or null for the whole display. */
  selectedMonitor: string | null
}

export interface Toast {
  id: string
  kind: 'info' | 'success' | 'error'
  message: string
}

interface AppState {
  // Data
  connections: Connection[]
  prefs: Preferences | null
  tailscale: TailscaleStatus | null
  transfers: TransferTask[]
  screenshots: Screenshot[]
  encryptionAvailable: boolean

  // UI
  view: MainView
  panels: Panel[]
  activePanelId: string | null
  search: string
  editorConnectionId: string | null | undefined // undefined = closed, null = new
  tailscaleBrowserOpen: boolean
  transferDockOpen: boolean
  toasts: Toast[]

  // Actions
  setConnections: (connections: Connection[]) => void
  setPrefs: (prefs: Preferences) => void
  setTailscale: (status: TailscaleStatus) => void
  setTransfers: (tasks: TransferTask[]) => void
  upsertTransfer: (task: TransferTask) => void
  setScreenshots: (list: Screenshot[]) => void
  setEncryptionAvailable: (value: boolean) => void

  setView: (view: MainView) => void
  setSearch: (value: string) => void
  openEditor: (connectionId: string | null) => void
  closeEditor: () => void
  setTailscaleBrowserOpen: (open: boolean) => void
  setTransferDockOpen: (open: boolean) => void

  openPanel: (connectionId: string, tab?: PanelTab) => void
  closePanel: (panelId: string) => void
  setActivePanel: (panelId: string) => void
  patchPanel: (panelId: string, patch: Partial<Panel>) => void

  toast: (kind: Toast['kind'], message: string) => void
  dismissToast: (id: string) => void
}

function newPanel(connectionId: string, tab: PanelTab): Panel {
  return {
    id: connectionId,
    connectionId,
    activeTab: tab,
    sshStatus: 'idle',
    probing: false,
    vncStatus: 'idle',
    selectedMonitor: null
  }
}

let toastSeq = 0

export const useApp = create<AppState>((set, get) => ({
  connections: [],
  prefs: null,
  tailscale: null,
  transfers: [],
  screenshots: [],
  encryptionAvailable: true,

  view: 'home',
  panels: [],
  activePanelId: null,
  search: '',
  editorConnectionId: undefined,
  tailscaleBrowserOpen: false,
  transferDockOpen: false,
  toasts: [],

  setConnections: (connections) => set({ connections }),
  setPrefs: (prefs) => set({ prefs }),
  setTailscale: (tailscale) => set({ tailscale }),
  setTransfers: (transfers) => set({ transfers }),

  upsertTransfer: (task) =>
    set((state) => {
      const idx = state.transfers.findIndex((t) => t.id === task.id)
      if (idx === -1) return { transfers: [task, ...state.transfers] }
      const next = [...state.transfers]
      next[idx] = task
      return { transfers: next }
    }),

  setScreenshots: (screenshots) => set({ screenshots }),
  setEncryptionAvailable: (encryptionAvailable) => set({ encryptionAvailable }),

  setView: (view) => set({ view }),
  setSearch: (search) => set({ search }),
  openEditor: (editorConnectionId) => set({ editorConnectionId }),
  closeEditor: () => set({ editorConnectionId: undefined }),
  setTailscaleBrowserOpen: (tailscaleBrowserOpen) => set({ tailscaleBrowserOpen }),
  setTransferDockOpen: (transferDockOpen) => set({ transferDockOpen }),

  openPanel: (connectionId, tab = 'desktop') => {
    const existing = get().panels.find((p) => p.connectionId === connectionId)
    if (existing) {
      set((state) => ({
        view: 'panel',
        activePanelId: existing.id,
        panels: state.panels.map((p) => (p.id === existing.id ? { ...p, activeTab: tab } : p))
      }))
      return
    }
    const panel = newPanel(connectionId, tab)
    set((state) => ({
      view: 'panel',
      panels: [...state.panels, panel],
      activePanelId: panel.id
    }))
  },

  closePanel: (panelId) =>
    set((state) => {
      const panels = state.panels.filter((p) => p.id !== panelId)
      const wasActive = state.activePanelId === panelId
      return {
        panels,
        activePanelId: wasActive ? (panels[panels.length - 1]?.id ?? null) : state.activePanelId,
        view: wasActive && panels.length === 0 ? 'home' : state.view
      }
    }),

  setActivePanel: (activePanelId) => set({ activePanelId, view: 'panel' }),

  patchPanel: (panelId, patch) =>
    set((state) => ({
      panels: state.panels.map((p) => (p.id === panelId ? { ...p, ...patch } : p))
    })),

  toast: (kind, message) => {
    const id = `t${++toastSeq}`
    set((state) => ({ toasts: [...state.toasts, { id, kind, message }] }))
    // Errors stay until dismissed; everything else clears itself.
    if (kind !== 'error') {
      setTimeout(() => get().dismissToast(id), 4000)
    }
  },

  dismissToast: (id) => set((state) => ({ toasts: state.toasts.filter((t) => t.id !== id) }))
}))

/** Read a connection out of the store by id. */
export function useConnection(id: string | null | undefined): Connection | undefined {
  return useApp((s) => (id ? s.connections.find((c) => c.id === id) : undefined))
}
