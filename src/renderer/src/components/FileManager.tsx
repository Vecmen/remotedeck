import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ChevronUp,
  File as FileIcon,
  Folder,
  FolderPlus,
  HardDrive,
  Link2,
  Loader2,
  Download,
  Pencil,
  RefreshCw,
  ShieldHalf,
  Trash2,
  Upload
} from 'lucide-react'
import { ConfirmModal, PromptModal } from './Modal'
import { useApp, type Panel } from '../store'
import { ensureSsh, errorText, refreshTransfers } from '../actions'
import { formatBytes, formatDate } from '../lib/format'
import type { Connection, DirectoryListing, FileEntry } from '@shared/types'

type Side = 'local' | 'remote'

interface PaneAdapter {
  side: Side
  list: (path: string) => Promise<DirectoryListing>
  mkdir: (path: string) => Promise<void>
  rename: (from: string, to: string) => Promise<void>
  remove: (paths: string[]) => Promise<void>
  /** POSIX for remote, native for local. */
  joinPath: (dir: string, name: string) => string
  canChmod: boolean
}

function joinPosix(dir: string, name: string): string {
  return dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`
}

function joinNative(dir: string, name: string): string {
  if (/^[A-Za-z]:\\?$/.test(dir)) return `${dir.replace(/\\?$/, '\\')}${name}`
  const sep = dir.includes('\\') ? '\\' : '/'
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`
}

interface PaneProps {
  adapter: PaneAdapter
  title: string
  subtitle?: string
  disabled?: boolean
  disabledReason?: string
  path: string
  onPathChange: (path: string) => void
  selection: string[]
  onSelectionChange: (paths: string[]) => void
  listing: DirectoryListing | null
  loading: boolean
  error?: string
  onRefresh: () => void
  /** Called with absolute source paths when files are dropped on this pane. */
  onDropPaths?: (paths: string[]) => void
  extraTools?: React.ReactNode
}

