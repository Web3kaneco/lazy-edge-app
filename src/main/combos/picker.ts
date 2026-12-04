// The combo picker in the main process (the owner, 2026-12-03): pregame player prop
// parlays built from the API, priced on Kalshi by a real request for quote
// when the trader asks, and bought live only on the trader's own Buy. Not a
// bot: it never buys by itself, and every live guard a bot's combo passes,
// this passes too (the kill switch, the terms, the open limit, the cash, one
// waiting combo at a time, one contract until a fill confirms how quotes read).
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { acceptSideFor, bestQuote, comboRfqContracts, quotePrice, type QuoteReading } from '@shared/combos'
import { tradingDay } from '@shared/day'
import { calibrate, recordShift } from '@shared/honest'
import {
  buildParlays, candidateLegs, honestLegs, LEG_RULES, legTitle, nbaPropLegs, nextLeg, nflBoardLegs, nflPriceBody, parlayOf, pricedChance, sameGame, usableLegs,
  type Parlay, type ParlaySport, type PickBuyResult, type PickerBoard, type PickLeg, type PickPriceResult, type PickQuote
} from '@shared/parlays'
import { lazyedge } from '../data/lazyedge'
import { matchupOf, nflMarketMaps, type NflMarketMap } from '../data/normalize'
import { kalshiGameCode } from '@shared/nflcombos'
import { gameCodeOf, nbaComboRows, pairChance, pairProblem, rawLegs, recommend, ruleChance, rulesVerdict, type PickerMode, type RecordShift } from '@shared/parlays'
import { keepSample } from '../store/samples'
import { nflGameCodeFrom, ruledSlips } from './slips'
import { ComboTrack } from './track'
import { kalshiFee } from '../rules/fees'
import { readComboPricing, type Supervisor } from '../bots/supervisor'
import { isOpen, ledger, type Ticket } from '../store/ledger'
import { settingsStore } from '../store/settings'
import { terms } from '../store/terms'
import type { KalshiVenue } from '../venues/kalshi'

export const PICKER_ID = 'combo-picker'
export const PICKER_NAME = 'Combo picker'
// How long a board is kept before it is read again, how many parlays a board
// lists, how many legs get a live book read, how long a quote is held for Buy,
// how long makers get to answer, and how many requests an hour.
const BOARD_TTL_MS = 2 * 60_000
const LIST = 12
const LEGS_READ = 40
const QUOTE_HOLD_MS = 45_000
// Pregame, the trader can wait: makers get 20 seconds (8 was too short on
// 2026-12-03).
const QUOTE_WAIT_S = 20
const RFQ_PER_HOUR = 30
const MAX_CONTRACTS = 500

interface Held { quote: PickQuote; rfq: string; quoteId: string; market: string; reading: QuoteReading; parlay: Parlay; timer: NodeJS.Timeout }

