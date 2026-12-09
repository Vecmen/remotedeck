/**
 * Remote paths are always POSIX, even when the remote host is Windows running
 * OpenSSH with SFTP (which accepts forward slashes). Node's `path` module
 * resolves using the *local* separator, so we cannot use it for remote paths.
 */

export function join(...parts: string[]): string {
  const joined = parts
    .filter((p) => p !== '')
    .join('/')
    .replace(/\/{2,}/g, '/')
  return normalize(joined === '' ? '/' : joined)
}

export function normalize(path: string): string {
  const absolute = path.startsWith('/')
  const segments: string[] = []
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') {
      if (segments.length > 0 && segments[segments.length - 1] !== '..') segments.pop()
      else if (!absolute) segments.push('..')
      continue
    }
    segments.push(segment)
  }
  const result = (absolute ? '/' : '') + segments.join('/')
  return result === '' ? (absolute ? '/' : '.') : result
}

export function dirname(path: string): string {
  const normalized = normalize(path)
  if (normalized === '/') return '/'
  const idx = normalized.lastIndexOf('/')
  if (idx < 0) return '.'
  if (idx === 0) return '/'
  return normalized.slice(0, idx)
}

export function basename(path: string): string {
  const normalized = normalize(path)
  if (normalized === '/') return '/'
  const idx = normalized.lastIndexOf('/')
  return idx < 0 ? normalized : normalized.slice(idx + 1)
}

/** Parent of a path, or null when already at the root. */
export function parentOf(path: string): string | null {
  const normalized = normalize(path)
  if (normalized === '/' || normalized === '.') return null
  const parent = dirname(normalized)
  return parent === normalized ? null : parent
}
