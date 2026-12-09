import type { SFTPWrapper, Stats, FileEntry as SshFileEntry } from 'ssh2'
import { sshManager } from '../ssh/manager'
import { modeToString } from './modes'
import * as p from './posixPath'
import type { DirectoryListing, FileEntry } from '@shared/types'

const S_IFMT = 0o170000
const S_IFDIR = 0o040000
const S_IFLNK = 0o120000

function isDir(mode: number): boolean {
  return (mode & S_IFMT) === S_IFDIR
}
function isLink(mode: number): boolean {
  return (mode & S_IFMT) === S_IFLNK
}

async function sftpFor(sessionId: string): Promise<SFTPWrapper> {
  return sshManager.require(sessionId).sftp()
}

function toEntry(dir: string, item: SshFileEntry): FileEntry {
  const mode = item.attrs.mode ?? 0
  const directory = isDir(mode)
  const symlink = isLink(mode)
  return {
    name: item.filename,
    path: p.join(dir, item.filename),
    isDirectory: directory,
    isSymlink: symlink,
    size: item.attrs.size ?? 0,
    mtime: (item.attrs.mtime ?? 0) * 1000,
    mode: mode & 0o7777,
    modeString: modeToString(mode, directory, symlink),
    owner: item.attrs.uid !== undefined ? String(item.attrs.uid) : undefined,
    group: item.attrs.gid !== undefined ? String(item.attrs.gid) : undefined
  }
}

