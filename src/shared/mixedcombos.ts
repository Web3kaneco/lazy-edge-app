// NBA + NFL combos (2026-12-10: "mixed combos for nba and nfl
// tonight ... with lazy edge info then data we invested to build combos for
// us"). Legs only from stats where Lazy Edge's own main picks have beaten
// their Kalshi price over the season (combov2 LEG_EDGE_PP): NBA rebounds,
// assists and points, NFL rushing yards. Each leg is the feed's own side at
// its main line, priced at Kalshi's mid. Every combo has at least one NBA leg
// and one NFL leg, each on a different game, so the legs are counted as
// independent and the edge is only what the measured leg edges add up to.
// Bought only at or under fair (tryCombo's v2 check). Pure, for the tests.
import type { ComboPick } from './combos'
import { LEG_EDGE_PP, legBlocked, V2, v2Read, type V2Read } from './combov2'
import type { PickLeg } from './parlays'

const seriesOf = (contract: string): string => String(contract.split('-')[0] ?? '').toUpperCase()
export const isMeasured = (contract: string): boolean => seriesOf(contract) in LEG_EDGE_PP

// The rung of each NFL player and stat nearest even: the main line, the one
// the season's measured picks were on. The feed's board lists many rungs, and
// one far from even is where its number has been wrong.
export function mainLines(legs: PickLeg[]): PickLeg[] {
  const best = new Map<string, PickLeg>()
  for (const l of legs) {
    const k = `${l.player.toLowerCase()}|${seriesOf(l.contract)}`
    const b = best.get(k)
    if (!b || Math.abs(l.askC - 50) < Math.abs(b.askC - 50)) best.set(k, l)
  }
  return [...best.values()]
}

export interface MixedMid { bidC: number; askC: number }
export interface MixedPick extends ComboPick { read: V2Read }

// The side's mid in cents from a YES book, or null when the book is one sided
// or too wide for its mid to mean anything.
export function sideMidC(book: MixedMid | undefined, side: 'yes' | 'no'): number | null {
  if (!book || !(book.bidC > 0) || !(book.askC < 100) || book.askC < book.bidC || book.askC - book.bidC > V2.maxSpreadC) return null
  const mid = (book.bidC + book.askC) / 2
  return Math.round((side === 'yes' ? mid : 100 - mid) * 100) / 100
}

// Every combo of `size` legs with at least one leg of each sport, no two on
// one game and no player twice, that clears `minEdgePp` after the fee even
// at fair; best edge first, and no leg in two of the combos returned.
export function mixedPicks(nba: PickLeg[], nfl: PickLeg[], books: Map<string, MixedMid>, size: number, minEdgePp: number, limit: number): MixedPick[] {
  const priced = (ls: PickLeg[]): (PickLeg & { midC: number })[] => ls
    .filter((l) => isMeasured(l.contract))
    .flatMap((l) => { const midC = sideMidC(books.get(l.contract), l.side); return midC === null || legBlocked({ contract: l.contract, side: l.side, midC }) ? [] : [{ ...l, midC }] })
    .sort((a, b) => b.midC - a.midC)
    .slice(0, 14)
  const A = priced(nba), B = priced(nfl)
  const pool = [...A, ...B]
  const n = Math.min(Math.max(2, size), V2.maxLegs)
  const found: MixedPick[] = []
  const walk = (from: number, chosen: (PickLeg & { midC: number })[]): void => {
    if (chosen.length === n) {
      if (!chosen.some((l) => l.sport === 'NBA') || !chosen.some((l) => l.sport === 'NFL')) return
      const read = v2Read(chosen.map((l) => ({ contract: l.contract, side: l.side, midC: l.midC })))
      if (read.blocked || read.edgeAtFairPp < minEdgePp) return
      found.push({
        legs: chosen.map((l) => ({ signalKey: `mixed:${l.contract}:${l.side}`, gameId: l.gameId, title: l.label ?? `${l.player} ${l.side === 'yes' ? 'over' : 'under'} ${l.line} ${l.stat}`, contract: l.contract, side: l.side, ourP: Math.min(0.99, (l.midC + (LEG_EDGE_PP[seriesOf(l.contract)] ?? 0)) / 100), askC: l.askC, edgePp: LEG_EDGE_PP[seriesOf(l.contract)] ?? 0 })),
        chance: read.honestC / 100, legsPriceC: read.fairC, source: 'mixed', read
      })
      return
    }
    for (let i = from; i < pool.length; i++) {
      const l = pool[i]!
      if (chosen.some((c) => c.gameCode === l.gameCode || c.gameId === l.gameId || c.player.toLowerCase() === l.player.toLowerCase())) continue
      walk(i + 1, [...chosen, l])
    }
  }
  walk(0, [])
  const used = new Set<string>()
  const out: MixedPick[] = []
  for (const p of found.sort((a, b) => b.read.edgeAtFairPp - a.read.edgeAtFairPp)) {
    if (p.legs.some((l) => used.has(l.contract))) continue
    for (const l of p.legs) used.add(l.contract)
    out.push(p)
    if (out.length >= limit) break
  }
  return out
}
