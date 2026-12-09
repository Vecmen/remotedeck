import { safeStorage } from 'electron'
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'fs'
import { dirname } from 'path'
import { VAULT_FILE } from './paths'
import type { ConnectionSecrets, SecretFlags } from '@shared/types'

type SecretKind = keyof ConnectionSecrets

/**
 * Credential vault.
 *
 * All secrets live in a single blob encrypted with Electron's safeStorage,
 * which on Windows is DPAPI scoped to the logged-in user account. The blob is
 * only ever decrypted in the main process; the renderer can set and clear
 * secrets but can never read them back.
 *
 * If OS-level encryption is unavailable we refuse to persist rather than
 * silently writing passwords in cleartext.
 */
class Vault {
  private secrets: Record<string, string> | null = null

  get encryptionAvailable(): boolean {
    return safeStorage.isEncryptionAvailable()
  }

  private key(connectionId: string, kind: SecretKind): string {
    return `${connectionId}:${kind}`
  }

  private load(): Record<string, string> {
    const cached = this.secrets
    if (cached !== null) return cached

    const file = VAULT_FILE()
    let loaded: Record<string, string> = {}

    if (existsSync(file)) {
      try {
        const blob = readFileSync(file)
        const parsed: unknown = JSON.parse(safeStorage.decryptString(blob))
        if (typeof parsed === 'object' && parsed !== null) {
          loaded = parsed as Record<string, string>
        }
      } catch (err) {
        // Most often this means the vault was written by a different Windows
        // user account or after a credential reset. Keep the file for forensics.
        console.error('[vault] could not decrypt vault, starting empty:', err)
        try {
          renameSync(file, `${file}.unreadable-${Date.now()}`)
        } catch {
          /* ignore */
        }
      }
    }

    this.secrets = loaded
    return loaded
  }

  private persist(): void {
    if (!this.encryptionAvailable) {
      throw new Error(
        'OS credential encryption is unavailable, so secrets cannot be saved. ' +
          'Use SSH agent or key authentication instead.'
      )
    }
    const file = VAULT_FILE()
    mkdirSync(dirname(file), { recursive: true })
    const blob = safeStorage.encryptString(JSON.stringify(this.load()))
    const tmp = `${file}.tmp`
    writeFileSync(tmp, blob)
    renameSync(tmp, file)
  }

  set(connectionId: string, kind: SecretKind, value: string): void {
    const store = this.load()
    if (value === '') delete store[this.key(connectionId, kind)]
    else store[this.key(connectionId, kind)] = value
    this.persist()
  }

  /** Main-process only. Never expose this through IPC. */
  get(connectionId: string, kind: SecretKind): string | undefined {
    return this.load()[this.key(connectionId, kind)]
  }

  getAll(connectionId: string): ConnectionSecrets {
    return {
      vncPassword: this.get(connectionId, 'vncPassword'),
      sshPassword: this.get(connectionId, 'sshPassword'),
      sshPassphrase: this.get(connectionId, 'sshPassphrase')
    }
  }

  flags(connectionId: string): SecretFlags {
    return {
      vncPassword: this.get(connectionId, 'vncPassword') !== undefined,
      sshPassword: this.get(connectionId, 'sshPassword') !== undefined,
      sshPassphrase: this.get(connectionId, 'sshPassphrase') !== undefined
    }
  }

  clear(connectionId: string, kind?: SecretKind): void {
    const store = this.load()
    if (kind) {
      delete store[this.key(connectionId, kind)]
    } else {
      for (const k of Object.keys(store)) {
        if (k.startsWith(`${connectionId}:`)) delete store[k]
      }
    }
    this.persist()
  }
}

export const vault = new Vault()
