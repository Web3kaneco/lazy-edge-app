// The combo picker in the main process (2026-12-03): pregame player prop
// parlays built from the API, priced on Kalshi by a real request for quote
// when the trader asks, and bought live only on the trader's own Buy. Not a
// bot: it never buys by itself, and every live guard a bot's combo passes,
// this passes too (the kill switch, the terms, the open limit, the cash, one
// waiting combo at a time, one contract until a fill confirms how quotes read).
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { acceptSideFor, bestQuote, comboRfqContracts, quotePrice, type QuoteReading } from '@shared/combos'
import { tradingDay } from '@shared/day'
import { calibrate, recordShift } from '@shared/honest'
import {
  allLegs, buildParlays, candidateLegs, COMBO_RISK, growParlays, honestLegs, LEG_RULES, legTitle, nextLeg, nflBoardLegs, nflPriceBody, parlayOf, pricedApart, PRICED_APART, pricedChance, sameGame, usableLegs,
  type ComboRisk, type Parlay, type ParlaySport, type PickBuyResult, type PickerBoard, type PickLeg, type PickPriceResult, type PickQuote
} from '@shared/parlays'
import { lazyedge } from '../data/lazyedge'
import { matchupOf, nbaGameSides, nbaSpreadLadder, nflMarketMaps, type NflMarketMap } from '../data/normalize'
import type { Signal } from '@shared/signal'
import { teamLegs, teamParlays, type TeamKind } from '@shared/teamcombos'
import { kalshiGameCode, kalshiRungs, mapLeg, NFL_PROP_SERIES, nflPairs, nflSlips, type KalshiRung, type SlipLeg } from '@shared/nflcombos'
import { flipToUnders, gameStacks, totalLean, type TotalLean } from '@shared/nflstack'
import { gameCodeOf, rawLegs, recommend, rulesVerdict, type PickerMode, type RecordShift } from '@shared/parlays'
import type { Crowd } from '@shared/legrade'
import { fairChance, makerEstimateC, makerRatio, maxPriceC, MF, mfRows, mfWords, nflPairSense, pairSense, playerFacts, pricePair, sideMid, type MfLeg, type MfPriced, type MfRow, type QuoteRecord } from '@shared/marketfirst'
import { keepSample } from '../store/samples'
import { v2Read, v2Verdict } from '@shared/combov2'
import { nflGameCodeFrom, priceFault, ruledSlips } from './slips'
import { ComboTrack } from './track'
import { kalshiFee } from '../rules/fees'
import { readComboPricing, type Supervisor } from '../bots/supervisor'
import { isOpen, ledger, type Ticket } from '../store/ledger'
import { settingsStore } from '../store/settings'
import { terms } from '../store/terms'
import type { KalshiVenue } from '../venues/kalshi'

// Who a combo bought through the picker is booked to when it is not the
// trader's own pick (the combo hunter).
export interface ComboBuyer { id: string; name: string; why: string }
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

// Pairs worth a price check first, best edge at the maker's likely ask first;
// the ones makers likely price above their worth last.
const byWorth = (a: Parlay, b: Parlay): number => Number(Boolean(a.pricedOut)) - Number(Boolean(b.pricedOut)) || b.edgePp - a.edgePp || b.chance - a.chance
const worthNote = (ps: Parlay[]): string => {
  const out = ps.filter((p) => p.pricedOut).length
  const fromRecord = ps.some((p) => p.makerFrom === 'record')
  return `${ps.length - out} worth a price check, ${out} that makers likely price above their worth (${fromRecord ? 'from your own quotes for that kind of pair' : 'makers usually charge for the whole link and a little more'}).`
}

