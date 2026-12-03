// Novig's price beside Kalshi's on NBA and NFL game lines (2026-12-02, the owner:
// use Novig for everything). The row comes from the API's /v1/nba/novig or
// /v1/nfl/novig, one per game, matched on the same game and exactly the same
// contract Kalshi's ticker names:
//
//  - KX…GAME-<date><AWAY><HOME>-<TEAM>: TEAM wins. Yes is TEAM's moneyline
//    outcome, no is the other team's (NBA only: an NFL tie pays Kalshi's no
//    but pushes Novig's other side, so an NFL no is never matched).
//  - KX…SPREAD-…-<TEAM><N>: TEAM wins by over N − 0.5. Yes is TEAM at
//    −(N − 0.5), no is the other team at +(N − 0.5). Novig's row carries the
//    home team's line, so a home TEAM is the row at −(N − 0.5) and an away
//    TEAM the row at +(N − 0.5).
//  - KX…TOTAL-…-<N>: over N − 0.5 points. Yes is the over, no the under.
//
// Checked on 2 December 2026: Kalshi's floor_strike is N − 0.5 on all three
// series in both leagues, and 1,390 of the feed's outcome ids carried exactly
// the names Novig's catalog gives them. Novig never changes our number; it
// only adds a place to buy at the same price of risk.
import type { Signal, VenueQuote } from '@shared/signal'

export interface NovigSide { ask?: number | null; ask_size?: number | null; bid?: number | null; outcome_id?: string | null }
export interface NovigGame {
  game_id?: string | number
  home_team?: string
  away_team?: string
  in_play?: boolean
  fee?: { pregame_coefficient?: number; live_coefficient?: number } | null
  novig_age_s?: number | null
  moneyline?: { home?: NovigSide; away?: NovigSide } | null
  spreads?: { home_line?: number; home?: NovigSide; away?: NovigSide }[] | null
  totals?: { line?: number; over?: NovigSide; under?: NovigSide }[] | null
}

export type KalshiLine =
  | { kind: 'MONEYLINE'; home: boolean }
  | { kind: 'SPREAD'; home: boolean; line: number }
  | { kind: 'TOTAL'; line: number }

const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.01

// What a Kalshi game line ticker names, or null for anything else. The team
// is placed home or away from the event's own codes, away first then home;
// a code that could be either is refused.
export function kalshiLine(ticker: string): KalshiLine | null {
  const m = /^KX(?:NBA|NFL)(GAME|SPREAD|TOTAL)-\d{2}[A-Z]{3}\d{2}(?:\d{4})?([A-Z]+)-([A-Z0-9]+)$/.exec(ticker)
  if (!m) return null
  const series = m[1]!, teams = m[2]!, seg = m[3]!
  const side = (team: string): boolean | null => {
    const away = teams.startsWith(team) && teams.length > team.length
    const home = teams.endsWith(team) && teams.length > team.length
    return away === home ? null : home
  }
  if (series === 'TOTAL') {
    if (!/^\d+$/.test(seg)) return null
    return { kind: 'TOTAL', line: Number(seg) - 0.5 }
  }
  if (series === 'GAME') {
    if (!/^[A-Z]+$/.test(seg)) return null
    const home = side(seg)
    return home === null ? null : { kind: 'MONEYLINE', home }
  }
  const s = /^([A-Z]+)(\d+)$/.exec(seg)
  if (!s) return null
  const home = side(s[1]!)
  return home === null ? null : { kind: 'SPREAD', home, line: Number(s[2]) - 0.5 }
}

// Every number in a title that ends in .5, as written: the line a play names.
const titleLines = (title: string): number[] => (title.match(/\d+\.5/g) ?? []).map(Number)

// The Novig outcome for one game line signal, or null when there is none at
// exactly that contract.
function outcomeFor(s: Signal, kalshiTicker: string, side: 'yes' | 'no', game: NovigGame): NovigSide | null {
  const k = kalshiLine(kalshiTicker)
  if (!k || k.kind !== s.lane) return null
  // A spread or total play names its line in the title; when it names one,
  // it must be Kalshi's, or the contract is not the one we think.
  if (k.kind !== 'MONEYLINE') {
    const named = titleLines(s.title)
    if (named.length && !named.some((n) => near(n, k.line))) return null
  }
  return novigGameOutcome(kalshiTicker, side, s.sport, game)
}

// The Novig outcome that pays exactly when one side of a Kalshi game line
// pays, or null when Novig has no such outcome (or, for an NFL moneyline no,
// one that a tie would settle differently).
export function novigGameOutcome(kalshiTicker: string, side: 'yes' | 'no', sport: string, game: NovigGame): NovigSide | null {
  const k = kalshiLine(kalshiTicker)
  if (!k) return null
  if (k.kind === 'MONEYLINE') {
    if (side === 'no' && sport !== 'NBA') return null
    const mine = k.home === (side === 'yes') ? game.moneyline?.home : game.moneyline?.away
    return mine ?? null
  }
  if (k.kind === 'SPREAD') {
    const homeLine = k.home ? -k.line : k.line
    const row = (game.spreads ?? []).find((r) => typeof r.home_line === 'number' && near(r.home_line, homeLine))
    if (!row) return null
    // Yes backs the Kalshi team; no backs the other one.
    const backHome = k.home === (side === 'yes')
    return (backHome ? row.home : row.away) ?? null
  }
  const row = (game.totals ?? []).find((r) => typeof r.line === 'number' && near(r.line, k.line))
  if (!row) return null
  return (side === 'yes' ? row.over : row.under) ?? null
}

// Adds a Novig quote to every NBA or NFL moneyline, spread and total signal
// that has the same contract on Novig, in place. Returns how many were added.
export function attachNovigGameQuotes(signals: Signal[], rows: unknown, sport: 'NBA' | 'NFL'): number {
  if (!Array.isArray(rows)) return 0
  const byGame = new Map<string, NovigGame>()
  for (const r of rows as NovigGame[]) if (r?.game_id !== undefined && r.game_id !== null) byGame.set(String(r.game_id), r)
  let added = 0
  for (const s of signals) {
    if (s.sport !== sport || !['MONEYLINE', 'SPREAD', 'TOTAL'].includes(s.lane) || s.quotes.some((q) => q.venue === 'novig')) continue
    const kalshi = s.quotes.find((q) => q.venue === 'kalshi')
    const game = byGame.get(String(s.gameId))
    if (!kalshi || !game) continue
    const o = outcomeFor(s, kalshi.contract, kalshi.side, game)
    if (!o?.outcome_id) continue
    const q: VenueQuote = {
      venue: 'novig',
      contract: o.outcome_id,
      // The same side as Kalshi's, so the route compares like with like; the
      // Novig outcome itself is the one that pays when Kalshi's side does.
      side: kalshi.side,
      ask: typeof o.ask === 'number' && o.ask > 0 && o.ask < 1 ? o.ask : null,
      askSize: typeof o.ask_size === 'number' ? o.ask_size : null,
      bid: typeof o.bid === 'number' ? o.bid : null,
      priceAgeS: typeof game.novig_age_s === 'number' ? game.novig_age_s : null
    }
    s.quotes.push(q)
    added++
  }
  return added
}
