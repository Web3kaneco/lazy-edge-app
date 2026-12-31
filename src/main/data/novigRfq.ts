// Novig's combo request socket (docs.novig.com/api/rfq/socket, read
// 2026-12-21), for the maker. A requester asks for a parlay; every maker has
// 3 seconds to quote a price (the chance the parlay wins: $0.45 a $1 payout)
// and the most stake it will cover; the lowest price wins; the winner then
// has 1 second to confirm, and silence rejects. A basic maker that confirms
// under 99% of its last looks in a day is locked out for 5 minutes.
//
// The socket is GET /rfq/v3/ws on the REST host, signed like any route with
// the subaccount's trading key; Novig pings every 15 seconds and replays
// nothing after a drop, so fills are read back from its executions list.
import WebSocket from 'ws'

export interface NovigRfq { id: string; outcomeIds: string[]; expiresTs: number; minWager: number; at: number }
export type NovigRfqEvent =
  | { t: 'open' }
  | { t: 'close'; code: number; reason: string }
  | { t: 'error'; text: string }
  | { t: 'rfq'; rfq: NovigRfq }
  | { t: 'closed'; rfqId: string }
  | { t: 'quoted'; rfqId: string; quoteId: string }
  | { t: 'accepted'; rfqId: string; quoteId: string; wager: number; price: number }
  | { t: 'executed'; rfqId: string; quoteId: string | null; wager: number; price: number; at: number }
  | { t: 'unfilled'; rfqId: string; reason: string }
  | { t: 'dropped'; rfqId: string; reason: string }
  | { t: 'reply'; nonce: number; ok: boolean; text: string }

const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN)
const str = (v: unknown): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v))

// One message from the socket as an event, or null for anything else.
export function readNovigRfqMessage(m: any, now = Date.now()): NovigRfqEvent | null {
  if (!m || typeof m !== 'object') return null
  switch (m.type) {
    case 'rfq_created': {
      const ids = Array.isArray(m.outcomeIds) ? m.outcomeIds.map(str).filter(Boolean) : []
      const id = str(m.rfqId)
      if (!id || !ids.length) return null
      return { t: 'rfq', rfq: { id, outcomeIds: ids, expiresTs: Number.isFinite(num(m.expiresTs)) ? num(m.expiresTs) : now + 3000, minWager: Number.isFinite(num(m.minWager)) ? num(m.minWager) : 10, at: Number.isFinite(num(m.ts)) ? num(m.ts) : now } }
    }
    case 'rfq_closed': return { t: 'closed', rfqId: str(m.rfqId) }
    case 'quote_created': return { t: 'quoted', rfqId: str(m.rfqId), quoteId: str(m.quoteId) }
    case 'quote_accepted': return { t: 'accepted', rfqId: str(m.rfqId), quoteId: str(m.quoteId), wager: num(m.wager), price: num(m.price) }
    case 'quote_executed': return { t: 'executed', rfqId: str(m.rfqId), quoteId: m.quoteId ? str(m.quoteId) : null, wager: num(m.wager), price: num(m.price), at: Number.isFinite(num(m.executedTs)) ? num(m.executedTs) : now }
    case 'quote_unfilled': return { t: 'unfilled', rfqId: str(m.rfqId), reason: str(m.reason) }
    case 'quote_dropped': return { t: 'dropped', rfqId: str(m.rfqId), reason: str(m.reason) }
  }
  // Answers to our own messages, matched by nonce: an ack names what it did,
  // an error carries a code.
  if (typeof m.nonce === 'number') {
    if (m.error) return { t: 'reply', nonce: m.nonce, ok: false, text: str(m.error.code ?? m.error.message ?? m.error) || 'error' }
    const what = Object.keys(m).find((k) => k !== 'nonce')
    return { t: 'reply', nonce: m.nonce, ok: what !== 'superseded', text: what ?? 'ok' }
  }
  return null
}

const QUIET_MS = 45_000

export class NovigRfqSocket {
  private ws: WebSocket | null = null
  private wanted = false
  private nonce = 1
  private retryMs = 2000
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private watch: ReturnType<typeof setInterval> | null = null
  private heardAt = 0
  private open = false
  problem: string | null = null

  constructor(private readonly conn: () => { url: string; headers: Record<string, string> }, private readonly emit: (e: NovigRfqEvent) => void) {}

  connected(): boolean { return this.open }

  start(): void {
    if (this.wanted) return
    this.wanted = true
    this.connect()
    // Novig pings every 15 seconds: no message and no ping for 45 is a dead
    // socket, dropped and opened again.
    this.watch ??= setInterval(() => { if (this.open && Date.now() - this.heardAt > QUIET_MS) { this.problem = "Novig's combo request socket went quiet; reconnecting."; this.ws?.terminate() } }, 15_000)
  }

  stop(): void {
    this.wanted = false
    if (this.retryTimer) clearTimeout(this.retryTimer)
    if (this.watch) clearInterval(this.watch)
    this.retryTimer = null
    this.watch = null
    const ws = this.ws
    this.ws = null
    this.open = false
    ws?.removeAllListeners('close')
    ws?.close()
  }

  private connect(): void {
    if (!this.wanted) return
    let c: { url: string; headers: Record<string, string> }
    try { c = this.conn() } catch (err) { this.problem = (err as Error).message; this.retry(); return }
    const ws = new WebSocket(c.url, { headers: c.headers, handshakeTimeout: 10_000, perMessageDeflate: false })
    this.ws = ws
    ws.on('open', () => {
      this.open = true
      this.heardAt = Date.now()
      this.problem = null
      this.send({ subscribe: ['rfq', 'quotes'] })
      this.emit({ t: 'open' })
    })
    ws.on('ping', () => { this.heardAt = Date.now() })
    ws.on('message', (data: Buffer) => {
      this.heardAt = Date.now()
      let m: unknown
      try { m = JSON.parse(data.toString()) } catch { return }
      const e = readNovigRfqMessage(m)
      if (!e) return
      // The wait before a retry goes back to two seconds once Novig answers.
      if (e.t === 'reply' && e.ok) this.retryMs = 2000
      this.emit(e)
    })
    ws.on('error', (err) => { this.problem = `Novig combo requests: ${err.message}`.slice(0, 200); this.emit({ t: 'error', text: this.problem }) })
    ws.on('close', (code, reason) => {
      if (this.ws !== ws) return
      this.ws = null
      this.open = false
      const why = String(reason ?? '')
      if (why) this.problem = `Novig closed the combo request socket (${code} ${why}).`
      this.emit({ t: 'close', code, reason: why })
      this.retry()
    })
  }

  private retry(): void {
    if (!this.wanted) return
    if (this.retryTimer) clearTimeout(this.retryTimer)
    const ms = this.retryMs
    this.retryMs = Math.min(60_000, this.retryMs * 2)
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect() }, ms)
  }

  private send(body: Record<string, unknown>): number {
    const nonce = this.nonce++
    if (!this.ws || !this.open) throw new Error('the Novig combo request socket is not connected')
    this.ws.send(JSON.stringify({ nonce, ...body }))
    return nonce
  }

  // Prices and stakes go as decimal strings, as Novig's examples show them.
  quote(rfqId: string, price: number, maxWager: number, clientId: string): number {
    return this.send({ quote: { rfqId, price: price.toFixed(3), maxWager: maxWager.toFixed(2), clientId } })
  }
  decline(rfqId: string): number { return this.send({ decline: { rfqId } }) }
  confirm(rfqId: string, quoteId: string, confirmed: boolean): number { return this.send({ confirm: { rfqId, quoteId, confirmed } }) }
}
