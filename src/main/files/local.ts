import { promises as fs } from 'fs'
import { homedir } from 'os'
import { basename, dirname, join, parse, resolve } from 'path'
import { shell } from 'electron'
import { modeToString } from './modes'
import type { DirectoryListing, FileEntry } from '@shared/types'

/** On Windows, the parent of a drive root is the (virtual) drive list. */
const DRIVE_LIST = '__drives__'

async function listDrives(): Promise<DirectoryListing> {
  const candidates = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:\\`)
  const found = await Promise.all(
    candidates.map(async (drive) => {
      try {
        await fs.access(drive)
        return drive
      } catch {
        return null
      }
    })
  )
  return {
    path: DRIVE_LIST,
    parent: null,
    entries: found
      .filter((d): d is string => d !== null)
      .map((drive) => ({
        name: drive,
        path: drive,
        isDirectory: true,
        isSymlink: false,
        size: 0,
        mtime: 0,
        mode: 0,
        modeString: 'd---------'
      }))
  }
}

function parentOfLocal(path: string): string | null {
  const parsed = parse(path)
  // At a drive root ("C:\") or filesystem root ("/"), dirname returns itself.
  if (parsed.root === path || parsed.dir === path) {
    return process.platform === 'win32' ? DRIVE_LIST : null
  }
  const parent = dirname(path)
  return parent === path ? null : parent
}

export const localOps = {
  home(): string {
    return homedir()
  },

  async list(requestedPath: string): Promise<DirectoryListing> {
    if (requestedPath === DRIVE_LIST) return listDrives()

    const path = resolve(requestedPath.trim() === '' ? homedir() : requestedPath)
    const dirents = await fs.readdir(path, { withFileTypes: true })

    const entries: FileEntry[] = await Promise.all(
      dirents.map(async (dirent) => {
        const full = join(path, dirent.name)
        const isSymlink = dirent.isSymbolicLink()
        let isDirectory = dirent.isDirectory()
        let linkToDirectory: boolean | undefined
        let size = 0
        let mtime = 0
        let mode = 0

        try {
          const stats = await fs.lstat(full)
          size = stats.size
          mtime = stats.mtimeMs
          mode = stats.mode & 0o7777
          if (isSymlink) {
            try {
              const target = await fs.stat(full)
              linkToDirectory = target.isDirectory()
            } catch {
              linkToDirectory = false
            }
          }
        } catch {
          // Permission-denied entries still belong in the listing.
          isDirectory = dirent.isDirectory()
        }

        return {
          name: dirent.name,
          path: full,
          isDirectory,
          isSymlink,
          linkToDirectory,
          size,
          mtime,
          mode,
          modeString: modeToString(mode, isDirectory, isSymlink)
        }
      })
    )

    entries.sort((a, b) => {
      const aDir = a.isDirectory || a.linkToDirectory === true
      const bDir = b.isDirectory || b.linkToDirectory === true
      if (aDir !== bDir) return aDir ? -1 : 1
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    })

    return { path, parent: parentOfLocal(path), entries }
  },

  async mkdir(path: string): Promise<void> {
    await fs.mkdir(path, { recursive: true })
  },

  async rename(from: string, to: string): Promise<void> {
    await fs.rename(from, to)
  },

  async remove(path: string): Promise<void> {
    // Send to the recycle bin rather than hard-deleting, so a mis-click in a
    // file manager is recoverable.
    const result = await shell.trashItem(path).then(
      () => true,
      () => false
    )
    if (!result) await fs.rm(path, { recursive: true, force: true })
  },

  async walkFiles(root: string): Promise<{ files: { path: string; size: number }[] }> {
    const files: { path: string; size: number }[] = []
    const walk = async (dir: string): Promise<void> => {
      const dirents = await fs.readdir(dir, { withFileTypes: true })
      for (const dirent of dirents) {
        const full = join(dir, dirent.name)
        if (dirent.isSymbolicLink()) continue
        if (dirent.isDirectory()) await walk(full)
        else if (dirent.isFile()) {
          const stats = await fs.stat(full)
          files.push({ path: full, size: stats.size })
        }
      }
    }
    await walk(root)
    return { files }
  },

  async isDirectory(path: string): Promise<boolean> {
    try {
      return (await fs.stat(path)).isDirectory()
    } catch {
      return false
    }
  },

  async exists(path: string): Promise<boolean> {
    try {
      await fs.access(path)
      return true
    } catch {
      return false
    }
  },

  reveal(path: string): void {
    shell.showItemInFolder(path)
  },

  basename(path: string): string {
    return basename(path)
  }
}

export { DRIVE_LIST }
