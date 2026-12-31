// The Kalshi websocket itself (2026-12-08): read on a thread of its own
// (data/kalshiWorker.ts) so a busy app never falls behind it, with only NFL
// and NBA prices parsed, and a channel Kalshi drops picked up again at once.
//
// Kalshi drops a subscription whose outbound buffer fills ("Subscription
// buffer overflow", code 25: it sends the error with that subscription's sid,
// then `unsubscribed`); the other subscriptions keep running. Its advice is to
// read the socket continuously and keep slow work off the reading path, which
// is what this does.
import WebSocket from 'ws'

export interface StreamRfq { id: string; creatorId: string; market: string; contracts: number | null; targetUsd: number | null; createdAt: number; allowedMisses: number; legs: { contract: string; side: 'yes' | 'no' }[] }
export interface StreamAccept { quoteId: string; rfqId: string; side: 'yes' | 'no' | null }
// bidSize last (2026-12-24): the size at the NO ask of an under, which the
// stream did not keep before.
export type TopRow = [ticker: string, bidC: number | null, askC: number | null, askSize: number | null, at: number, bidSize: number | null]
export type WireChannel = 'ticker' | 'communications'
export type WireEvent =
  | { t: 'open' }
  | { t: 'close'; code: number; reason: string }
  | { t: 'error'; text: string }
  | { t: 'dropped'; channel: WireChannel; text: string }
  | { t: 'resubscribed'; channel: WireChannel }
  | { t: 'tops'; at: number; rows: TopRow[] }
  | { t: 'alive'; at: number }
  | { t: 'rfq'; rfq: StreamRfq }
  | { t: 'accept'; a: StreamAccept }

const CHANNELS: WireChannel[] = ['ticker', 'communications']
const FLUSH_MS = 100
const SPORTS = [Buffer.from('"market_ticker":"KXNFL'), Buffer.from('"market_ticker":"KXNBA')]
const TICKER_TYPE = Buffer.from('"type":"ticker"')

const cents = (v: unknown): number | null => {
  const n = Number(v)
  return v === undefined || v === null || v === '' || !Number.isFinite(n) ? null : Math.round(n * 10000) / 100
}

export function readRfq(r: any): StreamRfq {
  return {
    id: String(r.id ?? ''), creatorId: String(r.creator_id ?? ''), market: String(r.market_ticker ?? ''),
    contracts: Number(r.contracts_fp) > 0 ? Number(r.contracts_fp) : null, targetUsd: Number(r.target_cost_dollars) > 0 ? Number(r.target_cost_dollars) : null,
    createdAt: Date.parse(String(r.created_ts ?? '')) || Date.now(), allowedMisses: Number(r.allowed_leg_misses ?? 0) || 0,
    legs: (Array.isArray(r.mve_selected_legs) ? r.mve_selected_legs : []).flatMap((l: any) => {
      const side = String(l?.side ?? '').toLowerCase()
      return l?.market_ticker && (side === 'yes' || side === 'no') ? [{ contract: String(l.market_ticker), side: side as 'yes' | 'no' }] : []
    })
  }
}

