import { EventEmitter } from 'events'
import { randomUUID } from 'crypto'
import { promises as fs } from 'fs'
import { basename as localBasename, dirname as localDirname, join as localJoin } from 'path'
import { sshManager } from '../ssh/manager'
import { sftpOps } from './sftp'
import { localOps } from './local'
import { prefsStore } from '../store/prefs'
import * as p from './posixPath'
import type { TransferDirection, TransferTask } from '@shared/types'

interface Job {
  task: TransferTask
  /** Individual files that make up this task. */
  units: { from: string; to: string; size: number }[]
  cancelled: boolean
  /** Set while a unit is in flight so cancellation can tear it down. */
  abort?: () => void
}

/**
 * Serialised SFTP transfer queue.
 *
 * A "task" is one thing the user dropped or clicked: a file, or a directory
 * tree. Progress is reported per task, aggregated over its files, and pushed to
 * the renderer on a timer rather than per chunk so a fast transfer cannot flood
 * the IPC channel.
 */
class TransferQueue extends EventEmitter {
  private jobs = new Map<string, Job>()
  private queue: string[] = []
  private active = new Set<string>()
  private flushTimer: NodeJS.Timeout | null = null
  private dirty = new Set<string>()

  list(): TransferTask[] {
    return [...this.jobs.values()]
      .map((j) => j.task)
      .sort((a, b) => b.startedAt - a.startedAt)
  }

  clearFinished(): void {
    for (const [id, job] of [...this.jobs]) {
      if (job.task.status === 'done' || job.task.status === 'cancelled' || job.task.status === 'error') {
        this.jobs.delete(id)
      }
    }
    this.emit('changed')
  }

  cancel(taskId: string): void {
    const job = this.jobs.get(taskId)
    if (!job) return
    job.cancelled = true
    job.abort?.()
    if (job.task.status === 'queued') {
      job.task.status = 'cancelled'
      job.task.finishedAt = Date.now()
      this.queue = this.queue.filter((id) => id !== taskId)
      this.publish(job.task, true)
    }
  }

