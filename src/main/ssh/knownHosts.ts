import { createHash } from 'crypto'
import { JsonFile } from '../store/jsonFile'
import { userDataPath } from '../store/paths'

interface KnownHostsDoc {
  version: 1
  /** "host:port" -> record */
  hosts: Record<string, { fingerprint: string; keyType: string; firstSeen: number }>
}

const file = new JsonFile<KnownHostsDoc>(
  () => userDataPath('known_hosts.json'),
  () => ({ version: 1, hosts: {} }),
  (raw) => {
    const doc = raw as Partial<KnownHostsDoc>
    return { version: 1, hosts: doc?.hosts ?? {} }
  }
)

export function fingerprintOf(key: Buffer): string {
  return 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '')
}

export type HostKeyVerdict =
  | { kind: 'trusted' }
  | { kind: 'new'; fingerprint: string }
  | { kind: 'changed'; expected: string; actual: string }

export const knownHosts = {
  key(host: string, port: number): string {
    return `${host}:${port}`
  },

  check(host: string, port: number, key: Buffer): HostKeyVerdict {
    const actual = fingerprintOf(key)
    const record = file.read().hosts[this.key(host, port)]
    if (!record) return { kind: 'new', fingerprint: actual }
    if (record.fingerprint !== actual) {
      return { kind: 'changed', expected: record.fingerprint, actual }
    }
    return { kind: 'trusted' }
  },

  trust(host: string, port: number, key: Buffer, keyType: string): string {
    const fingerprint = fingerprintOf(key)
    file.update((doc) => ({
      ...doc,
      hosts: {
        ...doc.hosts,
        [this.key(host, port)]: { fingerprint, keyType, firstSeen: Date.now() }
      }
    }))
    return fingerprint
  },

  forget(host: string, port: number): void {
    file.update((doc) => {
      const hosts = { ...doc.hosts }
      delete hosts[this.key(host, port)]
      return { ...doc, hosts }
    })
  },

  get(host: string, port: number) {
    return file.read().hosts[this.key(host, port)]
  }
}
