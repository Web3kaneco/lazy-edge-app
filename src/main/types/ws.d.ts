// The small part of the `ws` package the Kalshi price stream uses
// (data/kalshiStream.ts); the package ships no types of its own.
declare module 'ws' {
  import { EventEmitter } from 'node:events'
  class WebSocket extends EventEmitter {
    static readonly OPEN: 1
    readonly readyState: number
    constructor(url: string, options?: { headers?: Record<string, string>; handshakeTimeout?: number; perMessageDeflate?: boolean })
    send(data: string): void
    close(): void
    terminate(): void
    on(event: 'open', fn: () => void): this
    on(event: 'ping', fn: () => void): this
    on(event: 'message', fn: (data: Buffer) => void): this
    on(event: 'error', fn: (err: Error) => void): this
    on(event: 'close', fn: (code: number, reason: Buffer) => void): this
    removeAllListeners(event?: string): this
  }
  export default WebSocket
}