const openCost = (ts: Ticket[]): number => ts.filter((t) => isOpen(t) && t.status !== 'dry_run').reduce((s, t) => s + t.costUsd, 0)
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export class ComboPicker {
  private boards = new Map<string, PickerBoard>()
  private parlays = new Map<string, Parlay>()
  private held = new Map<string, Held>()
  private rfqTimes: number[] = []
  private building = new Map<string, Promise<PickerBoard>>()

  readonly track: ComboTrack
  constructor(private readonly supervisor: Supervisor) {
    this.track = new ComboTrack(() => this.kalshi)
  }

  private get kalshi(): KalshiVenue { return this.supervisor.venues.kalshi as KalshiVenue }

  // â”€â”€ The board â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // 'rules' is the list under our rules; 'all' is Show filtered out, the
  // feed's own chances with what our rules make of each.
  // `limit` is how many show: Show more raises it. Each build keeps every
  // parlay it found, so Not for me and Show more fill from the same list
  // without reading the feeds again.
  async board(sport: ParlaySport, force = false, mode: PickerMode = 'rules', limit = LIST): Promise<PickerBoard> {
    const key = `${sport}|${mode}`
    const kept = this.boards.get(key)
    if (!force && kept && Date.now() - kept.at < BOARD_TTL_MS) return this.view(key, limit)
    const running = this.building.get(key)
    if (running) { await running; return this.view(key, limit) }
    const p = this.build(sport, mode).finally(() => this.building.delete(key))
    this.building.set(key, p)
    await p
    return this.view(key, limit)
  }

  // The list as shown: every parlay found less the ones marked Not for me,
  // recommended picks worked out again from what is left, the first `limit`.
  private full = new Map<string, Parlay[]>()
  private view(key: string, limit: number): PickerBoard {
    const b = this.boards.get(key)!
    const left = (this.full.get(key) ?? []).filter((p) => !this.isDismissed(p.id))
    const ordered = b.mode === 'all' ? left : recommend(left)
    const shown = ordered.slice(0, Math.max(1, limit))
    // Every combo shown is recorded once a day, played or not.
    this.track.record(shown, b.mode ?? 'rules')
    return { ...b, parlays: shown, more: Math.max(0, ordered.length - limit) }
  }

  // â”€â”€ Not for me â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // The trader's own no to a combo (the owner, 2026-12-03: "mark a combo as
  // something I don't want and take it out of the feed"), kept on disk for
  // three days so a refresh does not bring it back.
  private dismissed: Record<string, number> | null = null
  private dismissFile = (): string => join(app.getPath('userData'), 'combo-dismissed.json')
  private loadDismissed(): Record<string, number> {
    if (this.dismissed) return this.dismissed
    let d: Record<string, number> = {}
    try { if (existsSync(this.dismissFile())) d = JSON.parse(readFileSync(this.dismissFile(), 'utf8')) } catch { d = {} }
    const cutoff = Date.now() - 3 * 86_400_000
    this.dismissed = Object.fromEntries(Object.entries(d).filter(([, at]) => typeof at === 'number' && at > cutoff))
    return this.dismissed
  }
  private isDismissed(id: string): boolean { return id in this.loadDismissed() }
  async dismiss(parlayId: string): Promise<void> {
    // Kept for good, legs and all, so the trader can see how their cuts did.
    const p = this.parlays.get(parlayId)
    if (p && !this.isDismissed(parlayId)) this.track.pick(p, 'cut')
    this.loadDismissed()[parlayId] = Date.now()
    try { writeFileSync(this.dismissFile(), JSON.stringify(this.dismissed)) } catch { /* kept for this session */ }
    await this.release(parlayId)
  }

  private async build(sport: ParlaySport, mode: PickerMode): Promise<PickerBoard> {
    const now = Date.now()
    const notes: string[] = []
    const all = mode === 'all'
    const raw = sport === 'NFL' ? await this.nflLegs(now, notes) : nbaPropLegs(await lazyedge.nbaProps(), now)
    // Live asks for the best legs by the feed's own price: a leg is offered at
    // what it costs on Kalshi now, and one with no ask is left out. A leg the
    // feed priced just outside the trusted band may be inside it at the live
    // ask, so the band is read a little wide here.
    const first = candidateLegs(raw, now, all).slice(0, LEGS_READ)
    const legs: PickLeg[] = []
    let noBook = 0
    for (const l of first) {
      const q = await this.kalshi.quote(l.contract, l.side).catch(() => null)
      await wait(60)
      if (!q || q.ask === null) { noBook++; continue }
      legs.push({ ...l, askC: Math.round(q.ask * 10000) / 100 })
    }
    // Our rules, as the bots use them: the share of our gap the record says
    // comes true, then the trader's own record on props.
    const calib = calibrate(ledger.tickets(90))
    const pool = usableLegs(all ? rawLegs(legs) : honestLegs(legs, (side, rawP) => recordShift(calib, 'PROP', side, rawP)), now)
    // A parlay already bought, or waiting for its fill, is not offered again.
    const bought = this.boughtKeys()
    let parlays = buildParlays(pool, LIST * 4).filter((p) => !bought.has(`combo:${p.id}`))
    // Same game NFL parlays each cost an API call to price; the best 24 only.
    if (sport === 'NFL') parlays = await this.priceNfl(parlays.slice(0, LIST * 2), notes)
    parlays = parlays.sort((a, b) => b.edgePp - a.edgePp).map((p) => ({ ...p, source: 'built' as const }))
    // The API's own slips and same game pairs, the ones the NFL slips bot
    // buys, under the same rules, listed first.
    const record: RecordShift = (side, rawP) => recordShift(calib, 'PROP', side, rawP)
    const slips = sport === 'NFL' ? await this.slipParlays(now, record, bought, notes, all) : await this.nbaComboParlays(now, record, bought, notes, all)
    parlays = all
      // Never recommended; each says what our rules make of it.
      ? [...slips, ...parlays].map((p) => { const v = rulesVerdict(p, record); return { ...p, recommended: false, outside: !v.passes, rulesNote: v.note } }).sort((a, b) => b.edgePp - a.edgePp)
      : [...slips, ...parlays]
    if (all) notes.unshift('Showing what our rules filter out, on the feed\'s own chances, not cut. These are not recommendations; each says what our rules make of it.')
    // What happened to every prop, in one line, so an empty list says why.
    const gap = (l: PickLeg): number => l.rawP * 100 - l.askC
    const inBand = raw.filter((l) => gap(l) >= LEG_RULES.minGapPp && gap(l) <= LEG_RULES.maxGapPp).length
    const over = raw.filter((l) => gap(l) > LEG_RULES.maxGapPp).length
    const game = sport === 'NFL' ? 'kickoff' : 'tip'
    notes.unshift(!raw.length
      ? `No ${sport} props with a Kalshi market before ${game} right now.`
      : `${raw.length} props read: ${inBand} ${inBand === 1 ? 'is' : 'are'} ${LEG_RULES.minGapPp} to ${LEG_RULES.maxGapPp} points over the Kalshi ask, ${over} over ${LEG_RULES.maxGapPp} (left out as model error), the rest under ${LEG_RULES.minGapPp} (left out, they lose). ${pool.length} ${pool.length === 1 ? 'leg keeps' : 'legs keep'} an edge at the live price after the record's cut.${noBook ? ` ${noBook} had no ask on Kalshi.` : ''}`)
    if (raw.length && !parlays.length && !slips.length) notes.push(pool.length < 2 ? 'Not enough legs pass our rules for a parlay right now. Prices move toward the game; refresh later.' : 'No two of those legs fit together right now.')
    if (sport === 'NBA') notes.push('Built here: legs on different games. Same game pairs come from Lazy Edge\'s combos, priced with the lift the simulation measured.')
    for (const p of parlays) this.parlays.set(p.id, p)
    const board: PickerBoard = { sport, mode, at: now, parlays: [], legs: pool, notes }
    this.boards.set(`${sport}|${mode}`, board)
    this.full.set(`${sport}|${mode}`, parlays)
    return board
  }

  // Every combo still open (bought or waiting) by the picker or any bot, by
  // key: one position per combo across the app. A parlay's id is its legs'
  // contract:side sorted, so its key is combo:<id>.
  private boughtKeys(): Set<string> {
    return new Set(ledger.active(3).filter((t) => t.signalKey.startsWith('combo:') && isOpen(t) && (t.filledContracts > 0 || t.status === 'resting')).map((t) => t.signalKey))
  }

  // Lazy Edge's NBA same game pairs (GET /v1/nba/combos) under our rules:
  // each leg's live ask read and its chance cut by ruleChance, then the
  // simulation's lift for the two moving together.
  private async nbaComboParlays(now: number, record: RecordShift, bought: Set<string>, notes: string[], all = false): Promise<Parlay[]> {
    // Show filtered out: the leg's own chance, uncut, any gap.
    const cut = (ours: number, askC: number): ReturnType<typeof ruleChance> => (all ? { p: ours, gapPp: ours * 100 - askC, notes: ["the feed's own chance, not cut by our rules"] } : ruleChance(ours, askC, record))
    let body: unknown
    try { body = await lazyedge.nbaCombos() } catch (err) { notes.push(`Lazy Edge's NBA combos could not be read: ${(err as Error).message.slice(0, 120)}`); return [] }
    keepSample('nba-combos', body, now)
    const out: Parlay[] = []
    const why = new Map<string, number>()
    const skip = (w: string): void => { why.set(w, (why.get(w) ?? 0) + 1) }
    // Far rungs and nested pairs are left out before anything else, in both
    // views: the backtest never graded them (PAIR_RULES).
    const upcoming = nbaComboRows(body).filter((r) => r.startsAt === null || r.startsAt > now)
    const rows = upcoming.filter((r) => {
      const problem = pairProblem(r)
      if (problem) skip(problem)
      return !problem
    })
    // Every rung is many pairs: rank them first on the feed's own asks under
    // our rules, then read live books for the best only, each ticker once.
    const est = (r: (typeof rows)[number]): number => {
      // No ask in the feed: unknown until the book is read.
      if (r.legs.some((l) => l.askC === null)) return 0
      const ps = r.legs.map((l) => cut(l.ours, l.askC!))
      if (ps.some((c) => 'refuse' in c)) return -Infinity
      const [a, b] = ps as { p: number }[]
      const price = (r.legs[0]!.askC! / 100) * (r.legs[1]!.askC! / 100)
      return pairChance(a!.p, b!.p, r.lift) - price
    }
    const asks = new Map<string, number | null>()
    const askOf = async (ticker: string): Promise<number | null> => {
      if (!asks.has(ticker)) {
        const q = await this.kalshi.quote(ticker, 'yes').catch(() => null)
        await wait(60)
        asks.set(ticker, q?.ask != null ? Math.round(q.ask * 10000) / 100 : null)
      }
      return asks.get(ticker)!
    }
    for (const r of rows.map((r) => ({ r, e: est(r) })).filter((x) => x.e > -0.02).sort((a, b) => b.e - a.e).slice(0, 40).map((x) => x.r)) {
      const legs: PickLeg[] = []
      for (const l of r.legs) {
        const askC = await askOf(l.ticker)
        if (askC === null) { skip('no Kalshi ask'); break }
        const c = cut(l.ours, askC)
        if ('refuse' in c) { skip('a leg past our rules'); break }
        const code = gameCodeOf(l.ticker)
        legs.push({
          id: `${l.ticker}:yes`, sport: 'NBA', gameId: r.gameId, gameCode: code, matchup: code.length >= 13 ? `${code.slice(7, 10)} @ ${code.slice(10)}` : code,
          startsAt: r.startsAt, player: l.label.includes(':') ? l.label.split(':')[0]!.trim() : l.label, stat: r.type, over: true, line: 0, contract: l.ticker, side: 'yes',
          rawP: l.ours, ourP: c.p, honest: c.notes, askC, edgePp: Math.round((c.p * 100 - askC) * 100) / 100, label: l.label
        })
      }
      if (legs.length !== 2) continue
      const p: Parlay = { ...parlayOf(legs, pairChance(legs[0]!.ourP, legs[1]!.ourP, r.lift)), source: 'lazy_edge', name: `Same game pair${r.why ? `: ${r.why}` : ''} (lift ${r.lift.toFixed(2)})` }
      if (bought.has(`combo:${p.id}`)) continue
      if (p.edgePp <= 0) { skip('no edge under our rules'); continue }
      if (!out.some((x) => x.id === p.id)) out.push(p)
    }
    notes.push(`Lazy Edge's NBA pairs: ${upcoming.length} read, ${out.length} with an edge ${all ? 'on the feed\'s own chances' : 'under our rules'}${why.size ? `; left out: ${[...why].map(([k, n]) => `${n} ${k}`).join(', ')}` : ''}.`)
    return out.sort((a, b) => b.edgePp - a.edgePp).slice(0, LIST * 3)
  }

  // The API's slips and pairs as parlays, under our rules (combos/slips.ts):
  // the same chance the NFL slips bot sees on the same slip.
  private nflMaps: Record<string, NflMarketMap> = {}
  private matchups = new Map<string, string>()
  private async slipParlays(now: number, record: RecordShift, bought: Set<string>, notes: string[], all = false): Promise<Parlay[]> {
    let body: unknown
    try { body = await lazyedge.nflSuggested() } catch (err) { notes.push(`Lazy Edge's slips could not be read: ${(err as Error).message.slice(0, 120)}`); return [] }
    const { total, ruled, skipped } = await ruledSlips({ body, gameCode: (id) => nflGameCodeFrom(this.nflMaps, id, now), kalshi: this.kalshi, record, limit: 30, bookSlot: () => wait(60), raw: all })
    const out: Parlay[] = []
    for (const r of ruled) {
      const legs: PickLeg[] = r.legs.map((l, i) => {
        const s = r.slip.legs[i]!
        const kick = this.nflMaps[s.gameId]?.kickoff ? Date.parse(String(this.nflMaps[s.gameId]!.kickoff)) : NaN
        return {
          id: `${l.contract}:${l.side}`, sport: 'NFL', gameId: s.gameId, gameCode: kalshiGameCode(l.contract) ?? '', matchup: this.matchups.get(s.gameId) ?? s.gameId,
          startsAt: Number.isFinite(kick) ? kick : null, player: s.player, stat: s.stat, over: l.side === 'yes', line: l.floor,
          contract: l.contract, side: l.side, rawP: s.pSide, ourP: l.ourP, honest: r.notes[i] ?? [], askC: l.askC, edgePp: Math.round(l.edgePp * 100) / 100
        }
      })
      const p: Parlay = { ...parlayOf(legs, r.chance), source: 'lazy_edge', name: r.slip.name }
      if (p.edgePp > 0 && !bought.has(`combo:${p.id}`) && !out.some((x) => x.id === p.id)) out.push(p)
    }
    const why = new Map<string, number>()
    for (const k of skipped) why.set(k.outcome, (why.get(k.outcome) ?? 0) + 1)
    const words: Record<string, string> = { unmapped: 'no Kalshi market', no_price: 'no Kalshi ask', rules: 'a leg past our rules', unpriced: 'not priced on our chances' }
    notes.push(`Lazy Edge's slips and pairs: ${total} read, ${out.length} with an edge ${all ? 'on the feed\'s own chances' : 'under our rules'}${why.size ? `; left out: ${[...why].map(([k, n]) => `${n} ${words[k] ?? k}`).join(', ')}` : ''}. The NFL slips bot sees the same chances.`)
    return out.sort((a, b) => b.edgePp - a.edgePp).slice(0, LIST * 3)
  }

  // Takes a bought parlay off every list.
  private forget(parlayId: string): void {
    this.parlays.delete(parlayId)
    for (const [k, list] of this.full) this.full.set(k, list.filter((p) => p.id !== parlayId))
  }

  // Every NFL game still to kick off, read from its board.
  private async nflLegs(now: number, notes: string[]): Promise<PickLeg[]> {
    const edges = await lazyedge.nflEdges()
    const maps = nflMarketMaps(edges)
    this.nflMaps = maps
    const games: any[] = Array.isArray(edges) ? edges : edges?.games ?? edges?.edges ?? []
    for (const g of games) if (g?.game_id) this.matchups.set(String(g.game_id), matchupOf(g) ?? String(g.game_id))
    const out: PickLeg[] = []
    let failed = 0
    for (const g of games) {
      const id = String(g?.game_id ?? '')
      const m = maps[id]
      const kick = m?.kickoff ? Date.parse(String(m.kickoff)) : NaN
      if (!id || !Number.isFinite(kick) || kick <= now || /IN_PROGRESS|HALFTIME|FINAL/i.test(String(m?.status ?? g?.status ?? ''))) continue
      try {
        const res = await lazyedge.nflBoard(id)
        out.push(...nflBoardLegs({ gameId: id, matchup: matchupOf(g) ?? id, startsAt: kick }, res?.rows))
      } catch { failed++ }
    }
    if (failed) notes.push(`${failed} NFL ${failed === 1 ? 'board' : 'boards'} could not be read.`)
    return out
  }

  // Same game NFL parlays priced together by the API. One it cannot price is
  // dropped: multiplying legs that move together would overstate the chance.
  private async priceNfl(parlays: Parlay[], notes: string[]): Promise<Parlay[]> {
    const out: Parlay[] = []
    let dropped = 0
    for (const p of parlays) {
      if (!sameGame(p.legs)) { out.push(p); continue }
      const priced = await this.nflChance(p.legs)
      if (priced === null) { dropped++; continue }
      out.push(parlayOf(p.legs, priced))
    }
    if (dropped) notes.push(`${dropped} same game ${dropped === 1 ? 'parlay' : 'parlays'} left out: the API could not price the legs together.`)
    return out
  }

  private async nflChance(legs: PickLeg[]): Promise<number | null> {
    try { return pricedChance(await lazyedge.nflParlayPrice(nflPriceBody(legs))) } catch { return null }
  }

  // The parlay with the next best leg added, priced as the board's are.
  async addLeg(parlayId: string): Promise<Parlay | { error: string }> {
    const p = this.parlays.get(parlayId)
    if (!p) return { error: 'That parlay is gone; refresh the list.' }
    // A parlay from Show filtered out grows from that list, on the feed's own
    // chances, and says again what our rules make of it.
    const mode: PickerMode = p.rulesNote !== undefined ? 'all' : 'rules'
    const board = await this.board(p.sport, false, mode)
    const l = nextLeg(p, board.legs)
    if (!l) return { error: 'No other leg fits this parlay.' }
    const legs = [...p.legs, l]
    // An NBA leg is always on another game, so it multiplies onto whatever
    // the parlay's chance already holds, a same game pair's lift included.
    let next = p.sport === 'NBA' && p.chanceBy === 'lazy_edge' ? parlayOf(legs, p.chance * l.ourP) : parlayOf(legs)
    if (p.sport === 'NFL' && sameGame(legs)) {
      const c = await this.nflChance(legs)
      if (c === null) return { error: `The API could not price ${legTitle(l)} with these legs.` }
      next = parlayOf(legs, c)
    }
    if (mode === 'all') {
      const calib = calibrate(ledger.tickets(90))
      const v = rulesVerdict(next, (side, rawP) => recordShift(calib, 'PROP', side, rawP))
      next = { ...next, recommended: false, outside: !v.passes, rulesNote: v.note }
    }
    this.parlays.set(next.id, next)
    return next
  }

  // â”€â”€ A real price â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Asks Kalshi's makers for a quote and holds the best one that adds up for
  // a short while, so Buy takes exactly the price shown.
  async price(parlayId: string, budgetUsd: number): Promise<PickPriceResult> {
    const fail = (why: string): PickPriceResult => ({ ok: false, parlayId, why })
    const p = this.parlays.get(parlayId)
    if (!p) return fail('That parlay is gone; refresh the list.')
    if (p.legs.some((l) => l.startsAt !== null && l.startsAt <= Date.now())) return fail('A leg\'s game has started; pregame parlays only.')
    if (!this.kalshi.configured()) return fail('Add a Kalshi key in Settings, Keys to get a price.')
    const pricing = readComboPricing()
    if (pricing.disabled) return fail(`Live combos are off: ${pricing.disabled}`)
    if (!(budgetUsd >= 1)) return fail('Set at least $1 a combo.')
    this.rfqTimes = this.rfqTimes.filter((t) => Date.now() - t < 3_600_000)
    if (this.rfqTimes.length >= RFQ_PER_HOUR) return fail(`${RFQ_PER_HOUR} prices asked for in the last hour; Kalshi's makers are given a rest. Try again shortly.`)
    this.rfqTimes.push(Date.now())
    await this.release(parlayId)

    const probe = !pricing.confirmed
    let rfq: string | null = null
    try {
      const found = await this.kalshi.comboCollection(p.legs.map((l) => l.contract))
      if ('missing' in found) return fail(`Kalshi offers no combo with these legs: ${found.missing.join(', ')}`)
      const market = await this.kalshi.createCombo(found.ticker, p.legs.map((l, i) => ({ contract: l.contract, event: found.events[i]!, side: l.side })))
      const ask = probe ? 1 : comboRfqContracts(budgetUsd, p.chance, 0, MAX_CONTRACTS)
      if (ask < 1) return fail(`Not one contract fits $${budgetUsd} at our ${(p.chance * 100).toFixed(1)}%.`)
      rfq = await this.kalshi.createRfq(market, { contracts: ask })
      let best: ReturnType<typeof bestQuote<{ id: string; yesBidC: number; noBidC: number; contracts: number }>> = null
      let seen: { id: string; yesBidC: number; noBidC: number; contracts: number }[] = []
      for (let i = 0; i < QUOTE_WAIT_S && !best; i++) {
        await wait(1000)
        seen = await this.kalshi.rfqQuotes(rfq)
        // Checked against what the legs moving together are worth, not the
        // legs alone, or a fair quote on a correlated parlay reads as too high.
        best = bestQuote(seen, p.legsPriceC, pricing.confirmed, p.estimateC)
      }
      if (!best) {
        if (!seen.length) return fail(`No maker answered within ${QUOTE_WAIT_S}s. Long shots and one contract requests often get no quote; try again closer to the game, or a likelier parlay.`)
        const q = seen[0]!
        return fail(`${seen.length} ${seen.length === 1 ? 'quote' : 'quotes'} came back but none adds up, so none is offered: ${quotePrice(q.yesBidC, q.noBidC, p.legsPriceC, pricing.confirmed, p.estimateC).why}.`)
      }
      const priceC = best.price.buyYesC!
      const contracts = Math.floor(best.quote.contracts)
      const feeUsd = kalshiFee(priceC / 100, contracts)
      const quote: PickQuote = {
        parlayId, priceC, contracts, costUsd: Math.round(contracts * priceC) / 100, feeUsd: Math.round(feeUsd * 100) / 100,
        edgePp: Math.round((p.chance * 100 - priceC - kalshiFee(priceC / 100, 1) * 100) * 10) / 10,
        payoutUsd: contracts, probe, expiresAt: Date.now() + QUOTE_HOLD_MS,
        why: `${best.price.why}${probe ? '; one contract until a live fill confirms how quotes read' : ''}`
      }
      const kept = rfq
      rfq = null
      const timer = setTimeout(() => void this.release(parlayId), QUOTE_HOLD_MS)
      this.held.set(parlayId, { quote, rfq: kept, quoteId: best.quote.id, market, reading: best.price.reading!, parlay: p, timer })
      return { ok: true, quote }
    } catch (err) {
      return fail((err as Error).message.slice(0, 200))
    } finally {
      if (rfq) await this.kalshi.deleteRfq(rfq).catch(() => {})
    }
  }

  // Lets a held quote go: its request is withdrawn on Kalshi.
  async release(parlayId: string): Promise<void> {
    const h = this.held.get(parlayId)
    if (!h) return
    this.held.delete(parlayId)
    clearTimeout(h.timer)
    await this.kalshi.deleteRfq(h.rfq).catch(() => {})
  }

  // What Buy would take, from the quotes held here and never from the page,
  // for the confirmation the main process shows before any money moves.
  // The snapshot is each parlay's quote id as shown: Buy takes only those
  // exact quotes, so a price asked for again while a buy runs is never taken
  // unconfirmed, and one that had expired is not bought at all.
  heldSummary(parlayIds: string[]): { lines: string[]; totalUsd: number; snapshot: Record<string, string> } {
    const lines: string[] = []
    const snapshot: Record<string, string> = {}
    let totalUsd = 0
    for (const id of parlayIds) {
      const h = this.held.get(id)
      if (!h || Date.now() > h.quote.expiresAt) { lines.push('A parlay whose price has expired (it will not be bought)'); continue }
      const cost = h.quote.costUsd + h.quote.feeUsd
      totalUsd += cost
      snapshot[id] = h.quoteId
      lines.push(`${h.parlay.outside ? 'OUTSIDE OUR RULES: ' : ''}${h.parlay.legs.map(legTitle).join(' + ')}: ${h.quote.contracts} at ${h.quote.priceC}c, about $${cost.toFixed(2)}`)
    }
    return { lines, totalUsd, snapshot }
  }

  // â”€â”€ Buy â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Live money, on the trader's Buy only. Each parlay is bought in turn at
  // the quote held for it; one that fails says why and the rest go on.
  async buy(parlayIds: string[], budgetUsd: number, confirmed: Record<string, string>): Promise<PickBuyResult[]> {
    const out: PickBuyResult[] = []
    for (const id of parlayIds) {
      // Only the exact quote the trader confirmed.
      if (!confirmed[id] || this.held.get(id)?.quoteId !== confirmed[id]) {
        out.push({ parlayId: id, ok: false, detail: confirmed[id] ? 'The price changed after you confirmed; nothing was bought. Confirm the new price.' : 'The price had expired when you confirmed; nothing was bought.' })
        continue
      }
      const r = await this.buyOne(String(id), budgetUsd)
      if (r.ok) this.forget(r.parlayId)
      out.push(r)
    }
    return out
  }

  private async buyOne(parlayId: string, budgetUsd: number): Promise<PickBuyResult> {
    const no = (detail: string): PickBuyResult => ({ parlayId, ok: false, detail })
    const h = this.held.get(parlayId)
    if (!h || Date.now() > h.quote.expiresAt) return no('The price expired; get a new price first.')
    const { quote, parlay: p } = h
    const account = settingsStore.account()
    if (!terms.status().accepted) return no('The terms need accepting first.')
    if (account.killSwitch) return no('The kill switch is on; no live orders go out.')
    const pricing = readComboPricing()
    if (pricing.disabled) return no(`Live combos are off: ${pricing.disabled}`)
    if (quote.probe && quote.contracts !== 1) return no('Until a live fill confirms how quotes read, only a one contract quote is taken.')
    const all = ledger.active(2)
    if (all.some((t) => t.comboAccept && t.status === 'resting')) return no('An earlier combo is still waiting for its fill; try again once it settles.')
    const cap = quote.probe ? Math.max(budgetUsd, 1) : budgetUsd
    if (quote.costUsd > cap + 0.01) return no(`The quote costs $${quote.costUsd.toFixed(2)}, over the $${cap} a combo.`)
    const room = account.accountMaxOpenExposureUsd - openCost(all.filter((t) => t.venue !== 'paper'))
    if (quote.costUsd > room + 0.01) return no(`That would pass the account's $${account.accountMaxOpenExposureUsd} open limit ($${Math.max(0, room).toFixed(2)} left).`)
    const cash = (await this.kalshi.state()).balanceUsd ?? 0
    if (quote.costUsd + quote.feeUsd > cash) return no(`Kalshi shows $${cash.toFixed(2)} cash, short of $${(quote.costUsd + quote.feeUsd).toFixed(2)}.`)
    // The quote must still be there at the same price.
    const live = (await this.kalshi.rfqQuotes(h.rfq).catch(() => [])).find((q) => q.id === h.quoteId)
    if (!live) { await this.release(parlayId); return no('The maker withdrew that quote; get a new price.') }

    const titles = p.legs.map(legTitle).join(' + ')
    const key = `combo:${p.legs.map((l) => `${l.contract}:${l.side}`).sort().join('+')}`
    const now = Date.now()
    const base: Ticket = {
      id: `${createHash('sha256').update(`${PICKER_ID}|${key}|${tradingDay(now)}`).digest('hex').slice(0, 32)}-${now.toString(36)}`,
      botId: PICKER_ID, botName: PICKER_NAME, signalKey: key, gameId: `combo:${p.legs.map((l) => l.gameId).join('+')}`, title: `Combo: ${titles}`,
      venue: 'kalshi', priceSource: 'kalshi', contract: h.market, side: 'yes',
      contracts: quote.contracts, limitPriceC: Math.round(quote.priceC), evCents: quote.edgePp,
      costUsd: 0, status: 'filled', filledContracts: 0, avgFillC: null, feeUsd: 0, pnlUsd: null, venueOrderId: null,
      createdAt: now, updatedAt: now,
      why: `Picked by hand: ${p.legs.length} legs, our chance ${(p.chance * 100).toFixed(1)}% by ${p.chanceBy === 'lazy_edge' ? 'Lazy Edge, legs priced together' : 'the legs multiplied'}, legs ${p.legsPriceC}c one by one`,
      audit: [`quote ${quote.why}`, `reading ${h.reading}${pricing.confirmed ? ' (confirmed)' : ' (not yet confirmed by a live fill)'}`, ...p.legs.map((l) => `leg ${l.side.toUpperCase()} ${l.contract} at ${l.askC}c, ours ${(l.ourP * 100).toFixed(1)}%`)],
      error: null, exit: null,
      legs: p.legs.map((l) => ({ contract: l.contract, side: l.side, gameId: l.gameId }))
    }
    const acceptedAt = Date.now()
    let acceptError: string | null = null
    this.held.delete(parlayId)
    clearTimeout(h.timer)
    try { await this.kalshi.acceptQuote(h.rfq, h.quoteId, acceptSideFor(h.reading)) } catch (err) { acceptError = (err as Error).message.slice(0, 160) }
    // An accept whose answer is lost may still have filled, so the fills are
    // read either way, as for a bot's combo.
    let rows: Awaited<ReturnType<KalshiVenue['fillsSince']>> = []
    let last = -1
    for (let i = 0; i < 12; i++) {
      await wait(1000)
      rows = await this.kalshi.fillsSince(h.market, acceptedAt).catch(() => [])
      const n = rows.reduce((s, f) => s + f.contracts, 0)
      if (n >= quote.contracts || (n > 0 && n === last)) break
      last = n
    }
    const accept = { at: acceptedAt, reading: h.reading, expectedC: quote.priceC }
    if (!rows.length) {
      const t: Ticket = { ...base, status: 'resting', comboAccept: accept, error: acceptError ? `accept answer lost: ${acceptError}` : null }
      ledger.append({ type: 'ticket', ticket: t })
      this.supervisor.emit('ticket', t)
      const detail = acceptError ? `Kalshi did not answer the accept (${acceptError}); its fills are watched while the engine runs.` : 'Accepted; no fill yet. Its fills are watched while the engine runs, for up to 30 minutes.'
      this.supervisor.log(PICKER_ID, PICKER_NAME, base.title, 'combo_waiting', detail)
      if (!acceptError) this.track.pick(p, 'bought', quote.priceC)
      return { parlayId, ok: !acceptError, detail }
    }
    this.supervisor.recordComboFills({ ...base, comboAccept: accept }, rows)
    this.track.pick(p, 'bought', quote.priceC)
    const n = rows.reduce((s, f) => s + f.contracts, 0)
    return { parlayId, ok: true, detail: `Bought ${n} at ${quote.priceC}c.` }
  }
}
