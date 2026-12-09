import type { RemoteDeckApi } from '@shared/api'

declare global {
  interface Window {
    /** Exposed by src/preload/index.ts via contextBridge. */
    rd: RemoteDeckApi
  }
}

export {}