function FilePane({
  adapter,
  title,
  subtitle,
  disabled,
  disabledReason,
  path,
  onPathChange,
  selection,
  onSelectionChange,
  listing,
  loading,
  error,
  onRefresh,
  onDropPaths,
  extraTools
}: PaneProps) {
  const toast = useApp((s) => s.toast)
  const [pathDraft, setPathDraft] = useState(path)
  const [history, setHistory] = useState<string[]>([])
  const [future, setFuture] = useState<string[]>([])
  const [dragOver, setDragOver] = useState(false)
  const [dialog, setDialog] = useState<
    | { kind: 'mkdir' }
    | { kind: 'rename'; entry: FileEntry }
    | { kind: 'chmod'; entry: FileEntry }
    | { kind: 'delete'; entries: FileEntry[] }
    | null
  >(null)
  const lastClickIndex = useRef<number | null>(null)

  useEffect(() => setPathDraft(path), [path])

  const entries = listing?.entries ?? []
  const selectedSet = useMemo(() => new Set(selection), [selection])
  const selectedEntries = entries.filter((e) => selectedSet.has(e.path))

  const navigate = (next: string, pushHistory = true): void => {
    if (next === path) return
    if (pushHistory) {
      setHistory((h) => [...h, path])
      setFuture([])
    }
    onSelectionChange([])
    onPathChange(next)
  }

  const goBack = (): void => {
    const previous = history[history.length - 1]
    if (previous === undefined) return
    setHistory((h) => h.slice(0, -1))
    setFuture((f) => [path, ...f])
    onSelectionChange([])
    onPathChange(previous)
  }

  const goForward = (): void => {
    const next = future[0]
    if (next === undefined) return
    setFuture((f) => f.slice(1))
    setHistory((h) => [...h, path])
    onSelectionChange([])
    onPathChange(next)
  }

  const openEntry = (entry: FileEntry): void => {
    if (entry.isDirectory || entry.linkToDirectory) navigate(entry.path)
  }

  const clickRow = (index: number, entry: FileEntry, event: React.MouseEvent): void => {
    if (event.shiftKey && lastClickIndex.current !== null) {
      const [from, to] = [lastClickIndex.current, index].sort((a, b) => a - b)
      onSelectionChange(entries.slice(from, to + 1).map((e) => e.path))
      return
    }
    if (event.ctrlKey || event.metaKey) {
      onSelectionChange(
        selectedSet.has(entry.path)
          ? selection.filter((p) => p !== entry.path)
          : [...selection, entry.path]
      )
      lastClickIndex.current = index
      return
    }
    onSelectionChange([entry.path])
    lastClickIndex.current = index
  }

  const runDialog = async (): Promise<void> => {
    if (!dialog) return
    try {
      if (dialog.kind === 'delete') {
        await adapter.remove(dialog.entries.map((e) => e.path))
        toast(
          'success',
          `Deleted ${dialog.entries.length} item${dialog.entries.length > 1 ? 's' : ''}.`
        )
        onSelectionChange([])
        onRefresh()
      }
    } catch (err) {
      toast('error', errorText(err))
    } finally {
      setDialog(null)
    }
  }

  const headerIcon =
    adapter.side === 'local' ? <HardDrive size={12} /> : <ShieldHalf size={12} />

  return (
    <div className={`fm-pane${dragOver ? ' drop-target' : ''}`}>
      <div className="fm-head">
        <div className="fm-title">
          {headerIcon}
          {title}
          {subtitle ? (
            <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>
              — {subtitle}
            </span>
          ) : null}
          {loading ? <Loader2 size={11} className="spin" /> : null}
        </div>
        <div className="fm-pathrow">
          <button
            className="btn ghost icon sm"
            title="Back"
            onClick={goBack}
            disabled={disabled || history.length === 0}
          >
            <ArrowLeft size={14} />
          </button>
          <button
            className="btn ghost icon sm"
            title="Forward"
            onClick={goForward}
            disabled={disabled || future.length === 0}
          >
            <ArrowRight size={14} />
          </button>
          <button
            className="btn ghost icon sm"
            title="Parent folder"
            onClick={() => listing?.parent && navigate(listing.parent)}
            disabled={disabled || !listing?.parent}
          >
            <ChevronUp size={14} />
          </button>
          <form
            style={{ flex: 1 }}
            onSubmit={(e) => {
              e.preventDefault()
              navigate(pathDraft)
            }}
          >
            <input
              type="text"
              value={pathDraft}
              onChange={(e) => setPathDraft(e.target.value)}
              disabled={disabled}
              spellCheck={false}
            />
          </form>
          <button
            className="btn ghost icon sm"
            title="Refresh"
            onClick={onRefresh}
            disabled={disabled}
          >
            <RefreshCw size={14} />
          </button>
        </div>
        <div className="fm-tools">
          <button
            className="btn sm"
            onClick={() => setDialog({ kind: 'mkdir' })}
            disabled={disabled}
          >
            <FolderPlus size={13} /> New folder
          </button>
          <button
            className="btn sm"
            onClick={() => selectedEntries[0] && setDialog({ kind: 'rename', entry: selectedEntries[0] })}
            disabled={disabled || selectedEntries.length !== 1}
          >
            <Pencil size={13} /> Rename
          </button>
          {adapter.canChmod ? (
            <button
              className="btn sm"
              onClick={() => selectedEntries[0] && setDialog({ kind: 'chmod', entry: selectedEntries[0] })}
              disabled={disabled || selectedEntries.length !== 1}
            >
              <ShieldHalf size={13} /> Permissions
            </button>
          ) : null}
          <button
            className="btn sm danger"
            onClick={() => setDialog({ kind: 'delete', entries: selectedEntries })}
            disabled={disabled || selectedEntries.length === 0}
          >
            <Trash2 size={13} /> Delete
          </button>
          {extraTools}
        </div>
      </div>

      <div
        className="fm-list"
        onDragOver={(e) => {
          if (!onDropPaths || disabled) return
          e.preventDefault()
          setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          setDragOver(false)
          if (!onDropPaths || disabled) return
          e.preventDefault()
          const paths = Array.from(e.dataTransfer.files)
            .map((f) => window.rd.dnd.pathForFile(f))
            .filter(Boolean)
          if (paths.length > 0) onDropPaths(paths)
          else toast('error', 'Those items could not be resolved to files on disk.')
        }}
      >
        {disabled ? (
          <div className="empty">
            <p>{disabledReason ?? 'Not available.'}</p>
          </div>
        ) : error ? (
          <div className="empty">
            <p style={{ color: 'var(--error)', fontFamily: 'var(--mono)', fontSize: 12 }}>
              {error}
            </p>
            <button className="btn sm" onClick={onRefresh}>
              <RefreshCw size={13} /> Try again
            </button>
          </div>
        ) : (
          <table className="fm-table">
            <thead>
              <tr>
                <th className="col-name">Name</th>
                <th className="col-size">Size</th>
                {adapter.side === 'remote' ? <th className="col-mode">Mode</th> : null}
                <th className="col-date">Modified</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry, index) => (
                <tr
                  key={entry.path}
                  className={selectedSet.has(entry.path) ? 'selected' : undefined}
                  onClick={(e) => clickRow(index, entry, e)}
                  onDoubleClick={() => openEntry(entry)}
                >
                  <td className="col-name">
                    <span className="fm-name-cell">
                      <span
                        className={`ic${entry.isDirectory || entry.linkToDirectory ? ' dir' : ''}`}
                      >
                        {entry.isSymlink ? (
                          <Link2 size={13} />
                        ) : entry.isDirectory ? (
                          <Folder size={13} />
                        ) : (
                          <FileIcon size={13} />
                        )}
                      </span>
                      <span className="nm">{entry.name}</span>
                    </span>
                  </td>
                  <td className="col-size">
                    {entry.isDirectory ? '—' : formatBytes(entry.size)}
                  </td>
                  {adapter.side === 'remote' ? (
                    <td className="col-mode">{entry.modeString}</td>
                  ) : null}
                  <td className="col-date">{formatDate(entry.mtime)}</td>
                </tr>
              ))}
              {entries.length === 0 && !loading ? (
                <tr>
                  <td colSpan={4} style={{ color: 'var(--text-faint)', padding: 14 }}>
                    This folder is empty.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        )}
      </div>

      <div className="fm-status">
        <span>
          {entries.length} item{entries.length === 1 ? '' : 's'}
        </span>
        {selection.length > 0 ? (
          <span>
            {selection.length} selected ·{' '}
            {formatBytes(selectedEntries.reduce((sum, e) => sum + (e.isDirectory ? 0 : e.size), 0))}
          </span>
        ) : null}
      </div>

      {dialog?.kind === 'mkdir' ? (
        <PromptModal
          title="New folder"
          label="Folder name"
          initialValue="New folder"
          confirmLabel="Create"
          onCancel={() => setDialog(null)}
          onConfirm={(name) => {
            setDialog(null)
            void (async () => {
              try {
                await adapter.mkdir(adapter.joinPath(path, name))
                onRefresh()
              } catch (err) {
                toast('error', errorText(err))
              }
            })()
          }}
        />
      ) : null}

      {dialog?.kind === 'rename' ? (
        <PromptModal
          title="Rename"
          label="New name"
          initialValue={dialog.entry.name}
          confirmLabel="Rename"
          onCancel={() => setDialog(null)}
          onConfirm={(name) => {
            const entry = dialog.entry
            setDialog(null)
            void (async () => {
              try {
                await adapter.rename(entry.path, adapter.joinPath(path, name))
                onSelectionChange([])
                onRefresh()
              } catch (err) {
                toast('error', errorText(err))
              }
            })()
          }}
        />
      ) : null}

      {dialog?.kind === 'chmod' ? (
        <PromptModal
          title={`Permissions for ${dialog.entry.name}`}
          label="Mode"
          initialValue={dialog.entry.mode.toString(8).padStart(3, '0')}
          confirmLabel="Apply"
          hint="Octal (755) or symbolic (rwxr-xr-x)."
          onCancel={() => setDialog(null)}
          onConfirm={(mode) => {
            const entry = dialog.entry
            setDialog(null)
            void (async () => {
              try {
                await (adapter as RemoteAdapter).chmod?.(entry.path, mode)
                onRefresh()
              } catch (err) {
                toast('error', errorText(err))
              }
            })()
          }}
        />
      ) : null}

      {dialog?.kind === 'delete' ? (
        <ConfirmModal
          title={`Delete ${dialog.entries.length} item${dialog.entries.length > 1 ? 's' : ''}?`}
          danger
          confirmLabel="Delete"
          message={
            <>
              <p style={{ marginTop: 0 }}>
                {dialog.entries
                  .slice(0, 6)
                  .map((e) => e.name)
                  .join(', ')}
                {dialog.entries.length > 6 ? ` and ${dialog.entries.length - 6} more` : ''}
              </p>
              <p style={{ marginBottom: 0, color: 'var(--text-dim)' }}>
                {adapter.side === 'local'
                  ? 'Items go to the Recycle Bin where possible.'
                  : 'Remote deletion is permanent — SFTP has no recycle bin. Folders are removed with everything inside them.'}
              </p>
            </>
          }
          onCancel={() => setDialog(null)}
          onConfirm={() => void runDialog()}
        />
      ) : null}
    </div>
  )
}

