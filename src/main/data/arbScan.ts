// Kalshi against Novig arbitrage, read only (2026-12-02, the owner: "this is what
// I want to do with arbitrage"). Both venues pay $1 on the winning side of the
// same contract, so buying one side on Kalshi and the other side on Novig pays
// exactly $1 whatever happens. When both asks and both taker fees add up to
// less than $1, the difference is locked in.
//
// This file only finds and measures those pairs. It places nothing: the
// scanner writes what it saw (store/arbLog.ts) so a night of real prices shows
// how often an arb appears, how big, for how long, and whether the books
// agree with the feed when it is read again.
//
// Pairs are matched exactly the way bots match Novig to Kalshi:
//  - game lines through novigGameOutcome (data/novigLines.ts), so an NFL
//    moneyline that a tie would settle differently is never paired;
//  - NBA props on the same game, player, stat and line (data/nbanovig.ts).
import { initialKey, kalshiGameCode, nameKey } from '@shared/nflcombos'
import type { Signal } from '@shared/signal'
import { kalshiFee, NOVIG_DEFAULT_FEE, venueFee } from '../rules/fees'
import { NBA_PROP_SERIES } from './nbakalshi'
import { kalshiLine, novigGameOutcome, type NovigGame, type NovigSide } from './novigLines'

type Side = 'yes' | 'no'
type Sport = 'NBA' | 'NFL'

export interface ArbPair {
  key: string
  sport: Sport
  gameId: string
  game: string
  lane: 'MONEYLINE' | 'SPREAD' | 'TOTAL' | 'PROP'
  label: string
  live: boolean
  kalshi: { ticker: string; side: Side; ask: number; size: number | null }
  novig: { outcomeId: string; ask: number; size: number | null; ageS: number | null; feeRate: number }
  // Both asks plus both taker fees, in cents, for a pair that pays 100.
  costC: number
  profitC: number
  // Contracts both books show at these asks, when both sizes are known.
  contracts: number | null
}

const r2 = (x: number): number => Math.round(x * 100) / 100
const okAsk = (x: unknown): number | null => (typeof x === 'number' && x > 0 && x < 1 ? x : null)
const okSize = (x: unknown): number | null => { const n = Number(x); return x !== null && x !== undefined && x !== '' && Number.isFinite(n) && n > 0 ? n : null }

// The ask and its size on one side of a Kalshi market object, in dollars.
// Dollar strings are the live shape; integer cents are still accepted.
export function kalshiMarketAsk(m: any, side: Side): { ask: number | null; size: number | null } {
  const d = side === 'yes' ? m?.yes_ask_dollars : m?.no_ask_dollars
  const c = side === 'yes' ? m?.yes_ask : m?.no_ask
  let ask: number | null = null
  if (d !== undefined && d !== null && d !== '' && Number.isFinite(Number(d))) ask = Number(d)
  else if (c !== undefined && c !== null && Number.isFinite(Number(c))) ask = Number(c) / 100
  return { ask: okAsk(ask), size: okSize(side === 'yes' ? m?.yes_ask_size_fp : m?.no_ask_size_fp) }
}

// Novig's taker rate for a row: the live rate once the game is in play, the
// pregame rate before. A rate the row does not carry is charged at the
// higher live rate, so a missing number never makes an arb look better.
export function novigRate(fee: NovigGame['fee'] | undefined, live: boolean): number {
  const r = live ? fee?.live_coefficient : fee?.pregame_coefficient
  return typeof r === 'number' && r >= 0 && r < 1 ? r : NOVIG_DEFAULT_FEE
}

export function pairCostC(kalshiAsk: number, novigAsk: number, novigFeeRate: number): number {
  return r2(100 * (kalshiAsk + novigAsk + kalshiFee(kalshiAsk) + venueFee('novig', novigAsk, 1, novigFeeRate)))
}

