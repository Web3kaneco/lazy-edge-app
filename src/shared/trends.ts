// Proven trends (2026-12-20: "it's the winning trends ... and the
// others that are close we hold the line"; "build it, double on proven
// trends"). A trend is a kind of play: an NBA or NFL prop by its stat, over or
// under, and quarter, or a game line by sport, pregame or live, lane and
// quarter. Its record is every settled single trade of that kind, paper and
// live, in dollars a contract after the fee. A trend is proven when it has 30
// or more trades and its average is above nothing by at least one standard
// error. A bot set to double on proven trends stakes twice its flat amount on
// a play of a proven trend, and its flat amount on everything else.
//
// The replay that chose this (978 live trades to 12-19, each sized only on
// the record before it): flat lost; double on
// proven trends lost a third as much, with about the same worst drop. Quarter Kelly on the same
// trends made more but dropped far more, and a stricter bar of two standard
// errors did worse, so the bar is one.
//
// A kind with 30 or more trades is judged on its own record. One with fewer
// falls back to the wider kind (the stat and side over every quarter, or the
// lane over every quarter), and one with fewer than 30 there is not proven.
//
// Counted by game (2026-12-20, the first live day, doubled trades won 3
// of 12). Trades on one game win or lose together, so the standard error
// is taken over games, each game's average a contract counting once, and a
// kind needs 10 games besides its 30 trades. Counted by trade, NFL live totals
// stood at 1.05 standard errors and were doubled; by game they were 0.77 and
// would have stayed flat. A bot doubles at most one play a game (gates.ts),
// since nine $10 points unders in three games were one bet on three games.
import type { PlayTags } from './signal'

export const TREND_MIN_TRADES = 30
export const TREND_MIN_GAMES = 10
export const TREND_MIN_Z = 1
export const TREND_MULT = 2

export interface TrendFacts {
  sport: string
  lane: string
  phase: 'pregame' | 'live'
  quarter: string | null | undefined
  propOver: boolean | null | undefined
  contract: string
  title: string
}

export interface TrendRecord { n: number; sum: number; games: Map<string, { n: number; sum: number }> }
export interface TrendVerdict {
  key: string
  n: number
  // Games the trades fell on.
  games: number
  // Average result a contract, in cents, after the fee.
  perContractC: number
  // Average over its standard error, counting each game once.
  z: number
  proven: boolean
}

const TITLE_STAT: [RegExp, string][] = [[/\bpoints?\b/i, 'PTS'], [/\brebounds?\b/i, 'REB'], [/\bassists?\b/i, 'AST'], [/\bthrees?\b|\b3pm\b/i, '3PT']]

// A prop's stat from its Kalshi series (KXNBAPTS, KXNBAREBPROT, KXNFLRECYDS),
// else from the title for a contract priced elsewhere. Null when unknown.
export function trendStat(contract: string, title: string, sport: string): string | null {
  const series = /^KX(?:NBA|NFL)([A-Z0-9]+?)(?:PROT)?-/.exec(contract)
  if (series) return series[1] ?? null
  if (sport !== 'NBA') return null
  return TITLE_STAT.find(([re]) => re.test(title))?.[1] ?? null
}

// The kind of play, narrow then wide. Null when a prop's stat or side cannot
// be read, or for a combo.
export function trendKeys(f: TrendFacts): [string, string] | null {
  if (f.lane === 'COMBO') return null
  const q = f.quarter ?? (f.phase === 'pregame' ? 'Pregame' : '?')
  if (f.lane === 'PROP') {
    const stat = trendStat(f.contract, f.title, f.sport)
    if (!stat || f.propOver == null) return null
    const wide = `${f.sport} ${stat} ${f.propOver ? 'over' : 'under'}`
    return [`${wide} ${q}`, wide]
  }
  const wide = `${f.sport} ${f.phase} ${f.lane}`
  return [`${wide} ${q}`, wide]
}

interface TradeLike {
  contract: string
  title: string
  filledContracts: number
  avgFillC: number | null
  pnlUsd: number | null
  gameId?: string | null
  play?: Partial<PlayTags>
  legs?: unknown[] | null
}

export function tradeFacts(t: TradeLike): TrendFacts | null {
  const p = t.play
  if (!p?.sport || !p.lane || !p.phase || (t.legs && t.legs.length)) return null
  return { sport: p.sport, lane: p.lane, phase: p.phase, quarter: p.quarter, propOver: p.propOver, contract: t.contract, title: t.title }
}

// Every settled single trade, paper and live, by kind.
export function trendBook(trades: readonly TradeLike[]): Map<string, TrendRecord> {
  const book = new Map<string, TrendRecord>()
  let i = 0
  for (const t of trades) {
    if (t.pnlUsd === null || !(t.filledContracts > 0) || t.avgFillC === null) continue
    const f = tradeFacts(t)
    const keys = f && trendKeys(f)
    if (!keys) continue
    const v = t.pnlUsd / t.filledContracts
    // A trade with no game counts as a game of its own.
    const game = t.gameId || `#${i++}`
    for (const k of keys) {
      const r = book.get(k) ?? { n: 0, sum: 0, games: new Map() }
      r.n++; r.sum += v
      const g = r.games.get(game) ?? { n: 0, sum: 0 }
      g.n++; g.sum += v
      r.games.set(game, g)
      book.set(k, r)
    }
  }
  return book
}

function verdict(key: string, r: TrendRecord): TrendVerdict {
  const mean = r.sum / r.n
  const per = [...r.games.values()].map((g) => g.sum / g.n)
  const m = per.reduce((a, b) => a + b, 0) / per.length
  const sd = Math.sqrt(Math.max(1e-12, per.reduce((a, b) => a + (b - m) ** 2, 0) / per.length))
  const z = m / (sd / Math.sqrt(per.length))
  return { key, n: r.n, games: per.length, perContractC: mean * 100, z, proven: r.n >= TREND_MIN_TRADES && per.length >= TREND_MIN_GAMES && mean > 0 && z >= TREND_MIN_Z }
}

// The play's trend: the narrow kind once it has 30 trades, else the wide kind
// once that has 30, else null (too few to judge).
export function trendOf(book: ReadonlyMap<string, TrendRecord>, f: TrendFacts): TrendVerdict | null {
  const keys = trendKeys(f)
  if (!keys) return null
  for (const k of keys) {
    const r = book.get(k)
    if (r && r.n >= TREND_MIN_TRADES) return verdict(k, r)
  }
  return null
}
