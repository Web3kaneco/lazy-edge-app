// Open combos during the game (shared/lockin.ts): every combo held on Kalshi,
// bought here or in Kalshi's own app, leg by leg, with the lock in on the last
// leg and a cash out priced by Kalshi's makers. Nothing here buys or sells by
// itself: each order is the trader's own press.
import { readComboPricing, type Supervisor } from '../bots/supervisor'
import { kalshiFee } from '../rules/fees'
import { settingsStore } from '../store/settings'
import { terms } from '../store/terms'
import type { KalshiVenue } from '../venues/kalshi'
import { comboLegsOf, comboStatus, isComboContract, legState, lockIn, worthNowC, type OpenCombo, type OpenComboLeg } from '@shared/lockin'

const QUOTE_WAIT_S = 20
const HOLD_MS = 45_000
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const toC = (d: number | null | undefined): number | null => (d === null || d === undefined ? null : Math.round(d * 10000) / 100)

export interface CashOutQuote { contract: string; contracts: number; priceC: number; usd: number; feeUsd: number; expiresAt: number }
export type CashOutQuoteResult = { ok: true; quote: CashOutQuote } | { ok: false; why: string }

export class OpenCombos {
  private held = new Map<string, { rfq: string; quoteId: string; quote: CashOutQuote; timer: NodeJS.Timeout }>()
  constructor(private readonly supervisor: Supervisor) {}
  private get kalshi(): KalshiVenue { return this.supervisor.venues.kalshi as KalshiVenue }

  // Every combo held, read fresh.
  async list(): Promise<OpenCombo[]> {
    if (!this.kalshi.configured()) return []
    const positions = (await this.kalshi.positions()).filter((p) => isComboContract(p.contract) && p.side === 'yes' && p.contracts > 0)
    const out: OpenCombo[] = []
    for (const p of positions) {
      const market = await this.kalshi.market(p.contract)
      const legs: OpenComboLeg[] = []
      for (const l of comboLegsOf(market)) {
        const [m, book, other] = await Promise.all([
          this.kalshi.market(l.contract),
          this.kalshi.quote(l.contract, l.side).catch(() => null),
          this.kalshi.quote(l.contract, l.side === 'yes' ? 'no' : 'yes').catch(() => null)
        ])
        const sub = String((m as any)?.[l.side === 'yes' ? 'yes_sub_title' : 'no_sub_title'] ?? '')
        const title = `${l.side === 'no' ? 'NO: ' : ''}${String((m as any)?.title ?? l.contract)}${sub && sub !== (m as any)?.title ? ` (${sub})` : ''}`
        legs.push({ contract: l.contract, side: l.side, title, state: legState(m, l.side), bidC: toC(book?.bid ?? null), askC: toC(book?.ask ?? null), hedgeAskC: toC(other?.ask ?? null) })
      }
      const { lock, why } = legs.length ? lockIn(p.contracts, p.costUsd, legs) : { lock: null, why: 'Kalshi did not say what legs this combo holds' }
      out.push({
        contract: p.contract, title: String((market as any)?.title ?? p.title ?? p.contract), contracts: p.contracts, costUsd: p.costUsd,
        legs, status: legs.length ? comboStatus(legs) : 'alive', worthC: legs.length ? worthNowC(legs) : null, lock, lockWhy: why
      })
    }
    return out
  }

  // The hedge on the last leg, bought now at the shown price or not at all.
  async hedge(contract: string): Promise<{ ok: boolean; detail: string }> {
    const account = settingsStore.account()
    if (account.killSwitch) return { ok: false, detail: 'The kill switch is on; no live orders go out.' }
    const combo = (await this.list()).find((c) => c.contract === contract)
    if (!combo) return { ok: false, detail: 'That combo is no longer held.' }
    if (!combo.lock) return { ok: false, detail: `No lock in: ${combo.lockWhy ?? 'not available'}.` }
    const l = combo.lock
    if (!terms.status().accepted) return { ok: false, detail: 'The terms need accepting first.' }
    const block = this.supervisor.accountBlock(l.costUsd + l.feeUsd)
    if (block) return { ok: false, detail: `Not bought: ${block}.` }
    const cash = (await this.kalshi.state()).balanceUsd ?? 0
    if (l.costUsd + l.feeUsd > cash) return { ok: false, detail: `Kalshi shows $${cash.toFixed(2)} cash, short of the $${(l.costUsd + l.feeUsd).toFixed(2)} hedge.` }
    const res = await this.kalshi.buyNow({ contract: l.contract, side: l.side, contracts: l.contracts, priceC: l.priceC, clientOrderId: `lockin-${contract.slice(-12)}-${Date.now().toString(36)}` })
    if (!res.ok) return { ok: false, detail: `Kalshi refused the hedge: ${res.error}` }
    const n = res.filledContracts
    const words = `${n} of ${l.contracts} ${l.side.toUpperCase()} on ${l.contract} at ${res.avgFillC ?? l.priceC}c`
    this.supervisor.log('lock-in', 'Lock in', combo.title, n >= l.contracts ? 'hedged' : 'hedge_partial', `Hedge bought: ${words}`)
    if (n <= 0) return { ok: false, detail: `Nobody sold at ${l.priceC}c just now; nothing bought. Refresh and try again.` }
    return { ok: true, detail: n >= l.contracts ? `Locked in: bought ${words}.` : `Partly hedged: bought ${words}. Refresh to see what is left.` }
  }