function makePair(base: Omit<ArbPair, 'costC' | 'profitC' | 'contracts' | 'key'>): ArbPair {
  const costC = pairCostC(base.kalshi.ask, base.novig.ask, base.novig.feeRate)
  const sizes = [base.kalshi.size, base.novig.size]
  return {
    ...base,
    key: `${base.kalshi.ticker}|${base.kalshi.side}`,
    costC,
    profitC: r2(100 - costC),
    contracts: sizes.every((s) => s !== null) ? Math.floor(Math.min(...(sizes as number[]))) : null
  }
}

// The Kalshi side of a game line, in words.
export function describeKalshi(ticker: string, side: Side): string {
  const k = kalshiLine(ticker)
  const team = ticker.split('-').pop()!.replace(/\d+$/, '')
  if (!k) return `${ticker} ${side}`
  if (k.kind === 'MONEYLINE') return side === 'yes' ? `${team} wins` : `${team} does not win`
  if (k.kind === 'SPREAD') return `${team} ${side === 'yes' ? 'by over' : 'not by over'} ${k.line}`
  return `${side === 'yes' ? 'over' : 'under'} ${k.line}`
}

const gameName = (g: { away_team?: string; home_team?: string }, fallback: string): string =>
  g.away_team && g.home_team ? `${g.away_team}@${g.home_team}` : fallback

// Every pair on one game's moneylines, spreads and totals: each side of each
// Kalshi market against the Novig outcome that pays when that side loses.
export function gameLinePairs(sport: Sport, game: NovigGame, markets: unknown[]): ArbPair[] {
  const out: ArbPair[] = []
  const live = game.in_play === true
  const feeRate = novigRate(game.fee, live)
  for (const m of markets as any[]) {
    const ticker = String(m?.ticker ?? '')
    const k = kalshiLine(ticker)
    if (!k || (m?.status && !['active', 'open'].includes(String(m.status)))) continue
    for (const side of ['yes', 'no'] as const) {
      const kq = kalshiMarketAsk(m, side)
      if (kq.ask === null) continue
      const o: NovigSide | null = novigGameOutcome(ticker, side === 'yes' ? 'no' : 'yes', sport, game)
      const nAsk = okAsk(o?.ask)
      if (!o?.outcome_id || nAsk === null) continue
      out.push(makePair({
        sport, gameId: String(game.game_id), game: gameName(game, String(game.game_id)), lane: k.kind, live,
        label: `Kalshi ${describeKalshi(ticker, side)}, Novig the other side`,
        kalshi: { ticker, side, ask: kq.ask, size: kq.size },
        novig: { outcomeId: o.outcome_id, ask: nAsk, size: okSize(o.ask_size), ageS: typeof game.novig_age_s === 'number' ? game.novig_age_s : null, feeRate }
      }))
    }
  }
  return out
}

const PROP_FEE = { pregame_coefficient: 0.03, live_coefficient: 0.06 }

interface NovigPropRow { game_id?: string | number; home_team?: string; away_team?: string; player?: string; stat?: string; line?: number; in_play?: boolean; over?: NovigSide; under?: NovigSide; novig_age_s?: number | null; fee?: NovigGame['fee'] }