export class KalshiWire {
  private ws: WebSocket | null = null
  private nextId = 1
  private sids = new Map<number, WireChannel>()
  private asked = new Map<number, WireChannel>()
  private resubscribing = new Set<WireChannel>()
  private rows: TopRow[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private lastAt = 0

  constructor(private readonly emit: (e: WireEvent) => void) {}

  open(url: string, headers: Record<string, string>): void {
    this.close()
    // No compression: unpacking every frame of every market's price cost more
    // processor than the bandwidth it saved (2026-12-09, about two thirds of
    // a core with nothing trading).
    const ws = new WebSocket(url, { headers, handshakeTimeout: 10_000, perMessageDeflate: false })
    this.ws = ws
    ws.on('open', () => {
      this.emit({ t: 'open' })
      for (const c of CHANNELS) this.subscribe(c)
    })
    ws.on('message', (data: Buffer) => this.read(data))
    ws.on('error', (err) => this.emit({ t: 'error', text: `${url}: ${err.message}`.slice(0, 200) }))
    ws.on('close', (code, reason) => {
      if (this.ws !== ws) return
      this.ws = null
      this.stopFlush()
      this.emit({ t: 'close', code, reason: String(reason ?? '') })
    })
    this.timer = setInterval(() => this.flush(), FLUSH_MS)
  }

  close(): void {
    const ws = this.ws
    this.ws = null
    this.stopFlush()
    this.sids.clear()
    this.asked.clear()
    this.resubscribing.clear()
    ws?.removeAllListeners('close')
    ws?.close()
  }

  private stopFlush(): void { if (this.timer) clearInterval(this.timer); this.timer = null; this.rows = [] }

  private subscribe(channel: WireChannel): void {
    const id = this.nextId++
    this.asked.set(id, channel)
    this.ws?.send(JSON.stringify({ id, cmd: 'subscribe', params: { channels: [channel] } }))
  }

  // A channel Kalshi dropped, asked for again once, a moment later.
  private tries = new Map<WireChannel, number[]>()
  private resubscribe(channel: WireChannel, text: string): void {
    if (this.resubscribing.has(channel)) return
    // Five drops in ten minutes is no passing hiccup: said once, not retried.
    const recent = (this.tries.get(channel) ?? []).filter((t) => Date.now() - t < 600_000)
    if (recent.length >= 5) {
      // Without live prices the socket is no use to the bots (12-21: prices
      // stopped at 8:19 AM and nothing reconnected, so every price that night
      // was read over the web and cycles ran 18 to 29s). The whole connection
      // is dropped instead, and the stream reconnects after its wait.
      this.emit({ t: 'error', text: `Kalshi keeps dropping the ${channel} feed (${text}); reconnecting.` })
      if (channel === 'ticker') this.ws?.terminate()
      return
    }
    this.tries.set(channel, [...recent, Date.now()])
    this.resubscribing.add(channel)
    this.emit({ t: 'dropped', channel, text })
    setTimeout(() => { if (this.ws) this.subscribe(channel) }, 500)
  }

  private flush(): void {
    const now = Date.now()
    if (this.rows.length) { this.emit({ t: 'tops', at: this.lastAt || now, rows: this.rows }); this.rows = [] }
    else if (this.lastAt && now - this.lastAt < 2000) this.emit({ t: 'alive', at: this.lastAt })
  }

  private read(data: Buffer): void {
    this.lastAt = Date.now()
    // Most messages are prices for markets the app never reads: passed over
    // unparsed.
    if (data.indexOf(TICKER_TYPE) >= 0 && !SPORTS.some((s) => data.indexOf(s) >= 0)) return
    let m: any
    try { m = JSON.parse(data.toString()) } catch { return }
    const type = m?.type
    if (type === 'ticker' && m.msg) {
      const t = String(m.msg.market_ticker ?? '')
      if (!/^KX(NFL|NBA)/.test(t)) return
      this.rows.push([t, cents(m.msg.yes_bid_dollars), cents(m.msg.yes_ask_dollars), m.msg.yes_ask_size_fp === undefined ? null : Number(m.msg.yes_ask_size_fp), Number(m.msg.ts_ms) || Date.now(), m.msg.yes_bid_size_fp === undefined ? null : Number(m.msg.yes_bid_size_fp)])
      return
    }
    if (type === 'rfq_created' && m.msg) { const rfq = readRfq(m.msg); if (rfq.id && rfq.market) this.emit({ t: 'rfq', rfq }); return }
    if (type === 'quote_accepted' && m.msg) {
      const side = m.msg.accepted_side === 'yes' || m.msg.accepted_side === 'no' ? m.msg.accepted_side : null
      this.emit({ t: 'accept', a: { quoteId: String(m.msg.quote_id ?? ''), rfqId: String(m.msg.rfq_id ?? ''), side } })
      return
    }
    if (type === 'subscribed' && m.msg) {
      const channel = (CHANNELS as string[]).includes(m.msg.channel) ? (m.msg.channel as WireChannel) : this.asked.get(Number(m.id))
      if (channel && typeof m.msg.sid === 'number') {
        this.sids.set(m.msg.sid, channel)
        if (this.resubscribing.delete(channel)) this.emit({ t: 'resubscribed', channel })
      }
      return
    }
    if (type === 'unsubscribed') {
      const sid = Number(m.sid ?? m.msg?.sid)
      const channel = this.sids.get(sid)
      if (channel) { this.sids.delete(sid); this.resubscribe(channel, 'Kalshi ended the subscription') }
      return
    }
    if (type === 'error') {
      const code = Number(m.msg?.code)
      const text = String(m.msg?.msg ?? 'error')
      const sid = Number(m.sid ?? m.msg?.sid)
      const channel = this.sids.get(sid) ?? this.asked.get(Number(m.id))
      if (channel) { this.sids.delete(sid); this.resubscribe(channel, `${text} (code ${code})`) }
      else this.emit({ t: 'error', text: `Kalshi: ${text}${Number.isFinite(code) ? ` (code ${code})` : ''}` })
    }
  }
}
