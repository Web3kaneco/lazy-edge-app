// Team line combos (2026-12-06: "a sub selection for team combos on
// moneyline or spread, both NBA and NFL"). Pregame moneyline and spread plays
// from the engine's board, each on its Kalshi contract, as combo legs under
// the same leg rules as built parlays: our chance 5 to 20 points over the ask,
// cut to the share the record says comes true, lowered again by the trader's
// own record on that lane. Two or three legs, each on a different game: legs
// on one game all but decide each other (a team -3.5 has nearly won), and on
// different games they move independently, so the only edge is in our own
// team chances. Pure, so the picker and the tests read the same legs.
import type { Signal } from './signal'
import { buildParlays, gameCodeOf, growParlays, type Parlay, type ParlaySport, type PickLeg } from './parlays'

export type TeamKind = 'moneyline' | 'spread' | 'both'
export const TEAM_STATS = new Set(['moneyline', 'spread'])
export const isTeamLeg = (l: Pick<PickLeg, 'stat'>): boolean => TEAM_STATS.has(l.stat)

const r2 = (x: number): number => Math.round(x * 100) / 100

// The board's pregame team plays as legs, on the side our raw chance favours
// against Kalshi's price. A play whose ask is unknown uses the market's price
// until its book is read.
export function teamLegs(signals: readonly Signal[], sport: ParlaySport, kind: TeamKind, now: number): PickLeg[] {
  const out: PickLeg[] = []
  const lanes = kind === 'both' ? ['MONEYLINE', 'SPREAD'] : [kind === 'moneyline' ? 'MONEYLINE' : 'SPREAD']
  for (const s of signals) {
    if (s.sport !== sport || s.phase !== 'pregame' || !lanes.includes(s.lane)) continue
    if (s.startsAt != null && s.startsAt <= now) continue
    const q = s.quotes.find((x) => x.venue === 'kalshi')
    const raw = s.rawP ?? s.ourP
    const price = q?.ask ?? s.marketP
    if (!q || raw === null || !(raw > 0 && raw < 1) || price === null || !(price > 0 && price < 1)) continue
    const code = gameCodeOf(q.contract)
    if (!code) continue
    const askC = r2(price * 100)
    out.push({
      id: `${q.contract}:${q.side}`, sport, gameId: s.gameId, gameCode: code, matchup: s.matchup ?? s.gameId, startsAt: s.startsAt ?? null,
      player: s.title, stat: s.lane === 'MONEYLINE' ? 'moneyline' : 'spread', over: true, line: 0,
      contract: q.contract, side: q.side, rawP: raw, ourP: raw, honest: [], askC, edgePp: r2(raw * 100 - askC), label: s.title
    })
  }
  // One leg per contract, the best gap first.
  const seen = new Set<string>()
  return out.sort((a, b) => b.edgePp - a.edgePp).filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)))
}

// Never two legs on one game, never the same contract twice.
export function teamFits(legs: readonly PickLeg[], l: PickLeg): boolean {
  return legs.every((x) => x.id !== l.id && x.gameCode !== l.gameCode)
}

// Two leg combos from the best legs, then the best grown a leg at a time up
// to `maxLegs` (the trader's combo risk), each with the leg that leaves the
// best edge. Every combo's chance is its legs multiplied: different games
// move independently.
export function teamParlays(legs: PickLeg[], count: number, maxLegs = 3): Parlay[] {
  const pairs = buildParlays(legs, count * 2).filter((p) => teamFits([p.legs[0]!], p.legs[1]!))
  return growParlays(pairs, legs, maxLegs, teamFits, count).sort((a, b) => b.edgePp - a.edgePp).slice(0, count * 2)
}
