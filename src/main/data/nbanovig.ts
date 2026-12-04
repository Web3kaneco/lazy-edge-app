// Novig's price beside Kalshi's on each NBA prop (internal/novig-plan.md).
// The row comes from the API's /v1/nba/novig/props, matched on the same game,
// player, stat and exactly the same line, the way props take Kalshi's rung:
// our chance was worked out for that line and no other. Novig never changes
// our number; it only adds a place to buy. Protected props are not in the
// feed, so a Novig quote always settles like the Kalshi market it sits beside.
import { initialKey, nameKey } from '@shared/nflcombos'
import type { VenueQuote } from '@shared/signal'
import type { Normalized } from './normalize'

interface NovigSide { ask?: number | null; ask_size?: number | null; bid?: number | null; outcome_id?: string | null }
interface NovigRow { game_id?: string; player?: string; stat?: string; line?: number; in_play?: boolean; over?: NovigSide; under?: NovigSide; novig_age_s?: number | null }

const sameLine = (a: number, b: number): boolean => Math.abs(a - b) < 0.01

// Adds a Novig quote to every NBA prop that has a Novig row at the same line,
// in place. Returns how many were added.
export function attachNovigQuotes(signals: Normalized['signals'], rows: unknown): number {
  if (!Array.isArray(rows)) return 0
  const byGameStat = new Map<string, NovigRow[]>()
  for (const r of rows as NovigRow[]) {
    if (!r?.game_id || !r.player || !r.stat || typeof r.line !== 'number') continue
    const k = `${r.game_id}|${r.stat}`
    if (!byGameStat.has(k)) byGameStat.set(k, [])
    byGameStat.get(k)!.push(r)
  }
  let added = 0
  for (const s of signals) {
    if (s.sport !== 'NBA' || s.lane !== 'PROP' || !s.prop?.player || !s.prop.stat || s.quotes.some((q) => q.venue === 'novig')) continue
    const kalshi = s.quotes.find((q) => q.venue === 'kalshi')
    if (!kalshi) continue
    const pool = byGameStat.get(`${s.gameId}|${s.prop.stat}`) ?? []
    let mine = pool.filter((r) => nameKey(r.player!) === nameKey(s.prop!.player!))
    if (!mine.length) mine = pool.filter((r) => initialKey(r.player!) === initialKey(s.prop!.player!))
    // Real money follows this match, so it must be one player and one row at
    // the line: two players who share an initial and a surname, or two rows,
    // leave the prop on Kalshi alone (the arb scanner's rule).
    if (new Set(mine.map((r) => nameKey(r.player!))).size !== 1) continue
    const atLine = mine.filter((r) => sameLine(r.line!, s.prop!.line))
    if (atLine.length !== 1) continue
    const row = atLine[0]
    const side = row ? (s.prop.over ? row.over : row.under) : undefined
    if (!side?.outcome_id) continue
    const q: VenueQuote = {
      venue: 'novig',
      contract: side.outcome_id,
      // The same side as Kalshi's, so the route compares like with like; the
      // Novig outcome itself is the over or the under.
      side: kalshi.side,
      ask: typeof side.ask === 'number' && side.ask > 0 && side.ask < 1 ? side.ask : null,
      // Dollars of payout, which is contracts paying $1.
      askSize: typeof side.ask_size === 'number' ? side.ask_size : null,
      bid: typeof side.bid === 'number' ? side.bid : null,
      priceAgeS: typeof row!.novig_age_s === 'number' ? row!.novig_age_s : null
    }
    s.quotes.push(q)
    added++
  }
  return added
}