export const sftpOps = {
  async realpath(sessionId: string, path: string): Promise<string> {
    const sftp = await sftpFor(sessionId)
    return new Promise((resolve, reject) => {
      sftp.realpath(path, (err, resolved) => {
        if (err) reject(new Error(`${path}: ${err.message}`))
        else resolve(resolved)
      })
    })
  },

  async list(sessionId: string, requestedPath: string): Promise<DirectoryListing> {
    const session = sshManager.require(sessionId)
    const sftp = await session.sftp()

    // An empty path means "wherever the login lands", which SFTP reports as ".".
    const target = requestedPath.trim() === '' ? (session.homeDir ?? '.') : requestedPath

    const path = await new Promise<string>((resolve) => {
      sftp.realpath(target, (err, resolved) => resolve(err ? p.normalize(target) : resolved))
    })

    const items = await new Promise<SshFileEntry[]>((resolve, reject) => {
      sftp.readdir(path, (err, list) => {
        if (err) reject(new Error(`Cannot open ${path}: ${err.message}`))
        else resolve(list)
      })
    })

    const entries = items
      .filter((i) => i.filename !== '.' && i.filename !== '..')
      .map((i) => toEntry(path, i))

    // Resolve symlink targets so the UI knows which ones are navigable. Done in
    // parallel and tolerant of broken links.
    await Promise.all(
      entries
        .filter((e) => e.isSymlink)
        .map(
          (entry) =>
            new Promise<void>((resolve) => {
              sftp.stat(entry.path, (err, stats?: Stats) => {
                if (!err && stats) {
                  entry.linkToDirectory = isDir(stats.mode ?? 0)
                  entry.size = stats.size ?? entry.size
                }
                resolve()
              })
            })
        )
    )

    entries.sort((a, b) => {
      const aDir = a.isDirectory || a.linkToDirectory === true
      const bDir = b.isDirectory || b.linkToDirectory === true
      if (aDir !== bDir) return aDir ? -1 : 1
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
    })

    return { path, parent: p.parentOf(path), entries }
  },

  async stat(sessionId: string, path: string): Promise<FileEntry> {
    const sftp = await sftpFor(sessionId)
    const stats = await new Promise<Stats>((resolve, reject) => {
      sftp.stat(path, (err, s) => (err ? reject(new Error(`${path}: ${err.message}`)) : resolve(s)))
    })
    const mode = stats.mode ?? 0
    return {
      name: p.basename(path),
      path: p.normalize(path),
      isDirectory: isDir(mode),
      isSymlink: false,
      size: stats.size ?? 0,
      mtime: (stats.mtime ?? 0) * 1000,
      mode: mode & 0o7777,
      modeString: modeToString(mode, isDir(mode), false),
      owner: stats.uid !== undefined ? String(stats.uid) : undefined,
      group: stats.gid !== undefined ? String(stats.gid) : undefined
    }
  },

  async mkdir(sessionId: string, path: string): Promise<void> {
    const sftp = await sftpFor(sessionId)
    return new Promise((resolve, reject) => {
      sftp.mkdir(path, (err) =>
        err ? reject(new Error(`Could not create ${path}: ${err.message}`)) : resolve()
      )
    })
  },

  /** Create a directory and any missing parents. */
  async mkdirp(sessionId: string, path: string): Promise<void> {
    const sftp = await sftpFor(sessionId)
    const normalized = p.normalize(path)
    const parts = normalized.split('/').filter(Boolean)
    let current = normalized.startsWith('/') ? '' : '.'
    for (const part of parts) {
      current = current === '' ? `/${part}` : `${current}/${part}`
      const exists = await new Promise<boolean>((resolve) => {
        sftp.stat(current, (err) => resolve(!err))
      })
      if (exists) continue
      await new Promise<void>((resolve, reject) => {
        sftp.mkdir(current, (err) => {
          // A racing create is fine; anything else is not.
          if (err && !/exist/i.test(err.message)) {
            reject(new Error(`Could not create ${current}: ${err.message}`))
          } else resolve()
        })
      })
    }
  },

  async rename(sessionId: string, from: string, to: string): Promise<void> {
    const sftp = await sftpFor(sessionId)
    return new Promise((resolve, reject) => {
      sftp.rename(from, to, (err) =>
        err ? reject(new Error(`Could not rename ${from}: ${err.message}`)) : resolve()
      )
    })
  },

  async chmod(sessionId: string, path: string, mode: number): Promise<void> {
    const sftp = await sftpFor(sessionId)
    return new Promise((resolve, reject) => {
      sftp.chmod(path, mode, (err) =>
        err ? reject(new Error(`Could not change mode of ${path}: ${err.message}`)) : resolve()
      )
    })
  },

  /** Remove a file, or a directory and everything under it. */
  async remove(sessionId: string, path: string): Promise<void> {
    const sftp = await sftpFor(sessionId)

    const lstat = (target: string) =>
      new Promise<Stats>((resolve, reject) => {
        sftp.lstat(target, (err, s) =>
          err ? reject(new Error(`${target}: ${err.message}`)) : resolve(s)
        )
      })

    const unlink = (target: string) =>
      new Promise<void>((resolve, reject) => {
        sftp.unlink(target, (err) =>
          err ? reject(new Error(`Could not delete ${target}: ${err.message}`)) : resolve()
        )
      })

    const rmdir = (target: string) =>
      new Promise<void>((resolve, reject) => {
        sftp.rmdir(target, (err) =>
          err ? reject(new Error(`Could not remove ${target}: ${err.message}`)) : resolve()
        )
      })

    const readdir = (target: string) =>
      new Promise<SshFileEntry[]>((resolve, reject) => {
        sftp.readdir(target, (err, list) =>
          err ? reject(new Error(`Cannot read ${target}: ${err.message}`)) : resolve(list)
        )
      })

    const walk = async (target: string): Promise<void> => {
      const stats = await lstat(target)
      // Never follow a symlink into its target; just drop the link itself.
      if (isLink(stats.mode ?? 0) || !isDir(stats.mode ?? 0)) {
        await unlink(target)
        return
      }
      const children = await readdir(target)
      for (const child of children) {
        if (child.filename === '.' || child.filename === '..') continue
        await walk(p.join(target, child.filename))
      }
      await rmdir(target)
    }

    await walk(path)
  },

  /** List every file under a directory, for recursive downloads. */
  async walkFiles(
    sessionId: string,
    root: string
  ): Promise<{ files: { path: string; size: number }[]; dirs: string[] }> {
    const sftp = await sftpFor(sessionId)
    const files: { path: string; size: number }[] = []
    const dirs: string[] = []

    const readdir = (target: string) =>
      new Promise<SshFileEntry[]>((resolve, reject) => {
        sftp.readdir(target, (err, list) =>
          err ? reject(new Error(`Cannot read ${target}: ${err.message}`)) : resolve(list)
        )
      })

    const walk = async (target: string): Promise<void> => {
      dirs.push(target)
      const children = await readdir(target)
      for (const child of children) {
        if (child.filename === '.' || child.filename === '..') continue
        const childPath = p.join(target, child.filename)
        const mode = child.attrs.mode ?? 0
        if (isLink(mode)) continue // skip links rather than duplicating data
        if (isDir(mode)) await walk(childPath)
        else files.push({ path: childPath, size: child.attrs.size ?? 0 })
      }
    }

    await walk(root)
    return { files, dirs }
  }
}
