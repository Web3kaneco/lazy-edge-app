// Kalshi's live prices for every NFL and NBA market, over Kalshi's own
// websocket `ticker` channel (2026-12-08, for the speed lane), and combo
// requests and takes over its `communications` channel (for the maker).
// Kalshi flushes prices about once a second with each market that changed, so
// a top here is a second fresh at most. A short history per market lets the
// lag tracker see when a price moved.
//
// The socket is read on a thread of its own (kalshiWorker.ts, kalshiWire.ts),
// so the app's own work never makes it fall behind; if that thread cannot
// start, the same reader runs here instead.
import { Worker } from 'node:worker_threads'
import createWorker from './kalshiWorker?nodeWorker'
import type { KalshiVenue } from '../venues/kalshi'
import { KalshiWire, type StreamAccept, type StreamRfq, type WireChannel, type WireEvent } from './kalshiWire'

export type { StreamAccept, StreamRfq } from './kalshiWire'
// bidSize is the size at the yes bid, so the size at the NO ask (2026-12-24).
export interface Top { bidC: number | null; askC: number | null; askSize: number | null; bidSize?: number | null; at: number }
const HISTORY_MS = 120_000
const WATCH_MS = 15_000
export const QUIET_RECONNECT_MS = 60_000
const CHANNEL_WORDS: Record<WireChannel, string> = { ticker: 'live prices', communications: 'combo requests' }
const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

interface Transport { open(url: string, headers: Record<string, string>): void; close(): void }

export class KalshiStream {
  private transport: Transport | null = null
  private isOpen = false
  private tops = new Map<string, Top>()
  private hist = new Map<string, Top[]>()
  private wanted = false
  private urlAt = 0
  private retryMs = 2000
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  connectedAt: number | null = null
  lastMessageAt: number | null = null
  // A problem still standing, and a note on one Kalshi caused and the app
  // already got past.
  problem: string | null = null
  notice: string | null = null
  threaded = false

  private rfqFns = new Set<(r: StreamRfq) => void>()
  private acceptFns = new Set<(a: StreamAccept) => void>()
  rfqsAt: number | null = null

  constructor(private readonly kalshi: () => KalshiVenue) {}

  onRfq(fn: (r: StreamRfq) => void): () => void { this.rfqFns.add(fn); return () => this.rfqFns.delete(fn) }
  onAccept(fn: (a: StreamAccept) => void): () => void { this.acceptFns.add(fn); return () => this.acceptFns.delete(fn) }
  // Whether combo requests are arriving live (one in the last minute).
  rfqsLive(): boolean { return this.connected() && this.rfqsAt !== null && Date.now() - this.rfqsAt < 60_000 }

  start(): void {
    if (this.wanted) return
    this.wanted = true
    this.transport ??= this.makeTransport()
    this.connect()
    this.watchdog ??= setInterval(() => this.checkQuiet(), WATCH_MS)
  }

  // An open socket that has gone silent is dropped and opened again (12-21:
  // prices stopped at 8:19 AM with nothing to reconnect, and every price that
  // night was read over the web, cycles 18 to 29s instead of about 2s).
  // Kalshi's price channel carries every market on the exchange, so a minute
  // with no message at all is a dead connection, not a quiet market.
  private watchdog: ReturnType<typeof setInterval> | null = null
  checkQuiet(now = Date.now()): boolean {
    if (!this.wanted || !this.isOpen || !this.transport) return false
    const heard = Math.max(this.lastMessageAt ?? 0, this.connectedAt ?? 0)
    if (now - heard <= QUIET_RECONNECT_MS) return false
    this.problem = `No prices from Kalshi for ${Math.round((now - heard) / 1000)}s at ${clock(now)}; reconnecting.`
    this.transport.close()
    this.isOpen = false
    this.connectedAt = null
    this.tops.clear()
    this.retry()
    return true
  }

  stop(): void {
    this.wanted = false
    if (this.watchdog) clearInterval(this.watchdog)
    this.watchdog = null
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.transport?.close()
    this.isOpen = false
    this.connectedAt = null
  }

  connected(): boolean { return this.isOpen }

  // A market's top of book, only while the connection is up: Kalshi sends a
  // market on every change, so a connected top is never more than about a
  // second behind; a disconnected one is not offered at all.
  top(ticker: string): Top | null { return this.connected() ? this.tops.get(ticker) ?? null : null }
  history(ticker: string): Top[] { return this.hist.get(ticker) ?? [] }

