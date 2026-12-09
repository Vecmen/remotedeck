import { randomUUID } from 'crypto'
import { JsonFile } from './jsonFile'
import { CONNECTIONS_FILE } from './paths'
import { vault } from './vault'
import type { Connection, NewConnection, RemoteOs } from '@shared/types'

interface ConnectionsDoc {
  version: 1
  connections: Connection[]
}

/** Fill in any field a hand-edited or older file might be missing. */
function normalize(raw: Partial<Connection>): Connection {
  const now = Date.now()
  return {
    id: raw.id ?? randomUUID(),
    name: raw.name ?? 'Untitled',
    group: raw.group ?? '',
    host: raw.host ?? '',
    remoteOs: (raw.remoteOs ?? 'auto') as RemoteOs,
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    notes: raw.notes ?? '',
    favorite: raw.favorite ?? false,
    tailscaleNodeId: raw.tailscaleNodeId,
    vnc: {
      enabled: raw.vnc?.enabled ?? true,
      port: raw.vnc?.port ?? 5900,
      tunnelOverSsh: raw.vnc?.tunnelOverSsh ?? true,
      viewOnly: raw.vnc?.viewOnly ?? false,
      quality: raw.vnc?.quality ?? 6,
      compression: raw.vnc?.compression ?? 2,
      scaling: raw.vnc?.scaling ?? 'fit',
      resizeSession: raw.vnc?.resizeSession ?? false,
      shared: raw.vnc?.shared ?? true,
      username: raw.vnc?.username ?? ''
    },
    ssh: {
      enabled: raw.ssh?.enabled ?? true,
      port: raw.ssh?.port ?? 22,
      username: raw.ssh?.username ?? '',
      authMethod: raw.ssh?.authMethod ?? 'agent',
      privateKeyPath: raw.ssh?.privateKeyPath ?? '',
      keepaliveInterval: raw.ssh?.keepaliveInterval ?? 30,
      initialPath: raw.ssh?.initialPath ?? ''
    },
    // Recomputed from the vault on every read; never trusted from disk.
    secrets: { vncPassword: false, sshPassword: false, sshPassphrase: false },
    createdAt: raw.createdAt ?? now,
    updatedAt: raw.updatedAt ?? now,
    lastConnectedAt: raw.lastConnectedAt
  }
}

const file = new JsonFile<ConnectionsDoc>(
  CONNECTIONS_FILE,
  () => ({ version: 1, connections: [] }),
  (raw) => {
    const doc = raw as Partial<ConnectionsDoc>
    const list = Array.isArray(doc?.connections) ? doc.connections : []
    return { version: 1, connections: list.map(normalize) }
  }
)

/** Attach live vault flags so the UI can show "password saved" without reading it. */
function withSecretFlags(c: Connection): Connection {
  return { ...c, secrets: vault.flags(c.id) }
}

export const connectionStore = {
  list(): Connection[] {
    return file
      .read()
      .connections.map(withSecretFlags)
      .sort((a, b) => {
        if (a.favorite !== b.favorite) return a.favorite ? -1 : 1
        const ga = a.group.toLowerCase()
        const gb = b.group.toLowerCase()
        if (ga !== gb) return ga.localeCompare(gb)
        return a.name.localeCompare(b.name)
      })
  },

  get(id: string): Connection | undefined {
    const found = file.read().connections.find((c) => c.id === id)
    return found ? withSecretFlags(found) : undefined
  },

  /** Throws when the id is unknown, so callers get a clear IPC error. */
  require(id: string): Connection {
    const found = this.get(id)
    if (!found) throw new Error(`No saved connection with id ${id}`)
    return found
  },

  create(input: NewConnection): Connection {
    const now = Date.now()
    const created = normalize({ ...input, id: randomUUID(), createdAt: now, updatedAt: now })
    file.update((doc) => ({ ...doc, connections: [...doc.connections, created] }))
    return withSecretFlags(created)
  },

  update(id: string, patch: Partial<NewConnection>): Connection {
    let result: Connection | undefined
    file.update((doc) => ({
      ...doc,
      connections: doc.connections.map((c) => {
        if (c.id !== id) return c
        result = normalize({
          ...c,
          ...patch,
          vnc: { ...c.vnc, ...(patch.vnc ?? {}) },
          ssh: { ...c.ssh, ...(patch.ssh ?? {}) },
          id: c.id,
          createdAt: c.createdAt,
          updatedAt: Date.now()
        })
        return result
      })
    }))
    if (!result) throw new Error(`No saved connection with id ${id}`)
    return withSecretFlags(result)
  },

  delete(id: string): void {
    file.update((doc) => ({
      ...doc,
      connections: doc.connections.filter((c) => c.id !== id)
    }))
    try {
      vault.clear(id)
    } catch (err) {
      console.error('[connections] could not clear vault entries:', err)
    }
  },

  duplicate(id: string): Connection {
    const source = this.require(id)
    const now = Date.now()
    const copy = normalize({
      ...source,
      id: randomUUID(),
      name: `${source.name} (copy)`,
      favorite: false,
      createdAt: now,
      updatedAt: now,
      lastConnectedAt: undefined
    })
    file.update((doc) => ({ ...doc, connections: [...doc.connections, copy] }))
    return withSecretFlags(copy)
  },

  /** Record a successful connect so the UI can order by recency. */
  touch(id: string): void {
    file.update((doc) => ({
      ...doc,
      connections: doc.connections.map((c) =>
        c.id === id ? { ...c, lastConnectedAt: Date.now() } : c
      )
    }))
  },

  /** True when a Tailscale node has already been imported. */
  hasTailscaleNode(nodeId: string): boolean {
    return file.read().connections.some((c) => c.tailscaleNodeId === nodeId)
  }
}
