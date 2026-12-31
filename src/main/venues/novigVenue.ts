// Novig as a venue bots trade on (built for
// the night of 2 December 2026). What it does and does not do:
//
//  - A contract is a Novig outcome id, the side we buy, taken from the API's
//    /v1/nba/novig/props row at the same game, player, stat and line as the
//    Kalshi prop, or from /v1/nba/novig and /v1/nfl/novig for the same game
//    line (data/novigLines.ts). The signal's side only says which Kalshi side
//    it pays with; an order always buys that outcome. The ticket keeps the
//    Kalshi twin (Ticket.market) for the position guards.
//  - Units: the engine counts contracts paying $1 at a price in cents; a Novig
//    contract pays 1 cent. One engine contract is 100 Novig contracts at the
//    same probability price.
//  - Entries are immediate or cancel at the limit, never left resting, so a
//    price that moved is simply not filled.
//  - No sells yet: a Novig position is held to settlement.
//  - Signed with the bots' trading key (made on Settings, Keys); the money in
//    play is only what sits in that subaccount.
import { createHash } from 'node:crypto'
import type { ContractSide } from '@shared/signal'
import { isNovigLocationError, NOVIG_PAUSE_MS } from '@shared/venues'
import type { VenuePosition } from '@shared/opentrades'
import { HttpError, requestJson } from '../data/http'
import type { TradeDecision, VenueState } from '../rules/gates'
import { vault } from '../store/vault'
import { NovigClient, novigHost, novigProblem, novigEnvironment } from './novig'
import { novigHeaders, novigKey } from './novigSign'
import type { OrderUpdate, PlaceResult, Quote, Venue } from './types'

// The NBA prop market types Novig lists, by our stat names.
// A parlay made on one of Novig's combo requests is kept as contract 'rfq:<id>'.
export const RFQ_PREFIX = 'rfq:'
export const NOVIG_PROP_TYPES ={ pts: 'POINTS', reb: 'REBOUNDS', ast: 'ASSISTS' } as const
// Every catalog the bots can buy from: NBA props, and NBA and NFL game lines
// (Novig's names, checked 2 December 2026; its moneyline is MONEY).
export const NOVIG_CATALOGS: { league: 'NBA' | 'NFL'; type: string }[] = [
  ...Object.values(NOVIG_PROP_TYPES).map((type) => ({ league: 'NBA' as const, type })),
  ...(['NBA', 'NFL'] as const).flatMap((league) => ['MONEY', 'SPREAD', 'TOTAL'].map((type) => ({ league, type })))
]
const CATALOG_TTL_MS = 10 * 60_000
// A market's book, read once for both its outcomes and kept two seconds; a
// read that has not answered in three seconds is given up, never retried
// (2026-12-18: about 60 Novig books were read one by one every cycle, 15s of
// each cycle, and a slow read could hold a cycle 45s on the default retries).
export const NOVIG_BOOK_TTL_MS = 2_000
export const NOVIG_BOOK_TIMEOUT_MS = 3_000

interface MarketInfo { marketId: string; outcomes: string[]; startsTs: number | null; pre: number | null; live: number | null }

const rate = (r: unknown): number | null => {
  const c = Number((r as { coefficient?: unknown } | null)?.coefficient)
  return r === null || r === undefined || !Number.isFinite(c) ? null : c
}

