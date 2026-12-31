// The combo hunter (shared/hunter.ts): every few minutes before the games,
// builds game line combos where Lazy Edge's own chance sits over Kalshi's
// fair, asks Kalshi's makers for a price on the best few, and buys the parlay
// only when our chance beats that price by the gap after the fee. Every
// request, guard and fill goes through the combo picker's own path (price,
// buy), so the kill switch, the terms, the account's open limit, the cash and
// the one waiting combo rule all hold, and each buy is a ledger ticket of its
// own under "Combo hunter".
//
// Off every time the app starts; on only by the trader's own switch on the
// Maker screen. Live money, small: by default $3 a combo, $15 and 5 combos a
// day.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { tradingDay } from '@shared/day'
import { sideMid } from '@shared/marketfirst'
import { gameCodeOf, type Parlay, type PickLeg } from '@shared/parlays'
import { comboKey, hunterCandidates, hunterVerdict, legKey, readHunterSettings, type HunterCandidate, type HunterEvent, type HunterLeg, type HunterSettings, type HunterState } from '@shared/hunter'
import type { Supervisor } from '../bots/supervisor'
import { ledger, type Ticket } from '../store/ledger'
import { settingsStore } from '../store/settings'
import { terms } from '../store/terms'
import type { KalshiVenue } from '../venues/kalshi'
import type { ComboPicker } from './picker'

export const HUNTER_ID = 'combo-hunter'
export const HUNTER_NAME = 'Combo hunter'
const LANES = new Set(['MONEYLINE', 'SPREAD', 'TOTAL'])
const BOOKS_READ = 30
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const r2 = (x: number): number => Math.round(x * 100) / 100
// A combo that never bought anything (refused, or cancelled unfilled) does not count.
const counts = (t: Ticket): boolean => t.status !== 'rejected' && !(t.status === 'cancelled' && t.filledContracts === 0)

export class ComboHunter {
  private on = false
  private onSince: number | null = null
  private running = false
  private timer: ReturnType<typeof setInterval> | null = null
  private events: HunterEvent[] = []
  private lastLook: number | null = null
  private problem: string | null = null

  constructor(private readonly supervisor: Supervisor, private readonly picker: ComboPicker) {}
  private get kalshi(): KalshiVenue { return this.supervisor.venues.kalshi as KalshiVenue }

  // ── Settings and the combos already asked for, kept on this computer ──
  private file = (name: string): string => join(app.getPath('userData'), name)
  settings(): HunterSettings {
    try { return readHunterSettings(existsSync(this.file('hunter.json')) ? JSON.parse(readFileSync(this.file('hunter.json'), 'utf8')) : {}) } catch { return readHunterSettings({}) }
  }
  saveSettings(v: unknown): HunterState {
    if (this.on) throw new Error('Turn the hunter off to change its settings.')
    const s = readHunterSettings(v)
    writeFileSync(this.file('hunter.json'), JSON.stringify(s, null, 1))
    this.note('on', 'Settings saved', `${s.minGapC}c gap after the fee, $${s.maxComboUsd} a combo, $${s.maxDayUsd} and ${s.maxCombosDay} combos a day`)
    return this.state()
  }
  private asked(): Record<string, number> {
    try {
      const all = existsSync(this.file('hunter-asked.json')) ? JSON.parse(readFileSync(this.file('hunter-asked.json'), 'utf8')) as Record<string, number> : {}
      const cutoff = Date.now() - 7 * 86_400_000
      return Object.fromEntries(Object.entries(all).filter(([, at]) => typeof at === 'number' && at > cutoff))
    } catch { return {} }
  }
  private markAsked(key: string): void {
    const a = this.asked(); a[key] = Date.now()
    try { writeFileSync(this.file('hunter-asked.json'), JSON.stringify(a)) } catch { /* kept until the next look */ }
  }

  private note(kind: HunterEvent['kind'], title: string, detail: string): void {
    this.events.unshift({ at: Date.now(), kind, title, detail })
    if (this.events.length > 200) this.events.length = 200
  }