// Every pair on one NBA game's props: Kalshi's over (yes) against Novig's
// under, and Kalshi's under (no) against Novig's over, at exactly the same
// player, stat and line.
export function propPairs(gameId: string, code: string, rows: unknown, marketsFor: (event: string) => unknown[] | null | undefined): ArbPair[] {
  const out: ArbPair[] = []
  for (const r of (Array.isArray(rows) ? rows : []) as NovigPropRow[]) {
    if (String(r?.game_id) !== gameId || !r.player || typeof r.line !== 'number') continue
    const series = NBA_PROP_SERIES[r.stat as keyof typeof NBA_PROP_SERIES]
    if (!series) continue
    const markets = ((marketsFor(`${series}-${code}`) ?? []) as any[]).filter((m) =>
      (!m?.status || ['active', 'open'].includes(String(m.status))) && (!m?.strike_type || m.strike_type === 'greater') &&
      typeof m?.floor_strike === 'number' && Math.abs(m.floor_strike - r.line!) < 0.01)
    const who = (m: any): string => { const s = String(m?.yes_sub_title ?? ''); return s.includes(':') ? s.slice(0, s.indexOf(':')).trim() : '' }
    let mine = markets.filter((m) => nameKey(who(m)) === nameKey(r.player!))
    if (!mine.length) mine = markets.filter((m) => initialKey(who(m)) === initialKey(r.player!))
    // Two players behind one initial is not a match.
    if (mine.length !== 1) continue
    const m = mine[0]
    const live = r.in_play === true
    // Prop rows carry no fee; Novig's catalog gave 0.03 before tip and 0.06
    // live on 2 December 2026. The live book read on a hit uses the
    // catalog's own rate.
    const feeRate = novigRate(r.fee ?? PROP_FEE, live)
    for (const side of ['yes', 'no'] as const) {
      const kq = kalshiMarketAsk(m, side)
      const o = side === 'yes' ? r.under : r.over
      const nAsk = okAsk(o?.ask)
      if (kq.ask === null || !o?.outcome_id || nAsk === null) continue
      out.push(makePair({
        sport: 'NBA', gameId, game: gameName(r, code), lane: 'PROP', live,
        label: `${r.player} ${r.stat} ${side === 'yes' ? 'over' : 'under'} ${r.line} on Kalshi, the other side on Novig`,
        kalshi: { ticker: String(m.ticker), side, ask: kq.ask, size: kq.size },
        novig: { outcomeId: o.outcome_id, ask: nAsk, size: okSize(o.ask_size), ageS: typeof r.novig_age_s === 'number' ? r.novig_age_s : null, feeRate }
      }))
    }
  }
  return out
}

// Each NBA and NFL game the feed carried this cycle, with its Kalshi game code
// (99FEB02MEMDET), read off any Kalshi ticker of that game.
export function gameCodesFrom(signals: readonly Pick<Signal, 'sport' | 'gameId' | 'quotes'>[]): { sport: Sport; gameId: string; code: string }[] {
  const seen = new Map<string, { sport: Sport; gameId: string; code: string }>()
  for (const s of signals) {
    if ((s.sport !== 'NBA' && s.sport !== 'NFL') || seen.has(`${s.sport}|${s.gameId}`)) continue
    for (const q of s.quotes) {
      if (q.venue !== 'kalshi' || !new RegExp(`^KX${s.sport}[A-Z]+-`).test(q.contract)) continue
      const code = kalshiGameCode(q.contract)
      if (code) { seen.set(`${s.sport}|${s.gameId}`, { sport: s.sport, gameId: String(s.gameId), code }); break }
    }
  }
  return [...seen.values()]
}

export interface ArbIO {
  novigGames: (sport: Sport) => Promise<unknown>
  novigProps: () => Promise<unknown>
  eventMarkets: (event: string) => Promise<unknown[] | null>
  // The live books, read again for a pair the feed priced under $1.
  kalshiBook: (ticker: string, side: Side) => Promise<{ ask: number | null; askSize: number | null } | null>
  novigBook: (outcomeId: string) => Promise<{ ask: number | null; askSize: number | null; feeRate?: number | null } | null>
  // A pause between book reads, so the scan never crowds the bots' own reads.
  spacingMs?: number
}

export interface ArbCandidate extends ArbPair {
  // The same pair priced from both live books a moment later; null when a
  // book could not be read.
  book: { kalshiAsk: number | null; kalshiSize: number | null; novigAsk: number | null; novigSize: number | null; costC: number | null; profitC: number | null; contracts: number | null } | null
  confirmed: boolean
}

export interface ArbScan {
  games: number
  compared: number
  candidates: ArbCandidate[]
  closest: ArbPair[]
  errors: string[]
  // Novig refused a read for its rate limit; the scanner waits before the next scan.
  rateLimited?: boolean
}