// A UUID shaped id from the order's own idempotency key, so the same decision
// always carries the same clientId and can be found again by it.
export function novigClientId(key: string): string {
  const h = createHash('sha256').update(key).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

// Novig's price grid (docs.novig.com/api/concepts/money): 0.001 steps up to
// 0.050 and from 0.950, 0.005 steps between. A limit is rounded down onto it,
// so it never pays more than the decision allowed.
export function novigPrice(limitC: number): string {
  const p = limitC / 100
  const step = p < 0.0505 || p > 0.9495 ? 0.001 : 0.005
  const down = Math.floor(p / step + 1e-9) * step
  return Math.min(Math.max(down, 0.001), 0.999).toFixed(3)
}

// Fills (GET /v3/portfolio/fills items) in engine units: contracts paying $1,
// the average price in cents, the fee in dollars.
export function novigTotals(fills: { qty?: unknown; cost?: unknown; fee?: unknown }[]): { contracts: number; avgC: number | null; feeUsd: number } {
  let qty = 0, cost = 0, fee = 0
  for (const f of fills) { qty += Number(f.qty) || 0; cost += Number(f.cost) || 0; fee += Number(f.fee) || 0 }
  return { contracts: qty / 100, avgC: qty > 0 ? Math.round((10_000 * cost / qty) * 100) / 100 : null, feeUsd: Math.round(fee * 100000) / 100000 }
}

// The ask and bid on one outcome from a market's book, which lists bids only:
// the ask on ours is 1 minus the best bid on the other outcome.
export function novigQuote(book: { orders?: Record<string, { price?: unknown; qty?: unknown }[]> }, outcomeId: string): Quote | null {
  const orders = book.orders ?? {}
  // Exactly our outcome and one other, or no quote: a book that does not list
  // ours could otherwise price us off the wrong outcome. No quote is stale,
  // so the route skips Novig rather than guess.
  if (!(outcomeId in orders) || Object.keys(orders).length !== 2) return null
  const other = Object.keys(orders).find((k) => k !== outcomeId)
  // The best bid and everything resting at it: Novig lists each order on its
  // own, several at one price.
  const top = (rows: { price?: unknown; qty?: unknown }[] | undefined): [number, number] | null => {
    const r = (rows ?? []).map((x) => [Number(x.price), Number(x.qty)] as [number, number]).filter(([p, q]) => p > 0 && p < 1 && q > 0)
    if (!r.length) return null
    const best = Math.max(...r.map(([p]) => p))
    return [best, r.filter(([p]) => Math.abs(p - best) < 1e-9).reduce((s, [, q]) => s + q, 0)]
  }
  const mine = top(orders[outcomeId])
  const theirs = other ? top(orders[other]) : null
  return {
    ask: theirs ? Math.round((1 - theirs[0]) * 1000) / 1000 : null,
    askSize: theirs ? theirs[1] / 100 : null,
    bid: mine ? mine[0] : null,
    priceAgeS: 0
  }
}

export class NovigVenue implements Venue {
  readonly id = 'novig' as const
  private markets = new Map<string, MarketInfo>() // outcome id -> its market
  private loadedAt = new Map<string, number>() // league:type -> when read
  private loading = new Map<string, Promise<void>>() // league:type -> the read in flight
  private balance: { usd: number | null; equity: number | null; at: number } | null = null
  // Live orders skip Novig until then, after it refused one for the device's
  // location. Kept in memory: a restart lets one order through to find out.
  private pause: { until: number; why: string } | null = null

  constructor(private readonly client: NovigClient) {}

  paused(now = Date.now()): { until: number; why: string } | null {
    return this.pause && now < this.pause.until ? this.pause : null
  }

  resume(): void {
    this.pause = null
  }

  configured(): boolean {
    return Boolean(vault.get('novig.tradingKeyId') && vault.get('novig.tradingKeyPem'))
  }

  private trading<T>(method: string, path: string, query: Record<string, string | number | undefined> = {}, body?: unknown): Promise<T> {
    return this.client.authed<T>(method, path, query, body, 'trading')
  }

  // Which market an outcome is in, from the catalogs the bots buy from, each
  // read at most once every ten minutes. Null when Novig does not list it.
  private async marketOf(outcomeId: string): Promise<MarketInfo | null> {
    const hit = this.markets.get(outcomeId)
    if (hit) return hit
    for (const { league, type } of NOVIG_CATALOGS) {
      const key = `${league}:${type}`
      const at = this.loadedAt.get(key)
      if (at && Date.now() - at < CATALOG_TTL_MS) continue
      // Quotes are read several at once; they share one read of a catalog, so
      // a cold start cannot send Novig the same pages many times over.
      let run = this.loading.get(key)
      if (!run) {
        run = this.loadCatalog(league, type).finally(() => this.loading.delete(key))
        this.loading.set(key, run)
      }
      // A failed read counts as read for a minute, so a refusal is not asked
      // again on every quote.
      await run.catch(() => this.loadedAt.set(key, Date.now() - CATALOG_TTL_MS + 60_000))
      const found = this.markets.get(outcomeId)
      if (found) return found
    }
    return this.markets.get(outcomeId) ?? null
  }

  private async loadCatalog(league: string, type: string): Promise<void> {
    let after: string | undefined
    for (let page = 0; page < 10; page++) {
      // The public catalog needs no key (checked 2026-12-02: { items, next }).
      const res = await requestJson<any>(`${novigHost()}/v3/public/catalog/markets?league=${league}&marketType=${type}&limit=500${after ? `&after=${encodeURIComponent(after)}` : ''}`)
      const items: any[] = Array.isArray(res) ? res : res?.items ?? res?.markets ?? res?.data ?? []
      for (const m of items) {
        if (!m?.marketId || !Array.isArray(m.outcomes)) continue
        const info: MarketInfo = { marketId: String(m.marketId), outcomes: m.outcomes.map((o: any) => String(o.outcomeId)), startsTs: Number(m.startsTs) || null, pre: rate(m.fee?.preGame), live: rate(m.fee?.live) }
        for (const o of info.outcomes) this.markets.set(o, info)
      }
      after = Array.isArray(res) ? undefined : res?.next ?? undefined
      if (!after || !items.length) break
    }
    this.loadedAt.set(`${league}:${type}`, Date.now())
  }

  // The fee rate on an outcome now: live once the game has started.
  feeRateOf(info: MarketInfo): number | null {
    const live = info.startsTs !== null && Date.now() >= info.startsTs
    return live ? info.live : info.pre
  }

  async quote(outcomeId: string, _side: ContractSide): Promise<(Quote & { feeRate?: number | null }) | null> {
    const info = await this.marketOf(outcomeId)
    if (!info) return null
    const book = await this.book(info.marketId)
    const q = novigQuote(book, outcomeId)
    return q ? { ...q, feeRate: this.feeRateOf(info) } : null
  }

  private books = new Map<string, { at: number; read: Promise<any> }>()
  private book(marketId: string): Promise<any> {
    const now = Date.now()
    const hit = this.books.get(marketId)
    if (hit && now - hit.at < NOVIG_BOOK_TTL_MS) return hit.read
    // The public book needs no key (GET /v3/public/catalog/markets/{id}/book).
    const read = requestJson<any>(`${novigHost()}/v3/public/catalog/markets/${encodeURIComponent(marketId)}/book?depth=5`, { timeoutMs: NOVIG_BOOK_TIMEOUT_MS, retries: 0 })
    this.books.set(marketId, { at: now, read })
    // A failed read is not kept: the next quote asks again.
    read.catch(() => { if (this.books.get(marketId)?.read === read) this.books.delete(marketId) })
    if (this.books.size > 400) for (const [id, b] of this.books) if (now - b.at >= NOVIG_BOOK_TTL_MS) this.books.delete(id)
    return read
  }

  async state(): Promise<VenueState> {
    if (!this.configured()) return { balanceUsd: null, equityUsd: null }
    if (this.balance && Date.now() - this.balance.at < 30_000) return { balanceUsd: this.balance.usd, equityUsd: this.balance.equity }
    try {
      const sub = vault.get('novig.tradingKeyId')!
      const b = await this.trading<{ balance?: string }>('GET', `/v3/account/subaccounts/${encodeURIComponent(sub)}/balance`)
      const usd = Number(b.balance)
      const pos = await this.positions().catch(() => [])
      const held = pos.reduce((s, p) => s + (p.costUsd ?? 0), 0)
      const cash = Number.isFinite(usd) ? usd : null
      this.balance = { usd: cash, equity: cash === null ? null : cash + held, at: Date.now() }
      return { balanceUsd: this.balance.usd, equityUsd: this.balance.equity }
    } catch {
      return { balanceUsd: null, equityUsd: null }
    }
  }

  // The fills of one order, by order id.
  private async fillsOf(orderId: string): Promise<any[]> {
    const res = await this.trading<any>('GET', '/v3/portfolio/fills', { order: orderId, limit: 500 })
    return Array.isArray(res) ? res : res?.items ?? []
  }

  async place(order: TradeDecision): Promise<PlaceResult> {
    const reject = (error: string, retryable = false): PlaceResult => ({ ok: false, venueOrderId: null, status: 'rejected', filledContracts: 0, avgFillC: null, feeUsd: 0, error, retryable })
    const qty = Math.round(order.contracts * 100)
    if (qty < 1) return reject('size_too_small: under one Novig contract')
    const clientId = novigClientId(order.idempotencyKey)
    const body = { outcomeId: order.contract, price: novigPrice(order.limitPriceC), qty, tif: 'IOC', clientId }
    let orderId: string | null = null
    try {
      const res = await this.trading<{ orderId?: string }>('POST', '/v3/orders', {}, body)
      orderId = res.orderId ?? null
    } catch (err) {
      if (err instanceof HttpError && err.status >= 400 && err.status < 500) {
        const code = /"code"\s*:\s*"([A-Z_]+)"/.exec(err.body)?.[1] ?? String(err.status)
        if (code === 'INSUFFICIENT_BALANCE') this.balance = null
        const error = `${code}: ${novigProblem(err, novigEnvironment())}`
        if (isNovigLocationError(code) || err.status === 451) this.pause = { until: Date.now() + NOVIG_PAUSE_MS, why: error.replace(/\{.*\}/, '').trim() }
        return reject(error)
      }
      // A timeout or a server error may have landed: look for it by its
      // clientId before saying it failed.
      await new Promise((r) => setTimeout(r, 1500))
      const found = await this.findOrder(order.contract, clientId).catch(() => null)
      if (!found) return reject(`not confirmed: ${(err as Error).message.slice(0, 120)}`, true)
      orderId = found
    }
    if (!orderId) return reject('Novig accepted the order but gave no order id', true)
    this.balance = null
    // An immediate or cancel order is done within a moment; 404 right after
    // the 201 means not listed yet.
    let status = 'PENDING'
    for (let i = 0; i < 8 && (status === 'PENDING' || status === 'OPEN'); i++) {
      await new Promise((r) => setTimeout(r, 400))
      try { status = (await this.trading<{ status?: string }>('GET', `/v3/orders/${encodeURIComponent(orderId)}`)).status ?? status } catch { /* not listed yet */ }
    }
    const t = novigTotals(await this.fillsOf(orderId).catch(() => []))
    const filled = t.contracts
    const done: PlaceResult['status'] = status === 'REJECTED' ? 'rejected' : filled <= 0 ? 'cancelled' : filled + 1e-9 >= order.contracts ? 'filled' : 'partial'
    return {
      ok: status !== 'REJECTED',
      venueOrderId: orderId,
      // An immediate or cancel order never rests: what did not fill is gone.
      status: done === 'partial' && (status === 'CANCELED' || status === 'FILLED') ? 'filled' : done,
      filledContracts: filled,
      avgFillC: t.avgC,
      feeUsd: t.feeUsd,
      error: status === 'REJECTED' ? 'Novig rejected the order in matching' : null
    }
  }

  async status(orderId: string, _order: { contract: string; side: ContractSide }): Promise<OrderUpdate | null> {
    try {
      const o = await this.trading<{ status?: string; remaining?: number; qty?: number }>('GET', `/v3/orders/${encodeURIComponent(orderId)}`)
      const t = novigTotals(await this.fillsOf(orderId))
      const done = o.status === 'FILLED' || o.status === 'CANCELED' || o.status === 'REJECTED'
      return { status: t.contracts <= 0 ? (done ? 'cancelled' : 'resting') : done ? 'filled' : 'partial', filledContracts: t.contracts, avgFillC: t.avgC, feeUsd: t.feeUsd, done }
    } catch {
      return null
    }
  }

  async cancel(orderId: string, _contract: string): Promise<void> {
    await this.trading('DELETE', `/v3/orders/${encodeURIComponent(orderId)}`)
  }

  async findOrder(contract: string, clientOrderId: string): Promise<string | null> {
    const res = await this.trading<any>('GET', '/v3/portfolio/fills', { outcome: contract, limit: 200 })
    const items: any[] = Array.isArray(res) ? res : res?.items ?? []
    return items.find((f) => f.clientId === clientOrderId)?.orderId ?? null
  }

  // ── Combo requests (docs.novig.com/api/rfq, read 2026-12-21) ──────────
  // Production only: Novig's paper site has no combo requests. The bots'
  // subaccount quotes as a maker once registered; registering again is safe
  // and gives the same id.
  rfqReady(): string | null {
    if (!this.configured()) return 'Make a Novig trading key on Settings, Keys first.'
    if (novigEnvironment() !== 'production') return "Novig's combo requests run on Production only; the saved Novig key is for Paper."
    return null
  }
  async registerMaker(): Promise<string> {
    const r = await this.trading<{ makerId?: string }>('POST', '/rfq/v3/maker')
    return String(r?.makerId ?? '')
  }
  // The combo request socket, signed like any route (GET /rfq/v3/ws).
  rfqSocket(): { url: string; headers: Record<string, string> } {
    const keyId = vault.get('novig.tradingKeyId')
    const pem = vault.get('novig.tradingKeyPem')
    if (!keyId || !pem) throw new Error('No Novig trading key is saved; make one on Settings, Keys.')
    const path = '/rfq/v3/ws'
    return { url: `${novigHost().replace(/^http/, 'ws')}${path}`, headers: novigHeaders(novigKey(pem), keyId, 'GET', path, '', '', Date.now()) }
  }
  // A made parlay's result from Novig's list of executions, newest first:
  // 'loss' is the requester's loss (our win). Null until it is graded.
  async rfqResult(rfqId: string): Promise<string | null> {
    let after: string | undefined
    for (let page = 0; page < 5; page++) {
      const res = await this.trading<any>('GET', '/rfq/v3/executions', { limit: 100, after })
      const items: any[] = Array.isArray(res) ? res : res?.items ?? res?.executions ?? []
      const hit = items.find((x) => String(x?.rfqId ?? x?.rfq_id ?? '') === rfqId)
      if (hit) { const r = hit.result ?? hit.status ?? null; return r === null || r === undefined ? null : String(r).toLowerCase() }
      after = typeof res?.next === 'string' && res.next ? res.next : undefined
      if (!after || !items.length) return null
    }
    return null
  }

  // How the outcome we hold settled: our side when it won, the other side
  // when it lost. A push or a fair price settlement is left open and named in
  // the log by the caller, since it is neither a win nor a loss.
  async settlement(contract: string, side?: ContractSide): Promise<ContractSide | null> {
    // A parlay made on a combo request ('rfq:<id>', held NO against the
    // requester): the requester's loss is NO, a win YES; anything else (a void
    // or a fair price share) stays open to be read by hand.
    if (contract.startsWith(RFQ_PREFIX)) {
      const r = await this.rfqResult(contract.slice(RFQ_PREFIX.length))
      return r === 'loss' || r === 'lost' ? 'no' : r === 'win' || r === 'won' ? 'yes' : null
    }
    const res = await this.trading<any>('GET', '/v3/history/positions', { outcome: contract, status: 'SETTLED', limit: 50 })
    const items: any[] = Array.isArray(res) ? res : res?.items ?? []
    const r = String(items[0]?.result ?? 'TBD')
    const mine = side ?? 'yes'
    if (r === 'WIN') return mine
    if (r === 'LOSS') return mine === 'yes' ? 'no' : 'yes'
    return null
  }

  // Open positions in the bots' subaccount, in engine units.
  async positions(): Promise<VenuePosition[]> {
    if (!this.configured()) return []
    const res = await this.trading<any>('GET', '/v3/portfolio/positions')
    const items: any[] = Array.isArray(res) ? res : res?.items ?? []
    return items.filter((p) => Number(p.qty) > 0).map((p) => ({
      venue: 'novig', contract: String(p.outcomeId), side: 'yes' as const, contracts: Number(p.qty) / 100, costUsd: Number(p.cost) || null
    }))
  }

  async test(): Promise<{ ok: boolean; detail: string }> {
    if (!this.configured()) return { ok: false, detail: 'No trading key is saved for the bots. Make one on Settings, Keys.' }
    const s = await this.state()
    return s.balanceUsd === null
      ? { ok: false, detail: 'The bots’ Novig subaccount could not be read.' }
      : { ok: true, detail: `The bots’ Novig subaccount holds $${s.balanceUsd.toFixed(2)}.` }
  }
}
