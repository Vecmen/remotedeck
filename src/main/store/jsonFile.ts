import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'fs'
import { dirname } from 'path'

/**
 * Small atomic JSON file helper. Writes go to a sibling temp file and are then
 * renamed over the target, so a crash mid-write cannot truncate the original.
 */
export class JsonFile<T> {
  private cache: T | null = null

  constructor(
    private readonly file: () => string,
    private readonly fallback: () => T,
    private readonly migrate: (raw: unknown) => T = (raw) => raw as T
  ) {}

  read(): T {
    if (this.cache !== null) return this.cache
    const path = this.file()
    if (!existsSync(path)) {
      this.cache = this.fallback()
      return this.cache
    }
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8'))
      this.cache = this.migrate(raw)
    } catch (err) {
      // A corrupt file must not take the app down. Keep a copy and start clean.
      try {
        renameSync(path, `${path}.corrupt-${Date.now()}`)
      } catch {
        /* nothing more we can do */
      }
      console.error(`[store] could not parse ${path}, starting fresh:`, err)
      this.cache = this.fallback()
    }
    return this.cache
  }

  write(value: T): void {
    const path = this.file()
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.tmp`
    writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
    renameSync(tmp, path)
    this.cache = value
  }

  update(fn: (current: T) => T): T {
    const next = fn(this.read())
    this.write(next)
    return next
  }
}