interface RemoteAdapter extends PaneAdapter {
  chmod?: (path: string, mode: string) => Promise<void>
}

// ---------------------------------------------------------------------------

export function FileManager({
  panel,
  connection,
  visible
}: {
  panel: Panel
  connection: Connection
  visible: boolean
}) {
  const toast = useApp((s) => s.toast)
  const setTransferDockOpen = useApp((s) => s.setTransferDockOpen)
  const sessionId = panel.sshSessionId
  const connected = panel.sshStatus === 'connected'

  const [localPath, setLocalPath] = useState('')
  const [localListing, setLocalListing] = useState<DirectoryListing | null>(null)
  const [localLoading, setLocalLoading] = useState(false)
  const [localError, setLocalError] = useState<string | undefined>()
  const [localSelection, setLocalSelection] = useState<string[]>([])

  const [remotePath, setRemotePath] = useState(connection.ssh.initialPath)
  const [remoteListing, setRemoteListing] = useState<DirectoryListing | null>(null)
  const [remoteLoading, setRemoteLoading] = useState(false)
  const [remoteError, setRemoteError] = useState<string | undefined>()
  const [remoteSelection, setRemoteSelection] = useState<string[]>([])

  // Start the local pane in the user's home directory.
  useEffect(() => {
    if (localPath) return
    void window.rd.localFiles.home().then(setLocalPath)
  }, [localPath])

  const loadLocal = useCallback(async () => {
    if (!localPath) return
    setLocalLoading(true)
    setLocalError(undefined)
    try {
      setLocalListing(await window.rd.localFiles.list(localPath))
    } catch (err) {
      setLocalError(errorText(err))
      setLocalListing(null)
    } finally {
      setLocalLoading(false)
    }
  }, [localPath])

  const loadRemote = useCallback(async () => {
    if (!sessionId || !connected) return
    setRemoteLoading(true)
    setRemoteError(undefined)
    try {
      const listing = await window.rd.remoteFiles.list(sessionId, remotePath)
      setRemoteListing(listing)
      // The server resolves "" or a relative path; adopt what it returned.
      if (listing.path !== remotePath) setRemotePath(listing.path)
    } catch (err) {
      setRemoteError(errorText(err))
      setRemoteListing(null)
    } finally {
      setRemoteLoading(false)
    }
  }, [sessionId, connected, remotePath])

  useEffect(() => {
    if (visible) void loadLocal()
  }, [visible, loadLocal])

  useEffect(() => {
    if (visible) void loadRemote()
  }, [visible, loadRemote])

  const localAdapter: PaneAdapter = useMemo(
    () => ({
      side: 'local',
      list: (p) => window.rd.localFiles.list(p),
      mkdir: (p) => window.rd.localFiles.mkdir(p),
      rename: (from, to) => window.rd.localFiles.rename(from, to),
      remove: (paths) => window.rd.localFiles.remove(paths),
      joinPath: joinNative,
      canChmod: false
    }),
    []
  )

  const remoteAdapter: RemoteAdapter = useMemo(
    () => ({
      side: 'remote',
      list: (p) => window.rd.remoteFiles.list(sessionId!, p),
      mkdir: (p) => window.rd.remoteFiles.mkdir(sessionId!, p),
      rename: (from, to) => window.rd.remoteFiles.rename(sessionId!, from, to),
      remove: (paths) => window.rd.remoteFiles.remove(sessionId!, paths),
      chmod: (p, mode) => window.rd.remoteFiles.chmod(sessionId!, p, mode),
      joinPath: joinPosix,
      canChmod: true
    }),
    [sessionId]
  )

  const upload = async (paths: string[]): Promise<void> => {
    if (!sessionId || !remoteListing) {
      toast('error', 'Connect over SSH before uploading.')
      return
    }
    try {
      await window.rd.transfers.upload(sessionId, paths, remoteListing.path)
      await refreshTransfers()
      setTransferDockOpen(true)
      // Give the first files a moment to land before re-reading the directory.
      setTimeout(() => void loadRemote(), 1200)
    } catch (err) {
      toast('error', errorText(err))
    }
  }

  const download = async (paths: string[]): Promise<void> => {
    if (!sessionId || !localListing) {
      toast('error', 'Connect over SSH before downloading.')
      return
    }
    try {
      await window.rd.transfers.download(sessionId, paths, localListing.path)
      await refreshTransfers()
      setTransferDockOpen(true)
      setTimeout(() => void loadLocal(), 1200)
    } catch (err) {
      toast('error', errorText(err))
    }
  }

  const remoteDisabledReason = !connection.ssh.enabled
    ? 'SSH is disabled for this connection, so file transfer is unavailable. Enable it in the connection settings.'
    : panel.sshStatus === 'connecting'
      ? 'Connecting over SSH…'
      : (panel.sshError ?? 'SSH is not connected. Use Connect in the toolbar above.')

  return (
    <div className="fm">
      <FilePane
        adapter={localAdapter}
        title="This PC"
        path={localPath}
        onPathChange={setLocalPath}
        selection={localSelection}
        onSelectionChange={setLocalSelection}
        listing={localListing}
        loading={localLoading}
        error={localError}
        onRefresh={() => void loadLocal()}
        extraTools={
          <button
            className="btn sm primary"
            disabled={!connected || localSelection.length === 0}
            onClick={() => void upload(localSelection)}
            title="Upload the selected items to the remote folder"
          >
            <Upload size={13} /> Upload →
          </button>
        }
      />

      <div className="fm-mid">
        <button
          className="btn icon"
          title="Upload selected to remote"
          disabled={!connected || localSelection.length === 0}
          onClick={() => void upload(localSelection)}
        >
          <ArrowRight size={16} />
        </button>
        <button
          className="btn icon"
          title="Download selected to this PC"
          disabled={!connected || remoteSelection.length === 0}
          onClick={() => void download(remoteSelection)}
        >
          <ArrowLeft size={16} />
        </button>
      </div>

      <FilePane
        adapter={remoteAdapter}
        title={connection.name}
        subtitle={connection.host}
        disabled={!connected || !sessionId}
        disabledReason={remoteDisabledReason}
        path={remotePath}
        onPathChange={setRemotePath}
        selection={remoteSelection}
        onSelectionChange={setRemoteSelection}
        listing={remoteListing}
        loading={remoteLoading}
        error={remoteError}
        onRefresh={() => void loadRemote()}
        onDropPaths={(paths) => void upload(paths)}
        extraTools={
          <>
            <button
              className="btn sm primary"
              disabled={!connected || remoteSelection.length === 0}
              onClick={() => void download(remoteSelection)}
              title="Download the selected items to this PC"
            >
              <Download size={13} /> ← Download
            </button>
            {!connected && connection.ssh.enabled ? (
              <button className="btn sm" onClick={() => void ensureSsh(panel.connectionId)}>
                Connect SSH
              </button>
            ) : null}
          </>
        }
      />
    </div>
  )
}
