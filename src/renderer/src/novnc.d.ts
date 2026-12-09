/**
 * noVNC 1.7 ships as plain ESM with no bundled type declarations, so this
 * describes the subset of the RFB API the app uses. It follows
 * node_modules/@novnc/novnc/docs/API.md.
 */
declare module '@novnc/novnc' {
  export interface RFBCredentials {
    username?: string
    password?: string
    target?: string
  }

  export interface RFBOptions {
    shared?: boolean
    credentials?: RFBCredentials
    repeaterID?: string
    wsProtocols?: string[]
  }

  export interface RFBCapabilities {
    power?: boolean
  }

  export default class RFB extends EventTarget {
    constructor(
      target: HTMLElement,
      urlOrChannel: string | WebSocket | RTCDataChannel,
      options?: RFBOptions
    )

    background: string
    readonly capabilities: RFBCapabilities
    readonly clippingViewport: boolean
    clipViewport: boolean
    compressionLevel: number
    dragViewport: boolean
    focusOnClick: boolean
    qualityLevel: number
    resizeSession: boolean
    scaleViewport: boolean
    viewOnly: boolean

    approveServer(): void
    blur(): void
    clipboardPasteFrom(text: string): void
    disconnect(): void
    focus(options?: FocusOptions): void
    getImageData(): ImageData
    machineReboot(): void
    machineReset(): void
    machineShutdown(): void
    sendCredentials(credentials: RFBCredentials): void
    sendCtrlAltDel(): void
    sendKey(keysym: number, code: string | null, down?: boolean): void
    toBlob(callback: (blob: Blob) => void, type?: string, quality?: number): void
    toDataURL(type?: string, quality?: number): string
  }
}