export async function scanArbs(games: { sport: Sport; gameId: string; code: string }[], io: ArbIO): Promise<ArbScan> {
  const errors: string[] = []
  const pairs: ArbPair[] = []
  const read = async <T>(what: string, fn: () => Promise<T>): Promise<T | null> => {
    try { return await fn() } catch (err) { errors.push(`${what}: ${(err as Error).message.slice(0, 80)}`); return null }
  }
  const markets = new Map<string, unknown[] | null>()
  const eventOf = async (event: string): Promise<unknown[] | null> => {
    if (!markets.has(event)) markets.set(event, await read(event, () => io.eventMarkets(event)))
    return markets.get(event) ?? null
  }
  for (const sport of ['NBA', 'NFL'] as const) {
    const mine = games.filter((g) => g.sport === sport)
    if (!mine.length) continue
    const rows = await read(`${sport} novig`, () => io.novigGames(sport))
    const byId = new Map<string, NovigGame>()
    for (const r of (Array.isArray(rows) ? rows : []) as NovigGame[]) if (r?.game_id !== undefined && r.game_id !== null) byId.set(String(r.game_id), r)
    for (const g of mine) {
      const row = byId.get(g.gameId)
      if (!row) continue
      for (const series of ['GAME', 'SPREAD', 'TOTAL']) {
        const ms = await eventOf(`KX${sport}${series}-${g.code}`)
        if (ms) pairs.push(...gameLinePairs(sport, row, ms))
      }
    }
  }
  const nba = games.filter((g) => g.sport === 'NBA')
  if (nba.length) {
    const rows = await read('NBA novig props', () => io.novigProps())
    if (Array.isArray(rows)) {
      for (const g of nba) {
        for (const series of Object.values(NBA_PROP_SERIES)) await eventOf(`${series}-${g.code}`)
        pairs.push(...propPairs(g.gameId, g.code, rows, (e) => markets.get(e)))
      }
    }
  }
  const sorted = [...pairs].sort((a, b) => a.costC - b.costC)
  const candidates: ArbCandidate[] = []
  // The five cheapest are read again, spaced out; more than that in one scan
  // means the feed is stale, not that the market is giving money away. Novig
  // refused reads for its rate limit on 3 Dec (ten 429s in one night), and
  // the bots read the same books, so a refusal stops this scan's reads.
  let rateLimited = false
  for (const p of sorted.filter((x) => x.costC < 100).slice(0, RECHECKS)) {
    if (rateLimited) break
    const k = await read(`book ${p.kalshi.ticker}`, () => io.kalshiBook(p.kalshi.ticker, p.kalshi.side))
    await pause(io.spacingMs ?? 0)
    const before = errors.length
    const n = await read(`book ${p.novig.outcomeId}`, () => io.novigBook(p.novig.outcomeId))
    if (errors.slice(before).some((e) => /\b429\b|RATE_LIMIT/i.test(e))) rateLimited = true
    await pause(io.spacingMs ?? 0)
    let book: ArbCandidate['book'] = null
    if (k && n) {
      const kAsk = okAsk(k.ask), nAsk = okAsk(n.ask)
      const rate = typeof n.feeRate === 'number' ? n.feeRate : p.novig.feeRate
      const costC = kAsk !== null && nAsk !== null ? pairCostC(kAsk, nAsk, rate) : null
      const sizes = [okSize(k.askSize), okSize(n.askSize)]
      book = {
        kalshiAsk: kAsk, kalshiSize: sizes[0]!, novigAsk: nAsk, novigSize: sizes[1]!,
        costC, profitC: costC === null ? null : r2(100 - costC),
        contracts: sizes.every((s) => s !== null) ? Math.floor(Math.min(...(sizes as number[]))) : null
      }
    }
    candidates.push({ ...p, book, confirmed: book?.costC !== null && book?.costC !== undefined && book.costC < 100 })
  }
  return { games: games.length, compared: pairs.length, candidates, closest: sorted.slice(0, 5), errors, rateLimited }
}

const RECHECKS = 5
const pause = (ms: number): Promise<void> => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve())
