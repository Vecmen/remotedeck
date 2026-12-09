/** Render a POSIX mode as `drwxr-xr-x`, the way `ls -l` does. */
export function modeToString(mode: number, isDirectory: boolean, isSymlink: boolean): string {
  const type = isSymlink ? 'l' : isDirectory ? 'd' : '-'
  const bits = [
    mode & 0o400 ? 'r' : '-',
    mode & 0o200 ? 'w' : '-',
    mode & 0o100 ? (mode & 0o4000 ? 's' : 'x') : mode & 0o4000 ? 'S' : '-',
    mode & 0o040 ? 'r' : '-',
    mode & 0o020 ? 'w' : '-',
    mode & 0o010 ? (mode & 0o2000 ? 's' : 'x') : mode & 0o2000 ? 'S' : '-',
    mode & 0o004 ? 'r' : '-',
    mode & 0o002 ? 'w' : '-',
    mode & 0o001 ? (mode & 0o1000 ? 't' : 'x') : mode & 0o1000 ? 'T' : '-'
  ]
  return type + bits.join('')
}

/** Parse `755` or `rwxr-xr-x` into a numeric mode. Returns null when invalid. */
export function parseMode(input: string): number | null {
  const trimmed = input.trim()
  if (/^[0-7]{3,4}$/.test(trimmed)) return parseInt(trimmed, 8)
  if (/^[-rwxsStT]{9}$/.test(trimmed)) {
    let mode = 0
    const bitFor = (ch: string, read: number, write: number, exec: number): number => {
      if (ch === 'r') return read
      if (ch === 'w') return write
      if (ch === 'x' || ch === 's' || ch === 't') return exec
      return 0
    }
    for (let i = 0; i < 9; i++) {
      const ch = trimmed[i]
      const group = Math.floor(i / 3)
      const shift = (2 - group) * 3
      if (i % 3 === 0) mode |= bitFor(ch, 4 << shift, 0, 0)
      if (i % 3 === 1) mode |= bitFor(ch, 0, 2 << shift, 0)
      if (i % 3 === 2) mode |= bitFor(ch, 0, 0, 1 << shift)
    }
    if (trimmed[2] === 's' || trimmed[2] === 'S') mode |= 0o4000
    if (trimmed[5] === 's' || trimmed[5] === 'S') mode |= 0o2000
    if (trimmed[8] === 't' || trimmed[8] === 'T') mode |= 0o1000
    return mode
  }
  return null
}