  // What Kalshi's makers would pay for the combo now: a request for quote on
  // the combo's own market, the best bid for YES held for a short while.
  async cashOutQuote(contract: string): Promise<CashOutQuoteResult> {
    const pricing = readComboPricing()
    // Selling YES takes the maker's YES bid only under the reading confirmed by
    // live fills; under the other reading the sides read the other way.
    if (pricing.confirmed !== 'one_minus_no_bid') return { ok: false, why: 'Cash out waits until a live combo fill has confirmed how quotes read.' }
    const pos = (await this.kalshi.positions()).find((p) => p.contract === contract && p.side === 'yes')
    if (!pos) return { ok: false, why: 'That combo is no longer held.' }
    await this.release(contract)
    const contracts = Math.floor(pos.contracts)
    let rfq: string | null = null
    try {
      rfq = await this.kalshi.createRfq(contract, { contracts })
      let best: { id: string; yesBidC: number } | null = null
      for (let i = 0; i < QUOTE_WAIT_S; i++) {
        await wait(1000)
        const qs = (await this.kalshi.rfqQuotes(rfq)).filter((q) => q.yesBidC > 0 && q.yesBidC < 100)
        for (const q of qs) if (!best || q.yesBidC > best.yesBidC) best = { id: q.id, yesBidC: q.yesBidC }
        if (best && i >= 4) break
      }
      if (!best) return { ok: false, why: `No maker bid on it within ${QUOTE_WAIT_S}s. Try again, or hold it to the end.` }
      const feeUsd = kalshiFee(best.yesBidC / 100, contracts)
      const quote: CashOutQuote = { contract, contracts, priceC: best.yesBidC, usd: Math.round(contracts * best.yesBidC) / 100, feeUsd: Math.round(feeUsd * 100) / 100, expiresAt: Date.now() + HOLD_MS }
      const kept = rfq
      rfq = null
      this.held.set(contract, { rfq: kept, quoteId: best.id, quote, timer: setTimeout(() => void this.release(contract), HOLD_MS) })
      return { ok: true, quote }
    } catch (err) {
      return { ok: false, why: (err as Error).message.slice(0, 200) }
    } finally {
      if (rfq) await this.kalshi.deleteRfq(rfq).catch(() => {})
    }
  }

  // Sells the combo to the maker whose bid was shown.
  async cashOut(contract: string): Promise<{ ok: boolean; detail: string }> {
    const h = this.held.get(contract)
    if (!h || Date.now() > h.quote.expiresAt) return { ok: false, detail: 'The bid expired; get a new one first.' }
    if (settingsStore.account().killSwitch) return { ok: false, detail: 'The kill switch is on; no live orders go out.' }
    if (!terms.status().accepted) return { ok: false, detail: 'The terms need accepting first.' }
    const live =(await this.kalshi.rfqQuotes(h.rfq).catch(() => [])).find((q) => q.id === h.quoteId)
    if (!live || Math.abs(live.yesBidC - h.quote.priceC) > 0.5) { await this.release(contract); return { ok: false, detail: 'The maker pulled or changed the bid; get a new one.' } }
    const before = (await this.kalshi.positions()).find((p) => p.contract === contract)?.contracts ?? 0
    const at = Date.now()
    try {
      // Under the confirmed reading, accepting YES sells YES at the maker's YES bid.
      await this.kalshi.acceptQuote(h.rfq, h.quoteId, 'yes')
    } catch (err) {
      return { ok: false, detail: `Kalshi refused the cash out: ${(err as Error).message.slice(0, 160)}` }
    } finally {
      clearTimeout(h.timer)
      this.held.delete(contract)
    }
    let rows: Awaited<ReturnType<KalshiVenue['fillsSince']>> = []
    for (let i = 0; i < 12; i++) {
      await wait(1000)
      rows = await this.kalshi.fillsSince(contract, at).catch(() => [])
      if (rows.reduce((s, f) => s + f.contracts, 0) >= h.quote.contracts) break
    }
    const sold = rows.reduce((s, f) => s + f.contracts, 0)
    const after = (await this.kalshi.positions()).find((p) => p.contract === contract)?.contracts ?? 0
    if (sold <= 0 && after >= before) return { ok: false, detail: 'Accepted, but no sale has shown yet; refresh in a minute to check.' }
    const n = sold > 0 ? sold : before - after
    const feeUsd = rows.reduce((s, f) => s + f.feeUsd, 0)
    this.supervisor.recordComboCashOut(contract, n, h.quote.priceC, feeUsd)
    this.supervisor.log('lock-in', 'Cash out', contract, 'combo_cashed_out', `Sold ${n} at ${h.quote.priceC}c`)
    return { ok: true, detail: `Cashed out ${n} at ${h.quote.priceC}c, about $${((n * h.quote.priceC) / 100).toFixed(2)} before the fee.` }
  }

  async release(contract: string): Promise<void> {
    const h = this.held.get(contract)
    if (!h) return
    clearTimeout(h.timer)
    this.held.delete(contract)
    await this.kalshi.deleteRfq(h.rfq).catch(() => {})
  }
}