  // A top read over the web, kept as the market's top until Kalshi sends a
  // change (2026-12-17). Kalshi sends a market only when it changes, so a quiet
  // rung had no top here and was read over the web again every cycle: about
  // 530 reads a cycle on 12-16, the engine stuck 2 to 3 minutes a cycle from
  // 8 to 9:30 PM. Kept only while connected, only for the NFL and NBA markets
  // the socket carries, and never over a top Kalshi sent after the read began.
  seed(ticker: string, top: Omit<Top, 'at'>, readStartedAt: number): void {
    if (!this.connected() || !/^KX(NFL|NBA)/.test(ticker)) return
    const cur = this.tops.get(ticker)
    if (cur && cur.at >= readStartedAt) return
    this.tops.set(ticker, { ...top, at: readStartedAt })
  }
  // Every market Kalshi has sent with this prefix, for a player's rungs.
  withPrefix(prefix: string): string[] {
    const out: string[] = []
    for (const k of this.tops.keys()) if (k.startsWith(prefix)) out.push(k)
    return out
  }

  // The reader on its own thread, or here when a thread cannot start.
  private makeTransport(): Transport {
    try {
      const w: Worker = createWorker({})
      w.on('message', (e: WireEvent) => this.on(e))
      w.on('error', (err) => {
        // The thread failed: the same reader runs here from now on.
        this.problem = `The price reader's thread stopped (${err.message.slice(0, 80)}); reading on the main thread instead.`
        this.threaded = false
        this.transport = this.inline()
        this.isOpen = false
        if (this.wanted) this.retry()
      })
      this.threaded = true
      return { open: (url, headers) => w.postMessage({ cmd: 'open', url, headers }), close: () => w.postMessage({ cmd: 'close' }) }
    } catch {
      this.threaded = false
      return this.inline()
    }
  }
  private inline(): Transport {
    const wire = new KalshiWire((e) => this.on(e))
    return { open: (url, headers) => wire.open(url, headers), close: () => wire.close() }
  }

  private connect(): void {
    if (!this.wanted || !this.transport) return
    let conn: ReturnType<KalshiVenue['wsConnection']>
    try { conn = this.kalshi().wsConnection() } catch (err) { this.problem = (err as Error).message; this.retry(); return }
    const url = conn.urls[this.urlAt % conn.urls.length]!
    this.transport.open(url, conn.headers)
  }

  private retry(): void {
    if (!this.wanted) return
    if (this.retryTimer) clearTimeout(this.retryTimer)
    const ms = this.retryMs
    this.retryMs = Math.min(60_000, this.retryMs * 2)
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect() }, ms)
  }

  private on(e: WireEvent): void {
    switch (e.t) {
      case 'open':
        this.isOpen = true
        this.connectedAt = Date.now()
        this.problem = null
        // The wait before the next try goes back to two seconds only once
        // prices arrive ('tops'): a socket that opens and is dropped again
        // keeps backing off toward a minute instead of looping every 2s.
        return
      case 'close':
        this.isOpen = false
        this.connectedAt = null
        // Prices kept from before a drop could be stale by any amount: gone,
        // so every reader falls back to a fresh read until Kalshi sends new ones.
        this.tops.clear()
        // A host that never opened is tried the other way next time.
        if (!this.lastMessageAt || Date.now() - this.lastMessageAt > 60_000) this.urlAt++
        this.retry()
        return
      case 'error':
        this.problem = e.text
        return
      case 'dropped':
        // Kalshi stopped one channel; the reader asks for it again at once.
        this.notice = `Kalshi dropped the ${CHANNEL_WORDS[e.channel]} feed at ${clock(Date.now())} (${e.text}); picking it up again.`
        if (e.channel === 'ticker') this.tops.clear()
        return
      case 'resubscribed':
        this.notice = `Kalshi dropped the ${CHANNEL_WORDS[e.channel]} feed at ${clock(Date.now())}; it was picked up again a moment later.`
        return
      case 'alive':
        this.lastMessageAt = e.at
        return
      case 'tops':
        this.lastMessageAt = e.at
        this.retryMs = 2000
        for (const [t, bidC, askC, askSize, at, bidSize] of e.rows) {
          const top: Top = { bidC, askC, askSize, bidSize: bidSize ?? null, at }
          this.tops.set(t, top)
          const h = this.hist.get(t) ?? []
          h.push(top)
          while (h.length && top.at - h[0]!.at > HISTORY_MS) h.shift()
          this.hist.set(t, h)
        }
        return
      case 'rfq':
        this.rfqsAt = Date.now()
        for (const fn of this.rfqFns) fn(e.rfq)
        return
      case 'accept':
        for (const fn of this.acceptFns) fn(e.a)
    }
  }
}