const openCost = (ts: Ticket[]): number => ts.filter((t) => isOpen(t) && t.status !== 'dry_run').reduce((s, t) => s + t.costUsd, 0)
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export class ComboPicker {
  private boards = new Map<string, PickerBoard>()
  private parlays = new Map<string, Parlay>()
  private held = new Map<string, Held>()
  private rfqTimes: number[] = []
  private building = new Map<string, Promise<PickerBoard>>()

  readonly track: ComboTrack
  // Set once the request log runs (combos/requestLog.ts).
  crowdOf?: (legs: { contract: string; side: 'yes' | 'no' }[]) => Crowd | null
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
  // `kind` is player props (the default) or team lines: moneyline, spread or
  // both (shared/teamcombos.ts).
  async board(sport: ParlaySport, force = false, mode: PickerMode = 'rules', limit = LIST, kind: 'props' | TeamKind = 'props', risk: ComboRisk = 'low'): Promise<PickerBoard> {
    const key = `${sport}|${mode}|${kind}|${risk}`
    const kept = this.boards.get(key)
    if (!force && kept && Date.now() - kept.at < BOARD_TTL_MS) return this.view(key, limit)
    const running = this.building.get(key)
    if (running) { await running; return this.view(key, limit) }
    const p = (kind === 'props' ? this.build(sport, mode, risk) : this.buildTeams(sport, mode, kind, risk)).finally(() => this.building.delete(key))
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
    // The Stack leads, every game, as the trader's own play.
    const ordered = b.mode === 'all' ? left : [...left.filter((p) => p.source === 'stack'), ...recommend(left.filter((p) => p.source !== 'stack'))]
    const shown = ordered.slice(0, Math.max(1, limit))
    // Every combo shown is recorded once a day, played or not.
    this.track.record(shown, b.mode ?? 'rules')
    // Today's crowd on each card, read fresh each time the list is shown.
    const crowd = (p: Parlay): Parlay => { const c = this.crowdOf?.(p.legs); return c ? { ...p, crowd: c } : p }
    return { ...b, parlays: shown.map(crowd), more: Math.max(0, ordered.length - limit) }
  }

  // â”€â”€ Not for me â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // The trader's own no to a combo (2026-12-03: "mark a combo as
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

  private async build(sport: ParlaySport, mode: PickerMode, risk: ComboRisk): Promise<PickerBoard> {
    if (sport === 'NBA') return this.buildMarketFirst(mode, risk)
    const R = COMBO_RISK[risk]
    const now = Date.now()
    const notes: string[] = []
    const all = mode === 'all'
    const raw = await this.nflLegs(now, notes)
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
    // Grown to the trader's risk, long shots under its floor left out.
    let parlays = growParlays(buildParlays(pool, LIST * 4), pool, R.maxLegs).filter((p) => !bought.has(`combo:${p.id}`) && p.chance >= R.minChance)
    // Same game NFL parlays each cost an API call to price; the best 24 only.
    if (sport === 'NFL') parlays = await this.priceNfl(parlays.slice(0, LIST * 2), notes)
    parlays = parlays.sort((a, b) => b.edgePp - a.edgePp).map((p) => ({ ...p, source: 'built' as const }))
    // The API's own slips and same game pairs, the ones the NFL slips bot
    // buys, under the same rules, listed first.
    const record: RecordShift = (side, rawP) => recordShift(calib, 'PROP', side, rawP)
    let suggested: unknown = null
    let readError: string | null = null
    try { suggested = await lazyedge.nflSuggested(); keepSample('nfl-suggested', suggested, now) } catch (err) { readError = (err as Error).message.slice(0, 120) }
    const slips = readError ? (notes.push(`LazyEdge's slips and pairs could not be read: ${readError}`), []) : await this.slipParlays(suggested, now, record, bought, notes, all)
    // The feed's linked pairs, market first, the way the NBA pairs are read.
    const pairs = readError ? [] : await this.nflMarketFirst(suggested, now, all, bought, notes, risk)
    // The Stack for every game, the trader's own play, first.
    const stacks = readError || all ? [] : await this.nflStacks(suggested, now, bought, notes)
    parlays = all
      // Never recommended; each says what our rules make of it.
      ? [...pairs, ...[...slips, ...parlays].map((p) => { const v = rulesVerdict(p, record); return { ...p, recommended: false, outside: !v.passes, rulesNote: v.note } }).sort((a, b) => b.edgePp - a.edgePp)]
      // Combo system v2 (2026-12-09): the feed's slips and the parlays built
      // from its own leg chances went 0 for 31 shown and lost on every one
      // bought; they show only under Show filtered out. The list is the
      // market first pairs and the Stack, priced at Kalshi's own mids.
      : [...stacks, ...pairs]
    if (!all && slips.length + parlays.length) notes.push(`${slips.length + parlays.length} slips and built parlays priced on the feed's own chances are left out (combo system v2: they hit far less often than those chances said). Show filtered out lists them.`)
    // A pair the slips rules also passed shows once, market first.
    parlays = parlays.filter((p, i, xs) => xs.findIndex((x) => x.id === p.id) === i)
    if (all) notes.unshift('Showing what our rules filter out, on the feed\'s own chances, not cut. These are not recommendations; each says what our rules make of it.')
    // What happened to every prop, in one line, so an empty list says why.
    const gap = (l: PickLeg): number => l.rawP * 100 - l.askC
    const inBand = raw.filter((l) => gap(l) >= LEG_RULES.minGapPp && gap(l) <= LEG_RULES.maxGapPp).length
    const over = raw.filter((l) => gap(l) > LEG_RULES.maxGapPp).length
    const game = sport === 'NFL' ? 'kickoff' : 'tip'
    notes.unshift(!raw.length
      ? `No ${sport} props with a Kalshi market before ${game} right now.`
      : `${raw.length} props read: ${inBand} ${inBand === 1 ? 'is' : 'are'} ${LEG_RULES.minGapPp} to ${LEG_RULES.maxGapPp} points over the Kalshi ask, ${over} over ${LEG_RULES.maxGapPp} (left out as model error), the rest under ${LEG_RULES.minGapPp} (left out, they lose). ${pool.length} ${pool.length === 1 ? 'leg keeps' : 'legs keep'} an edge at the live price after the record's cut.${noBook ? ` ${noBook} had no ask on Kalshi.` : ''}`)
    if (raw.length && !parlays.length) notes.push(pool.length < 2 ? 'Not enough legs pass our rules for a parlay right now. Prices move toward the game; refresh later.' : 'No two of those legs fit together right now.')
    for (const p of parlays) this.parlays.set(p.id, p)
    const board: PickerBoard = { sport, mode, at: now, parlays: [], legs: pool, notes }
    this.boards.set(`${sport}|${mode}|props|${risk}`, board)
    this.full.set(`${sport}|${mode}|props|${risk}`, parlays)
    return board
  }

  // ── Market first, NBA (shared/marketfirst.ts) ───────────────────────────
  // Lazy Edge's same game pairs, each leg at Kalshi's own mid, kept only when
  // the link makes sense for the player, both legs sit near his line, and the
  // fair chance is 25% or better. Show filtered out lists what was left out,
  // each with why. Combos on different games are left out: on Kalshi's own
  // prices they carry no edge to find.
  private async buildMarketFirst(mode: PickerMode, risk: ComboRisk): Promise<PickerBoard> {
    const R = COMBO_RISK[risk]
    const now = Date.now()
    const all = mode === 'all'
    const notes: string[] = []
    const finish = (parlays: Parlay[]): PickerBoard => {
      for (const p of parlays) this.parlays.set(p.id, p)
      const board: PickerBoard = { sport: 'NBA', mode, at: now, parlays: [], legs: [], notes }
      this.boards.set(`NBA|${mode}|props|${risk}`, board)
      this.full.set(`NBA|${mode}|props|${risk}`, parlays)
      return board
    }
    let body: unknown
    try { body = await lazyedge.nbaCombos() } catch (err) { notes.push(`LazyEdge's NBA pairs could not be read: ${(err as Error).message.slice(0, 120)}`); return finish([]) }
    keepSample('nba-combos', body, now)
    const props = await lazyedge.nbaProps().catch(() => [])
    const rows = mfRows(body).filter((r) => r.startsAt === null || r.startsAt > now)
    const facts = playerFacts(rows, props)
    const history = this.quotes()
    const bought = this.boughtKeys()
    const why = new Map<string, number>()
    // Reasons counted in short words for the note.
    const REASONS: [RegExp, string][] = [[/make sense/, 'the link does not make sense for the player'], [/simulation runs/, 'too few simulation runs'], [/two sided/, 'no two sided Kalshi book'], [/wide/, 'a book too wide'], [/main line/, 'a leg more than a rung from the main line'], [/line/, 'a leg away from the player\'s line'], [/nested/, 'nested'], [/floor/, `fair chance under ${Math.round(MF.minChance * 100)}%`]]
    const skip = (w: string): void => { const k = REASONS.find(([re]) => re.test(w))?.[1] ?? w; why.set(k, (why.get(k) ?? 0) + 1) }
    // The feed's Kalshi book is the YES side's; a NO leg reads it the other way.
    const feedBook = (l: MfLeg): { mid: number; spreadC: number; askC: number } | null => {
      if (l.mid === null || l.askC === null || l.bidC === null) return null
      const spreadC = Math.round((l.askC - l.bidC) * 100) / 100
      return { mid: l.mid, spreadC, askC: l.side === 'yes' ? l.askC : Math.round((100 - l.bidC) * 100) / 100 }
    }
    const out: Parlay[] = []
    const left: Parlay[] = []
    // First on the feed's own books, to choose which pairs earn a live read.
    const sensible: { r: MfRow; sense: string; fair: number }[] = []
    for (const r of rows) {
      if (bought.has(`combo:${r.key}`)) continue
      const s = pairSense(r, facts)
      const v = pricePair(r, r.legs.map(feedBook), null, R)
      if (!s.ok) { skip('make sense'); if (all) left.push(this.mfParlay(r, s.why, v.priced ?? null, r.legs.map(feedBook), history, `Left out: ${s.why}.`)); continue }
      // A stale feed book can be off by a few cents; the live read decides.
      if (!v.ok && v.priced && v.priced.fair < R.minChance - 0.05) { skip(v.why); if (all) left.push(this.mfParlay(r, s.why, v.priced, r.legs.map(feedBook), history, `Left out: ${v.why}.`)); continue }
      sensible.push({ r, sense: s.why, fair: v.priced?.fair ?? 0 })
    }
    const books = new Map<string, { mid: number; spreadC: number; askC: number } | null>()
    const bookOf = async (l: MfLeg): Promise<{ mid: number; spreadC: number; askC: number } | null> => {
      const k = `${l.ticker}:${l.side}`
      if (!books.has(k)) {
        const q = await this.kalshi.quote(l.ticker, l.side).catch(() => null)
        await wait(60)
        const m = sideMid(q)
        books.set(k, m && q?.ask != null ? { ...m, askC: Math.round(q.ask * 10000) / 100 } : null)
      }
      return books.get(k)!
    }
    for (const { r, sense } of sensible.sort((a, b) => b.fair - a.fair).slice(0, 30)) {
      const live = [await bookOf(r.legs[0]!), await bookOf(r.legs[1]!)]
      const ratio = makerRatio(history, r.type)?.ratio ?? null
      const v = pricePair(r, live, ratio, R)
      if (!v.ok) { skip(v.why); if (all) left.push(this.mfParlay(r, sense, v.priced ?? null, live, history, `Left out: ${v.why}.`)); continue }
      out.push(this.mfParlay(r, sense, v.priced, live, history))
    }
    // Never the same player in two shown pairs: one bad night sinks one combo.
    const seen = new Set<string>()
    const shown = out.sort(byWorth).filter((p) => { const k = p.legs[0]!.player.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true })
    const sensibleN = rows.length - (why.get('the link does not make sense for the player') ?? 0)
    notes.push(`Market first: ${rows.length} same game pairs read from LazyEdge, ${sensibleN} make sense for the player, ${shown.length} near the line with a fair chance of ${Math.round(R.minChance * 100)}% or better at Kalshi's own prices.${why.size ? ` Left out: ${[...why].map(([k, n]) => `${n} ${k}`).join('; ')}.` : ''}`)
    notes.push(worthNote(shown))
    notes.push(`Each leg counts at Kalshi's own price, and the measured link is counted in full. A quote up to ${MF.fairBandC}c over fair is a fair price and Buy is offered; ${MF.minBuyEdgePp} points under fair after the fee is an edge. Combos on different games are left out: on Kalshi's own prices they carry no edge.`)
    if (all) notes.unshift('Showing the pairs market first left out, each with why. None of these is offered for Buy as a recommendation.')
    return finish(all ? left.sort((a, b) => b.chance - a.chance).slice(0, 36) : shown)
  }

  // One market first pair as a parlay: each leg at Kalshi's mid, the chance
  // fair, the estimate what makers usually ask (or, with no record yet, the
  // most worth paying, so the record grades it at that price).
  private mfParlay(r: MfRow, sense: string, priced: MfPriced | null, books: ({ mid: number; spreadC: number; askC: number } | null)[], history: QuoteRecord[], leftNote?: string, sport: ParlaySport = 'NBA'): Parlay {
    const code = gameCodeOf(r.legs[0]!.ticker)
    const legs: PickLeg[] = r.legs.map((l, i) => {
      const b = books[i] ?? null
      const mid = b?.mid ?? l.mid ?? 0.5
      const askC = b?.askC ?? l.askC ?? Math.round(mid * 100)
      return {
        id: `${l.ticker}:${l.side}`, sport, gameId: r.gameId, gameCode: code, matchup: r.matchup || code, startsAt: r.startsAt,
        player: r.player, stat: r.type, over: l.side === 'yes', line: l.rung ?? 0, contract: l.ticker, side: l.side,
        rawP: mid, ourP: mid, honest: [b ? `Kalshi ${(askC - b.spreadC).toFixed(0)}c bid, ${askC.toFixed(0)}c ask, so ${(mid * 100).toFixed(1)}%` : 'from the feed\'s last Kalshi book'],
        askC, edgePp: Math.round((mid * 100 - askC) * 100) / 100, label: `${l.side === 'no' ? 'NO: ' : ''}${l.label}`
      }
    })
    const fair = priced?.fair ?? fairChance(legs.map((l) => l.ourP), r.lift)
    const base = parlayOf(legs, fair)
    const maxC = priced?.maxC ?? maxPriceC(fair)
    // What makers likely ask, before anyone presses Get price (2026-12-06:
    // every receiver pair priced came back over what it was worth).
    const rec = makerRatio(history, r.type)
    const maker = priced ? { c: priced.makerC, from: priced.makerFrom } : makerEstimateC(base.legsPriceC, r.lift, rec?.ratio ?? null)
    const estimateC = maker.c
    const est = estimateC / 100
    const edgePp = Math.round((fair - est - kalshiFee(est)) * 1000) / 10
    const words = priced ? mfWords(priced, r.lift, rec?.n ?? 0) : `Fair ${(fair * 100).toFixed(1)}% at the feed's last prices.`
    // Lazy Edge's own chances beside Kalshi's, for the card's grade.
    const ours = r.legs.map((l) => l.ours ?? null)
    const le = ours.every((x): x is number => x !== null && x > 0 && x < 1)
      ? { chance: Math.min(0.99, r.leJoint ?? ours.reduce((a, x) => a * x, 1) * r.lift), legs: ours, market: legs.map((l) => l.ourP), fairC: Math.round(fair * 10000) / 100 }
      : undefined
    return {
      ...base, estimateC, edgePp, ...(le ? { le } : {}), payoutPerUsd: est > 0 ? Math.round((1 / est) * 100) / 100 : 0,
      source: 'market_first', system: 'market_first', pairKind: r.type, feedLift: r.lift, sense, market: priced?.market ?? legs.reduce((a, l) => a * l.ourP, 1), maxPriceC: maxC, words,
      makerFrom: maker.from, pricedOut: !leftNote && estimateC > maxC,
      name: r.why ? `${r.player}: ${r.why}` : r.player,
      ...(leftNote ? { outside: true, recommended: false, rulesNote: leftNote } : {})
    }
  }

  // ── Team lines (2026-12-06, shared/teamcombos.ts) ───────────────────────
  // Pregame moneyline and spread plays from the engine's board, each leg at
  // its live Kalshi ask under the built parlays' leg rules, the record's cut
  // read on the leg's own lane, two or three legs on different games.
  private async buildTeams(sport: ParlaySport, mode: PickerMode, kind: TeamKind, risk: ComboRisk): Promise<PickerBoard> {
    const R = COMBO_RISK[risk]
    const now = Date.now()
    const all = mode === 'all'
    const notes: string[] = []
    // NBA: the board only holds a moneyline when the feed flags a trade or a
    // pick bot is on, and spreads only for a spread bot, so this reads both
    // teams of every game and each game's spread ladder from the feed itself.
    const feed = sport === 'NBA' ? await this.nbaTeamFeed(kind, now, notes) : []
    const raw = teamLegs([...this.supervisor.state.board, ...feed], sport, kind, now)
    // The filtered out view keeps legs with no edge too (2026-12-18: "no edge
    // but still they may work and may want to take them"): every leg in the
    // price band, the best gap first, so the cards show what goes together.
    const first = (all ? raw.filter((l) => l.askC >= LEG_RULES.minAskC && l.askC <= LEG_RULES.maxAskC).sort((a, b) => b.edgePp - a.edgePp) : candidateLegs(raw, now, all)).slice(0, LEGS_READ)
    const legs: PickLeg[] = []
    let noBook = 0
    for (const l of first) {
      const q = await this.kalshi.quote(l.contract, l.side).catch(() => null)
      await wait(60)
      if (!q || q.ask === null) { noBook++; continue }
      const askC = Math.round(q.ask * 10000) / 100
      legs.push({ ...l, askC, edgePp: Math.round((l.rawP * 100 - askC) * 100) / 100 })
    }
    const calib = calibrate(ledger.tickets(90))
    const recordFor = (l: PickLeg): RecordShift => (side, rawP) => recordShift(calib, l.stat === 'moneyline' ? 'MONEYLINE' : 'SPREAD', side, rawP)
    const ruled = all ? allLegs(legs) : legs.flatMap((l) => honestLegs([l], recordFor(l)))
    const pool = all ? ruled.filter((l) => (l.startsAt === null || l.startsAt > now) && l.askC >= LEG_RULES.minAskC && l.askC <= LEG_RULES.maxAskC).sort((a, b) => b.edgePp - a.edgePp) : usableLegs(ruled, now)
    const bought = this.boughtKeys()
    let parlays = teamParlays(pool, LIST * 2, R.maxLegs).filter((p) => !bought.has(`combo:${p.id}`) && p.chance >= R.minChance).map((p) => ({ ...p, source: 'built' as const, teamKind: kind }))
    if (all) parlays = parlays.map((p) => { const v = rulesVerdict(p, recordFor(p.legs[0]!)); return { ...p, recommended: false, outside: !v.passes, rulesNote: v.note } })
    const words = kind === 'both' ? 'moneyline and spread' : kind
    const gap = (l: PickLeg): number => l.rawP * 100 - l.askC
    const inBand = legs.filter((l) => gap(l) >= LEG_RULES.minGapPp && gap(l) <= LEG_RULES.maxGapPp).length
    notes.push(!raw.length
      ? `No pregame ${sport} ${words} plays with a Kalshi contract on the board right now. The engine has to be running, and games still to start.`
      : `${raw.length} pregame ${sport} ${words} plays on the board; ${legs.length} live books read, ${inBand} ${inBand === 1 ? 'is' : 'are'} ${LEG_RULES.minGapPp} to ${LEG_RULES.maxGapPp} points over the Kalshi ask. ${pool.length} ${pool.length === 1 ? 'leg keeps' : 'legs keep'} an edge after the record's cut.${noBook ? ` ${noBook} had no ask on Kalshi.` : ''}`)
    notes.push('Two or three legs, each on a different game, so the chance is the legs multiplied. The edge comes only from our own team chances; on different games the legs do not move together.')
    if (all) notes.unshift("Showing what our rules filter out, on the feed's own chances, not cut. These are not recommendations; each says what our rules make of it.")
    else if (raw.length && !parlays.length) notes.push(pool.length < 2 ? 'Not enough team legs pass our rules for a combo right now. Prices move toward the game; refresh later.' : 'No two of those legs are on different games.')
    for (const p of parlays) this.parlays.set(p.id, p)
    const board: PickerBoard = { sport, mode, at: now, parlays: [], legs: pool, notes }
    this.boards.set(`${sport}|${mode}|${kind}|${risk}`, board)
    this.full.set(`${sport}|${mode}|${kind}|${risk}`, parlays)
    return board
  }

  // Both teams of every NBA game and, for spreads, each game's ladder, read
  // from the feed for the team combos (held a minute: one ladder call a game).
  private teamFeedCache: { at: number; kind: TeamKind; signals: Signal[] } | null = null
  private async nbaTeamFeed(kind: TeamKind, now: number, notes: string[]): Promise<Signal[]> {
    const c = this.teamFeedCache
    if (c && c.kind === kind && now - c.at < 60_000) return c.signals
    const signals: Signal[] = []
    let live: any[] = []
    try { live = await lazyedge.nbaLive() } catch (err) { notes.push(`The NBA feed could not be read: ${(err as Error).message.slice(0, 100)}`); return [] }
    if (kind !== 'spread') signals.push(...nbaGameSides(live, now).signals)
    if (kind !== 'moneyline') {
      for (const row of Array.isArray(live) ? live : []) {
        const tip = row?.tip_time ? Date.parse(String(row.tip_time)) : NaN
        if (!row?.game_id || !(Number.isFinite(tip) && tip > now)) continue
        try {
          const ladder = nbaSpreadLadder(row, await lazyedge.nbaSpreadLadder(String(row.game_id)), now)
          signals.push(...ladder.signals.map((s) => ({ ...s, startsAt: tip })))
        } catch { /* one game's ladder missing leaves the rest */ }
        await wait(60)
      }
    }
    this.teamFeedCache = { at: now, kind, signals }
    return signals
  }

  // ── Market first, NFL (2026-12-06) ──────────────────────────────────────
  // "we should have the NFL combos that are correlated from the
  // feed". The slips rules judge each leg alone and treat the link as already
  // charged by makers, so pairs whose legs sit near Kalshi's price never
  // showed. Read here the way the NBA pairs are: each leg at Kalshi's own mid,
  // the feed's measured link counted in full, near the line, fair 25% or better,
  // and Buy only on a real quote 2 points under fair after the fee.
  private async nflMarketFirst(body: unknown, now: number, all: boolean, bought: Set<string>, notes: string[], risk: ComboRisk): Promise<Parlay[]> {
    const R = COMBO_RISK[risk]
    const pairs = nflPairs(body).filter((p) => p.kickoff === null || p.kickoff > now)
    if (!pairs.length) { notes.push("Market first: LazyEdge sent no linked NFL pairs for games still to kick off."); return [] }
    const history = this.quotes()
    const why = new Map<string, number>()
    const skip = (w: string): void => { why.set(w, (why.get(w) ?? 0) + 1) }
    // Every Kalshi event the pairs need, once.
    const rungs = new Map<string, KalshiRung[]>()
    for (const p of pairs) for (const l of p.legs) {
      const code = nflGameCodeFrom(this.nflMaps, l.gameId, now)
      const series = NFL_PROP_SERIES[l.stat]
      if (!code || !series || rungs.has(`${series}-${code}`)) continue
      const markets = await this.kalshi.eventMarkets(`${series}-${code}`).catch(() => null)
      if (markets) rungs.set(`${series}-${code}`, kalshiRungs(`${series}-${code}`, markets))
    }
    const rows: { r: MfRow; sense: { ok: boolean; why: string }; joint: number }[] = []
    for (const p of pairs) {
      const mapped = p.legs.map((l) => mapLeg(l, nflGameCodeFrom(this.nflMaps, l.gameId, now), (e) => rungs.get(e)))
      if (mapped.some((m) => !m.leg)) { skip('no Kalshi market for a leg'); continue }
      const legs = mapped.map((m) => m.leg!)
      // The link was measured at the feed's line; another rung is another pair.
      if (legs.some((l) => !l.exact)) { skip("no Kalshi rung at the feed's line"); continue }
      const key = legs.map((l) => `${l.contract}:${l.side}`).sort().join('+')
      if (bought.has(`combo:${key}`) || rows.some((x) => x.r.key === key)) continue
      // The quarterback first, for the card's words.
      const order = p.legs.map((l, i) => ({ l, i })).sort((a, b) => Number(b.l.stat === 'pass_yds') - Number(a.l.stat === 'pass_yds'))
      const players = [...new Set(order.map((x) => x.l.player))]
      const r: MfRow = {
        key, type: p.type, why: p.typeWords, player: players.join(' and '), team: p.legs[0]!.team ?? '', gameId: p.gameId,
        matchup: this.matchups.get(p.gameId) ?? p.gameId, startsAt: p.kickoff, lift: p.lift, nBoth: null,
        legs: legs.map((l, i) => ({ ticker: l.contract, side: l.side, label: l.title, rung: l.floor, offset: null, mid: null, askC: null, bidC: null, ours: p.legs[i]!.pSide })),
        leJoint: p.joint
      }
      rows.push({ r, sense: nflPairSense(p.type, players, p.typeWords), joint: p.joint })
    }
    const books = new Map<string, { mid: number; spreadC: number; askC: number } | null>()
    const bookOf = async (l: MfLeg): Promise<{ mid: number; spreadC: number; askC: number } | null> => {
      const k = `${l.ticker}:${l.side}`
      if (!books.has(k)) {
        const q = await this.kalshi.quote(l.ticker, l.side).catch(() => null)
        await wait(60)
        const m = sideMid(q)
        books.set(k, m && q?.ask != null ? { ...m, askC: Math.round(q.ask * 10000) / 100 } : null)
      }
      return books.get(k)!
    }
    const out: Parlay[] = []
    const left: Parlay[] = []
    // Live books for the likeliest 60 that make sense: a Sunday slate sends
    // 400 or more, and legs shared between pairs are read once.
    for (const { r, sense } of rows.filter((x) => x.sense.ok || all).sort((a, b) => b.joint - a.joint).slice(0, 60)) {
      if (!sense.ok) { skip('a kind of pair not checked yet'); left.push(this.mfParlay(r, sense.why, null, [null, null], history, `Left out: ${sense.why}.`, 'NFL')); continue }
      const live = [await bookOf(r.legs[0]!), await bookOf(r.legs[1]!)]
      const v = pricePair(r, live, makerRatio(history, r.type)?.ratio ?? null, R)
      if (!v.ok) {
        skip(v.why.replace(/[\d.]+/g, '#'))
        if (all) left.push(this.mfParlay(r, sense.why, v.priced ?? null, live, history, `Left out: ${v.why}.`, 'NFL'))
        continue
      }
      out.push(this.mfParlay(r, sense.why, v.priced, live, history, undefined, 'NFL'))
    }
    for (const x of rows) if (!x.sense.ok && !all) skip('a kind of pair not checked yet')
    // Never the same player in two shown pairs: one quiet day sinks one combo.
    const seen = new Set<string>()
    const shown = out.sort(byWorth).filter((p) => {
      const names = [...new Set(p.legs.map((l) => l.player.toLowerCase()))]
      if (names.some((n) => seen.has(n))) return false
      names.forEach((n) => seen.add(n))
      return true
    })
    notes.push(`Market first: ${pairs.length} linked NFL pairs read from LazyEdge, ${rows.length} on Kalshi at the feed's line, ${shown.length} near the line with a fair chance of ${Math.round(R.minChance * 100)}% or better at Kalshi's own prices.${why.size ? ` Left out: ${[...why].map(([k, n]) => `${n} ${k}`).join('; ')}.` : ''} Get price asks makers; Buy is offered on a quote up to ${MF.fairBandC}c over fair.`)
    notes.push(worthNote(shown))
    return all ? left.sort((a, b) => b.chance - a.chance).slice(0, 36) : shown
  }

  // ── The Stack, every game (2026-12-07, shared/nflstack.ts) ──────────────
  // The quarterback's passing yards with his top pass catcher's receiving
  // yards, both the same way, for every game still to kick off: the feed's
  // own stack where it sends one, otherwise the way our game total leans.
  // The trader's own play: our chance priced together is shown next to what
  // Kalshi's prices say, Get price asks makers, and a quote over our chance
  // less the fee and 2 points needs Buy anyway.
  private async nflStacks(body: unknown, now: number, bought: Set<string>, notes: string[]): Promise<Parlay[]> {
    const kickOf = (gameId: string): number | null => {
      const k = this.nflMaps[gameId]?.kickoff ? Date.parse(String(this.nflMaps[gameId]!.kickoff)) : NaN
      return Number.isFinite(k) ? k : null
    }
    const stacks = gameStacks(nflPairs(body), nflSlips(body), this.nflLeans).filter((s) => { const k = kickOf(s.gameId); return k === null || k > now })
    if (!stacks.length) { notes.push('The Stack: no game still to kick off has a quarterback and receiver pair with a lean right now.'); return [] }
    const rungs = await this.nflRungs(stacks.flatMap((s) => s.legs), now)
    const out: Parlay[] = []
    let unmapped = 0, noBook = 0
    for (const s of stacks) {
      const mapped = s.legs.map((l) => mapLeg(l, nflGameCodeFrom(this.nflMaps, l.gameId, now), (e) => rungs.get(e)))
      if (mapped.some((m) => !m.leg)) { unmapped++; continue }
      const legs: PickLeg[] = []
      const mids: number[] = []
      for (const [i, m] of mapped.entries()) {
        const leg = m.leg!, sl = s.legs[i]!
        const q = await this.kalshi.quote(leg.contract, leg.side).catch(() => null)
        await wait(60)
        if (!q || q.ask === null) break
        const askC = Math.round(q.ask * 10000) / 100
        mids.push(sideMid(q)?.mid ?? askC / 100)
        legs.push({
          id: `${leg.contract}:${leg.side}`, sport: 'NFL', gameId: s.gameId, gameCode: kalshiGameCode(leg.contract) ?? '', matchup: this.matchups.get(s.gameId) ?? s.gameId,
          startsAt: kickOf(s.gameId), player: sl.player, stat: sl.stat, over: leg.side === 'yes', line: leg.floor, contract: leg.contract, side: leg.side,
          rawP: sl.pSide, ourP: sl.pSide, askC, edgePp: Math.round((sl.pSide * 100 - askC) * 100) / 100, label: leg.title,
          honest: [`LazyEdge's own chance at its line ${sl.line}, not cut by the record`, leg.exact ? "Kalshi's rung is the feed's line" : `Kalshi's nearest rung is ${leg.floor}, a touch easier than the feed's ${sl.line}`]
        })
      }
      if (legs.length !== 2) { noBook++; continue }
      const p = parlayOf(legs, s.joint)
      if (bought.has(`combo:${p.id}`)) continue
      const kalshiFair = fairChance(mids, s.joint / s.product)
      const lean = s.lean.toLowerCase()
      out.push({
        ...p, source: 'stack', recommended: false, maxPriceC: maxPriceC(s.joint), feedLift: s.joint / s.product,
        le: { chance: s.joint, legs: legs.map((l) => l.rawP), market: mids, fairC: Math.round(kalshiFair * 10000) / 100 },
        name: `The Stack: ${s.qb} and ${s.catcher}, both ${lean}`,
        words: `${s.why}. Our chance both hit is ${(s.joint * 100).toFixed(1)}%; Kalshi's own prices, with the link counted, say about ${(kalshiFair * 100).toFixed(1)}%. Your record has brought our prop chances close to Kalshi's, so this is your own call, not a pick our rules make.`
      })
    }
    notes.unshift(`The Stack: ${out.length} of ${stacks.length} games' quarterback and receiver pairs on Kalshi${unmapped ? `; ${unmapped} with no Kalshi rung near the line` : ''}${noBook ? `; ${noBook} with no Kalshi ask` : ''}.`)
    return out
  }

  // For the combo maker (combos/maker.ts): every same game pair the feed
  // measures, as Kalshi legs, with how much more often they hit together.
  // NBA pairs carry their tickers; NFL pairs are mapped to Kalshi's rungs at
  // the feed's exact line, overs as sent and the same pair as unders.
  // Each game's start by Kalshi's game code, kept from the same reads.
  readonly gameStarts = new Map<string, number>()
  async linkMap(now = Date.now()): Promise<Map<string, number>> {
    const out = new Map<string, number>()
    const key = (legs: { contract: string; side: string }[]): string => legs.map((l) => `${l.contract}:${l.side}`).sort().join('+')
    try {
      const rows = mfRows(await lazyedge.nbaCombos())
      for (const r of rows) if (r.startsAt !== null) for (const l of r.legs) { const g = kalshiGameCode(l.ticker); if (g) this.gameStarts.set(g, r.startsAt) }
      for (const r of rows) if (r.legs.length === 2) out.set(key(r.legs.map((l) => ({ contract: l.ticker, side: l.side }))), r.lift)
    } catch { /* NBA pairs unread: only NFL and different game combos are quoted */ }
    try {
      this.nflMaps = nflMarketMaps(await lazyedge.nflEdges())
      for (const m of Object.values(this.nflMaps)) {
        const g = kalshiGameCode(m.kalshi_moneyline_home ?? m.kalshi_moneyline_away), at = m.kickoff ? Date.parse(String(m.kickoff)) : NaN
        if (g && Number.isFinite(at)) this.gameStarts.set(g, at)
      }
      const pairs = nflPairs(await lazyedge.nflSuggested()).filter((p) => p.kickoff === null || p.kickoff > now)
      const unders = pairs.flatMap((p) => { const u = flipToUnders(p); return u ? [{ ...p, legs: u.legs, lift: u.joint / u.product }] : [] })
      const all = [...pairs, ...unders]
      const rungs = await this.nflRungs(all.flatMap((p) => p.legs), now)
      for (const p of all) {
        const m = p.legs.map((l) => mapLeg(l, nflGameCodeFrom(this.nflMaps, l.gameId, now), (e) => rungs.get(e)).leg)
        if (m.some((l) => !l || !l.exact)) continue
        out.set(key(m.map((l) => ({ contract: l!.contract, side: l!.side }))), p.lift)
      }
    } catch { /* NFL pairs unread */ }
    return out
  }

  // Every Kalshi prop event a set of legs needs, read once.
  private async nflRungs(legs: SlipLeg[], now: number): Promise<Map<string, KalshiRung[]>> {
    const rungs = new Map<string, KalshiRung[]>()
    for (const l of legs) {
      const code = nflGameCodeFrom(this.nflMaps, l.gameId, now)
      const series = NFL_PROP_SERIES[l.stat]
      if (!code || !series || rungs.has(`${series}-${code}`)) continue
      const markets = await this.kalshi.eventMarkets(`${series}-${code}`).catch(() => null)
      if (markets) rungs.set(`${series}-${code}`, kalshiRungs(`${series}-${code}`, markets))
    }
    return rungs
  }

  // The trader's own quotes, on this computer only: what makers asked against
  // what the legs cost, for what makers usually ask.
  private quotesFile = (): string => join(app.getPath('userData'), 'combos-quotes.jsonl')
  private quotes(): QuoteRecord[] {
    try {
      if (!existsSync(this.quotesFile())) return []
      return readFileSync(this.quotesFile(), 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as QuoteRecord] } catch { return [] } })
    } catch { return [] }
  }
  private keepQuote(p: Parlay, quoteC: number): void {
    const row: QuoteRecord = { at: Date.now(), kind: p.pairKind ?? (sameGame(p.legs) ? 'same_game' : 'different_games'), legsC: p.legsPriceC, lift: p.feedLift ?? p.lift, fairC: Math.round(p.chance * 10000) / 100, quoteC }
    try { appendFileSync(this.quotesFile(), `${JSON.stringify(row)}\n`) } catch { /* a lost line only thins the record */ }
  }

  // Every combo still open (bought or waiting) by the picker or any bot, by
  // key: one position per combo across the app. A parlay's id is its legs'
  // contract:side sorted, so its key is combo:<id>.
  private boughtKeys(): Set<string> {
    return new Set(ledger.active(3).filter((t) => t.signalKey.startsWith('combo:') && isOpen(t) && (t.filledContracts > 0 || t.status === 'resting')).map((t) => t.signalKey))
  }

  // The API's slips and pairs as parlays, under our rules (combos/slips.ts):
  // the same chance the NFL slips bot sees on the same slip.
  private nflMaps: Record<string, NflMarketMap> = {}
  private matchups = new Map<string, string>()
  // Each game's total lean from its board, for the Stack's direction.
  private nflLeans = new Map<string, TotalLean | null>()
  private async slipParlays(body: unknown, now: number, record: RecordShift, bought: Set<string>, notes: string[], all = false): Promise<Parlay[]> {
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
    notes.push(`LazyEdge's slips and pairs: ${total} read, ${out.length} with an edge ${all ? 'on the feed\'s own chances' : 'under our rules'}${why.size ? `; left out: ${[...why].map(([k, n]) => `${n} ${words[k] ?? k}`).join(', ')}` : ''}. The NFL slips bot sees the same chances.`)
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
        this.nflLeans.set(id, totalLean(res?.rows))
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
    if (dropped) notes.push(`${dropped} same game ${dropped === 1 ? 'parlay' : 'parlays'} left out: ${this.lastFault ?? 'the API could not price the legs together'}.`)
    return out
  }

  private async nflChance(legs: PickLeg[]): Promise<number | null> {
    this.lastFault = null
    try {
      const answer = await lazyedge.nflParlayPrice(nflPriceBody(legs))
      if (pricedApart(answer, legs)) { this.lastFault = PRICED_APART; return null }
      return pricedChance(answer)
    } catch (err) { this.lastFault = priceFault(err); return null }
  }
  // Why the last price call failed, said on the screen.
  private lastFault: string | null = null

  // The parlay with the next best leg added, priced as the board's are.
  async addLeg(parlayId: string, risk: ComboRisk = 'low'): Promise<Parlay | { error: string }> {
    const p = this.parlays.get(parlayId)
    if (!p) return { error: 'That parlay is gone; refresh the list.' }
    if (p.system === 'market_first') return { error: 'Market first pairs stay at two legs for now: a third leg on another game adds risk without adding edge.' }
    // A parlay from Show filtered out grows from that list, on the feed's own
    // chances, and says again what our rules make of it.
    const max = COMBO_RISK[risk].maxLegs
    if (p.legs.length >= max) return { error: `At ${risk} risk a combo is at most ${max} legs. Raise the risk to add more.` }
    const mode: PickerMode = p.rulesNote !== undefined ? 'all' : 'rules'
    const board = await this.board(p.sport, false, mode, LIST, p.teamKind ?? 'props', risk)
    const l = nextLeg(p, board.legs)
    if (!l) return { error: 'No other leg fits this parlay.' }
    const legs = [...p.legs, l]
    // An NBA leg is always on another game, so it multiplies onto whatever
    // the parlay's chance already holds, a same game pair's lift included.
    let next = p.sport === 'NBA' && p.chanceBy === 'lazy_edge' ? parlayOf(legs, p.chance * l.ourP) : parlayOf(legs)
    if (p.sport === 'NFL' && sameGame(legs)) {
      const c = await this.nflChance(legs)
      if (c === null) return { error: `${legTitle(l)} could not be priced with these legs${this.lastFault ? `: ${this.lastFault}` : ''}.` }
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
      // Sized at the most we would pay: fair (or our chance, if higher) plus a
      // cent, so a quote Buy would take never costs over the budget
      // (2026-12-10: 7 at 72.5c sized at a 70.3% chance came to $5.08 on a $5 cap).
      const topC = Math.max(p.chance * 100, p.maxPriceC ?? 0, p.estimateC ?? 0) + 1
      const ask = probe ? 1 : comboRfqContracts(budgetUsd, topC / 100, 0, MAX_CONTRACTS)
      if (ask < 1) return fail(`Not one contract fits $${budgetUsd} at our ${(p.chance * 100).toFixed(1)}%.`)
      rfq = await this.kalshi.createRfq(market, { contracts: ask })
      let best: ReturnType<typeof bestQuote<{ id: string; yesBidC: number; noBidC: number; contracts: number }>> = null
      let seen: { id: string; yesBidC: number; noBidC: number; contracts: number }[] = []
      // Checked against what the legs moving together are worth, not the legs
      // alone, or a fair quote on a correlated parlay reads as too high. A
      // market first pair is worth its fair chance.
      const refC = p.system === 'market_first' ? Math.round(p.chance * 10000) / 100 : p.estimateC
      for (let i = 0; i < QUOTE_WAIT_S && !best; i++) {
        await wait(1000)
        seen = await this.kalshi.rfqQuotes(rfq)
        best = bestQuote(seen, p.legsPriceC, pricing.confirmed, refC)
      }
      // What makers asked, kept for what they usually ask, bought or not.
      const asked = best?.price.buyYesC ?? (seen[0] ? quotePrice(seen[0].yesBidC, seen[0].noBidC, p.legsPriceC, pricing.confirmed, 1000).buyYesC : null)
      if (asked !== null && asked !== undefined) this.keepQuote(p, asked)
      if (!best) {
        if (!seen.length) return fail(`No maker answered within ${QUOTE_WAIT_S}s. Long shots and one contract requests often get no quote; try again closer to the game, or a likelier parlay.`)
        const q = seen[0]!
        return fail(`${seen.length} ${seen.length === 1 ? 'quote' : 'quotes'} came back but none adds up, so none is offered: ${quotePrice(q.yesBidC, q.noBidC, p.legsPriceC, pricing.confirmed, p.estimateC).why}.`)
      }
      const priceC = best.price.buyYesC!
      const contracts = Math.floor(best.quote.contracts)
      const feeUsd = kalshiFee(priceC / 100, contracts)
      // v2: the legs' Kalshi mids now, each leg's shown edge, the measured link
      // where the legs share a game. A quote over fair, or with no honest
      // edge, is marked over: Buy then needs the trader's own Buy anyway.
      const mids = await Promise.all(p.legs.map(async (l) => { const m = sideMid(await this.kalshi.quote(l.contract, l.side).catch(() => null)); return m ? Math.round(m.mid * 10000) / 100 : null }))
      const link = sameGame(p.legs) ? Math.max(1, p.feedLift ?? p.lift ?? 1) : 1
      const read = v2Read(p.legs.map((l, i) => ({ contract: l.contract, side: l.side, midC: mids[i] ?? null })), link)
      const verdict = v2Verdict(read, priceC, 0)
      const quote: PickQuote = {
        v2: { ok: verdict.ok, why: verdict.why, fairC: read.fairC, honestC: read.honestC },
        parlayId, priceC, contracts, costUsd: Math.round(contracts * priceC) / 100, feeUsd: Math.round(feeUsd * 100) / 100,
        edgePp: Math.round((p.chance * 100 - priceC - kalshiFee(priceC / 100, 1) * 100) * 10) / 10,
        payoutUsd: contracts, probe, expiresAt: Date.now() + QUOTE_HOLD_MS,
        why: `${best.price.why}${probe ? '; one contract until a live fill confirms how quotes read' : ''}`,
        ...(!verdict.ok || ((p.system === 'market_first' || p.source === 'stack') && p.maxPriceC !== undefined && priceC > p.maxPriceC) ? { overMax: true } : {})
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
  heldSummary(parlayIds: string[], anyway: Set<string> = new Set()): { lines: string[]; totalUsd: number; snapshot: Record<string, string> } {
    const lines: string[] = []
    const snapshot: Record<string, string> = {}
    let totalUsd = 0
    for (const id of parlayIds) {
      const h = this.held.get(id)
      if (!h || Date.now() > h.quote.expiresAt) { lines.push('A parlay whose price has expired (it will not be bought)'); continue }
      const cost = h.quote.costUsd + h.quote.feeUsd
      totalUsd += cost
      snapshot[id] = h.quoteId
      if (h.quote.overMax && !anyway.has(id)) { lines.push(`${h.parlay.legs.map(legTitle).join(' + ')}: over what it is worth (it will not be bought)`); continue }
      lines.push(`${h.quote.overMax ? `OVER THE ${h.parlay.maxPriceC}c FAIR PRICE: ` : ''}${h.parlay.outside ? 'OUTSIDE OUR RULES: ' : ''}${h.parlay.legs.map(legTitle).join(' + ')}: ${h.quote.contracts} at ${h.quote.priceC}c, about $${cost.toFixed(2)}`)
    }
    return { lines, totalUsd, snapshot }
  }

  // â”€â”€ Buy â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Live money, on the trader's Buy only. Each parlay is bought in turn at
  // the quote held for it; one that fails says why and the rest go on.
  // A quote over what the pair is worth is bought only when the trader chose
  // Buy anyway for that parlay (2026-12-06).
  // A combo built elsewhere (the combo hunter) priced and bought through the
  // same request for quote, guards and ledger as the trader's own.
  adopt(p: Parlay): void { this.parlays.set(p.id, p) }

  async buy(parlayIds: string[], budgetUsd: number, confirmed: Record<string, string>, anyway: Set<string> = new Set(), by?: ComboBuyer): Promise<PickBuyResult[]> {
    const out: PickBuyResult[] = []
    for (const id of parlayIds) {
      // Only the exact quote the trader confirmed.
      if (!confirmed[id] || this.held.get(id)?.quoteId !== confirmed[id]) {
        out.push({ parlayId: id, ok: false, detail: confirmed[id] ? 'The price changed after you confirmed; nothing was bought. Confirm the new price.' : 'The price had expired when you confirmed; nothing was bought.' })
        continue
      }
      const r = await this.buyOne(String(id), budgetUsd, anyway.has(id), by)
      if (r.ok) this.forget(r.parlayId)
      out.push(r)
    }
    return out
  }

  private async buyOne(parlayId: string, budgetUsd: number, anyway = false, by?: ComboBuyer): Promise<PickBuyResult> {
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
    if (quote.overMax && !anyway) return no(`The quote of ${quote.priceC}c is more than ${MF.fairBandC}c over what this combo is worth (a fair price is up to ${p.maxPriceC}c); not bought. Choose Buy anyway to take it.`)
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
      id: `${createHash('sha256').update(`${by?.id ?? PICKER_ID}|${key}|${tradingDay(now)}`).digest('hex').slice(0, 32)}-${now.toString(36)}`,
      botId: by?.id ?? PICKER_ID, botName: by?.name ?? PICKER_NAME, signalKey: key, gameId: `combo:${p.legs.map((l) => l.gameId).join('+')}`, title: `Combo: ${titles}`,
      venue: 'kalshi', priceSource: 'kalshi', contract: h.market, side: 'yes',
      contracts: quote.contracts, limitPriceC: Math.round(quote.priceC), evCents: quote.edgePp,
      costUsd: 0, status: 'filled', filledContracts: 0, avgFillC: null, feeUsd: 0, pnlUsd: null, venueOrderId: null,
      createdAt: now, updatedAt: now,
      why: by ? `${by.why}: ${p.legs.length} legs, legs ${p.legsPriceC}c by their bids` : `Picked by hand${quote.overMax ? `, bought anyway over the ${p.maxPriceC}c fair price` : ''}: ${p.legs.length} legs, our chance ${(p.chance * 100).toFixed(1)}% by ${p.chanceBy === 'lazy_edge' ? 'LazyEdge, legs priced together' : 'the legs multiplied'}, legs ${p.legsPriceC}c one by one`,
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