  // ── The switch ─────────────────────────────────────────────────────────
  start(): HunterState {
    if (this.on) return this.state()
    if (!this.kalshi.configured()) throw new Error('Add a Kalshi key in Settings, Keys first.')
    if (settingsStore.account().killSwitch) throw new Error('The kill switch is on.')
    terms.require()
    this.on = true
    this.onSince = Date.now()
    this.problem = null
    const s = this.settings()
    this.note('on', 'Hunting', `Every ${s.everyMin} minutes, up to ${s.perRun} prices a look, buying at ${s.minGapC}c or more under our chance after the fee`)
    this.timer = setInterval(() => void this.look(), s.everyMin * 60_000)
    void this.look()
    return this.state()
  }
  stop(why = 'by hand'): HunterState {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.on) this.note('off', 'Off', why)
    this.on = false
    this.onSince = null
    return this.state()
  }

  private mine(days: number): Ticket[] { return ledger.tickets(days).filter((t) => t.botId === HUNTER_ID) }
  private today(): Ticket[] {
    const day = tradingDay(Date.now())
    return this.mine(2).filter((t) => tradingDay(t.createdAt) === day && counts(t))
  }
  private spent(ts: Ticket[]): number { return r2(ts.reduce((s, t) => s + (t.filledContracts > 0 ? t.costUsd + t.feeUsd : (t.contracts * t.limitPriceC) / 100), 0)) }

  state(): HunterState {
    const today = this.today()
    const done = this.mine(30)
    const settled = done.filter((t) => t.status === 'settled' && t.pnlUsd !== null)
    return {
      on: this.on, onSince: this.onSince, settings: this.settings(), lastLook: this.lastLook, problem: this.problem,
      today: { asked: Object.values(this.asked()).filter((at) => tradingDay(at) === tradingDay(Date.now())).length, bought: today.length, spentUsd: this.spent(today) },
      record: { n: done.length, settled: settled.length, won: settled.filter((t) => (t.pnlUsd ?? 0) > 0).length, costUsd: r2(done.reduce((s, t) => s + t.costUsd, 0)), pnlUsd: r2(settled.reduce((s, t) => s + (t.pnlUsd ?? 0), 0)) },
      events: this.events.slice(0, 80)
    }
  }

  // ── The legs: pregame game lines on the board with a live Kalshi book ──
  private async legs(now: number): Promise<HunterLeg[]> {
    const raw: (HunterLeg & { askC: number })[] = []
    // Games the API flags RATING_Q on any winner, spread or total row: our
    // rating and the books' line far apart, so none of the game is a leg.
    const flagged = new Set(this.supervisor.state.board.filter((s) => LANES.has(s.lane) && s.label === 'RATING_Q').map((s) => s.gameId))
    for (const s of this.supervisor.state.board) {
      if ((s.sport !== 'NBA' && s.sport !== 'NFL') || s.phase !== 'pregame' || !LANES.has(s.lane)) continue
      if (s.startsAt != null && s.startsAt <= now + 5 * 60_000) continue
      const q = s.quotes.find((x) => x.venue === 'kalshi')
      const p = s.rawP ?? s.ourP
      if (!q || p === null || p === undefined || !(p > 0 && p < 1) || q.ask === null) continue
      const code = gameCodeOf(q.contract)
      if (!code) continue
      // Read the book only where our chance is over the ask already.
      if (p * 100 <= q.ask * 100) continue
      raw.push({ contract: q.contract, side: q.side, sport: s.sport, gameId: s.gameId, gameCode: code, title: s.title, startsAt: s.startsAt ?? null, ourP: p, midC: 0, bidC: 0, spreadC: 99, flagged: flagged.has(s.gameId), askC: q.ask * 100 })
    }
    const seen = new Set<string>()
    const first = raw.sort((a, b) => (b.ourP * 100 - b.askC) - (a.ourP * 100 - a.askC)).filter((l) => (seen.has(legKey(l)) ? false : (seen.add(legKey(l)), true))).slice(0, BOOKS_READ)
    const out: HunterLeg[] = []
    for (const l of first) {
      const book = await this.kalshi.quote(l.contract, l.side).catch(() => null)
      await wait(60)
      const m = sideMid(book)
      if (!m || book?.bid == null) continue
      const { askC: _a, ...leg } = l
      out.push({ ...leg, midC: r2(m.mid * 100), bidC: r2(book.bid * 100), spreadC: m.spreadC })
    }
    return out
  }

  private parlayOf(c: HunterCandidate): Parlay {
    const legs: PickLeg[] = c.legs.map((l) => ({
      id: legKey(l), sport: l.sport, gameId: l.gameId, gameCode: l.gameCode, matchup: l.title, startsAt: l.startsAt,
      player: l.title, stat: 'game line', over: true, line: 0, contract: l.contract, side: l.side,
      rawP: l.ourP, ourP: l.ourP, honest: [], askC: l.midC, edgePp: r2(l.ourP * 100 - l.midC), label: l.title
    }))
    return {
      id: c.key, sport: c.legs[0]!.sport, source: 'built', name: 'Combo hunter', legs,
      chance: c.ourC / 100, chanceBy: 'multiplied', legsPriceC: c.bidsC, lift: 1, estimateC: c.ourC,
      edgePp: r2(c.ourC - c.fairC), payoutPerUsd: c.fairC > 0 ? r2(100 / c.fairC) : 0
    }
  }

  // ── One look ───────────────────────────────────────────────────────────
  async look(): Promise<void> {
    if (!this.on || this.running) return
    this.running = true
    try {
      if (settingsStore.account().killSwitch) { this.stop('the kill switch is on'); return }
      const s = this.settings()
      const now = Date.now()
      this.lastLook = now
      const today = this.today()
      const left = r2(s.maxDayUsd - this.spent(today))
      if (today.length >= s.maxCombosDay || left < 1) { this.note('capped', 'Done for today', `${today.length} combos, $${this.spent(today).toFixed(2)} of $${s.maxDayUsd}`); return }
      if (!this.supervisor.state.board.length) { this.problem = 'The engine has no board yet; it has to be running.'; return }
      const legs = await this.legs(now)
      const legUse: Record<string, number> = {}
      // Counted by game, so two rungs of one spread are one game twice.
      for (const t of today) for (const g of new Set((t.legs ?? []).map((l) => gameCodeOf(l.contract)).filter((c): c is string => !!c))) legUse[g] = (legUse[g] ?? 0) + 1
      const bought = new Set(this.mine(7).filter((t) => counts(t) && t.legs?.length).map((t) => comboKey(t.legs!)))
      const cands = hunterCandidates(legs, s, { now, asked: this.asked(), legUse, bought, limit: s.perRun })
      this.problem = null
      this.note('looked', 'Looked', `${legs.length} game line legs with our chance over Kalshi's mid; ${cands.length} new combo${cands.length === 1 ? '' : 's'} worth a price`)
      let spentNow = 0
      for (const c of cands) {
        if (!this.on) break
        const title = c.legs.map((l) => l.title).join(' + ')
        const p = this.parlayOf(c)
        this.picker.adopt(p)
        this.markAsked(c.key)
        const budget = Math.min(s.maxComboUsd, left - spentNow)
        if (budget < 1) break
        const res = await this.picker.price(p.id, budget)
        if (!res.ok) { this.note('no_quote', title, `ours ${c.ourC.toFixed(1)}c, Kalshi fair ${c.fairC.toFixed(1)}c: ${res.why}`); continue }
        const v = hunterVerdict(c.ourC, res.quote.priceC, s.minGapC)
        this.note('asked', title, `priced ${res.quote.priceC}c for ${res.quote.contracts}; ${v.why}`)
        if (!v.buy) { await this.picker.release(p.id); this.note('passed', title, v.why); continue }
        const { snapshot } = this.picker.heldSummary([p.id], new Set([p.id]))
        const [r] = await this.picker.buy([p.id], budget, snapshot, new Set([p.id]), { id: HUNTER_ID, name: HUNTER_NAME, why: `Hunted: ${v.why}` })
        if (r?.ok) { spentNow += res.quote.costUsd + res.quote.feeUsd; this.note('bought', title, r.detail) } else this.note('error', title, r?.detail ?? 'not bought')
      }
    } catch (err) {
      this.problem = (err as Error).message.slice(0, 200)
      this.note('error', 'Look failed', this.problem)
    } finally {
      this.running = false
    }
  }
}