  /** Mark a task changed; coalesce updates into one event every 150 ms. */
  private publish(task: TransferTask, immediate = false): void {
    this.dirty.add(task.id)
    if (immediate) {
      this.flush()
      return
    }
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => this.flush(), 150)
  }

  private flush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    for (const id of this.dirty) {
      const job = this.jobs.get(id)
      if (job) this.emit('progress', { task: { ...job.task } })
    }
    this.dirty.clear()
  }

  private newTask(
    sessionId: string,
    direction: TransferDirection,
    name: string,
    localPath: string,
    remotePath: string,
    isDirectory: boolean,
    total: number
  ): TransferTask {
    return {
      id: randomUUID(),
      sessionId,
      direction,
      name,
      localPath,
      remotePath,
      isDirectory,
      bytes: 0,
      total,
      status: 'queued',
      startedAt: Date.now(),
      rate: 0
    }
  }

  /** Queue an upload of a local file or directory into a remote directory. */
  async enqueueUpload(
    sessionId: string,
    localPath: string,
    remoteDir: string
  ): Promise<TransferTask> {
    sshManager.require(sessionId)
    const name = localBasename(localPath)
    const isDirectory = await localOps.isDirectory(localPath)

    let units: Job['units'] = []
    let total = 0

    if (isDirectory) {
      const { files } = await localOps.walkFiles(localPath)
      const parent = localDirname(localPath)
      units = files.map((f) => {
        // Rebuild the relative path with POSIX separators for the remote side.
        const relative = f.path.slice(parent.length + 1).split(/[\\/]/).join('/')
        return { from: f.path, to: p.join(remoteDir, relative), size: f.size }
      })
      total = files.reduce((sum, f) => sum + f.size, 0)
    } else {
      const stats = await fs.stat(localPath)
      total = stats.size
      units = [{ from: localPath, to: p.join(remoteDir, name), size: stats.size }]
    }

    const task = this.newTask(
      sessionId,
      'upload',
      name,
      localPath,
      p.join(remoteDir, name),
      isDirectory,
      total
    )
    this.jobs.set(task.id, { task, units, cancelled: false })
    this.queue.push(task.id)
    this.publish(task, true)
    void this.pump()
    return task
  }

  /** Queue a download of a remote file or directory into a local directory. */
  async enqueueDownload(
    sessionId: string,
    remotePath: string,
    localDir: string
  ): Promise<TransferTask> {
    sshManager.require(sessionId)
    const name = p.basename(remotePath)
    const stat = await sftpOps.stat(sessionId, remotePath)

    let units: Job['units'] = []
    let total = 0

    if (stat.isDirectory) {
      const { files } = await sftpOps.walkFiles(sessionId, remotePath)
      const parent = p.dirname(remotePath)
      units = files.map((f) => {
        const relative = f.path.slice(parent.length + 1)
        return { from: f.path, to: localJoin(localDir, ...relative.split('/')), size: f.size }
      })
      total = files.reduce((sum, f) => sum + f.size, 0)
    } else {
      total = stat.size
      units = [{ from: remotePath, to: localJoin(localDir, name), size: stat.size }]
    }

    const task = this.newTask(
      sessionId,
      'download',
      name,
      localJoin(localDir, name),
      remotePath,
      stat.isDirectory,
      total
    )
    this.jobs.set(task.id, { task, units, cancelled: false })
    this.queue.push(task.id)
    this.publish(task, true)
    void this.pump()
    return task
  }

  private async pump(): Promise<void> {
    const limit = Math.max(1, prefsStore.get().maxConcurrentTransfers)
    while (this.active.size < limit && this.queue.length > 0) {
      const id = this.queue.shift()!
      const job = this.jobs.get(id)
      if (!job || job.cancelled) continue
      this.active.add(id)
      void this.run(job).finally(() => {
        this.active.delete(id)
        void this.pump()
      })
    }
  }

  private async run(job: Job): Promise<void> {
    const { task } = job
    task.status = 'active'
    task.startedAt = Date.now()
    this.publish(task, true)

    try {
      const session = sshManager.require(task.sessionId)
      const sftp = await session.sftp()
      let completedBytes = 0

      for (const unit of job.units) {
        if (job.cancelled) break

        if (task.direction === 'upload') {
          await sftpOps.mkdirp(task.sessionId, p.dirname(unit.to))
        } else {
          await fs.mkdir(localDirname(unit.to), { recursive: true })
        }

        await new Promise<void>((resolve, reject) => {
          let settled = false
          const done = (err?: Error) => {
            if (settled) return
            settled = true
            job.abort = undefined
            if (err) reject(err)
            else resolve()
          }

          const step = (transferred: number) => {
            task.bytes = completedBytes + transferred
            const elapsed = (Date.now() - task.startedAt) / 1000
            task.rate = elapsed > 0 ? task.bytes / elapsed : 0
            this.publish(task)
          }

          job.abort = () => done(new Error('cancelled'))

          if (task.direction === 'upload') {
            sftp.fastPut(
              unit.from,
              unit.to,
              { concurrency: 8, chunkSize: 32768, step: (t) => step(t) },
              (err) => done(err ?? undefined)
            )
          } else {
            sftp.fastGet(
              unit.from,
              unit.to,
              { concurrency: 8, chunkSize: 32768, step: (t) => step(t) },
              (err) => done(err ?? undefined)
            )
          }
        })

        completedBytes += unit.size
        task.bytes = completedBytes
      }

      if (job.cancelled) {
        task.status = 'cancelled'
      } else {
        task.status = 'done'
        task.bytes = task.total
      }
    } catch (err) {
      const message = (err as Error).message
      task.status = job.cancelled || message === 'cancelled' ? 'cancelled' : 'error'
      if (task.status === 'error') task.error = message
    } finally {
      task.finishedAt = Date.now()
      this.publish(task, true)
    }
  }

  /** Drop every task belonging to a session that has gone away. */
  dropSession(sessionId: string): void {
    for (const [id, job] of [...this.jobs]) {
      if (job.task.sessionId !== sessionId) continue
      if (job.task.status === 'active' || job.task.status === 'queued') {
        job.cancelled = true
        job.abort?.()
        job.task.status = 'cancelled'
        job.task.finishedAt = Date.now()
        this.publish(job.task, true)
      }
      this.queue = this.queue.filter((q) => q !== id)
    }
  }
}

export const transfers = new TransferQueue()
