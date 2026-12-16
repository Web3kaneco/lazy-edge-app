// Combo system v2 (2026-12-09: "Yes rebuild ... we have all the
// data now to fix it up"). What the data said, and so what this does:
//
// - Every combo bought since 2026-11-23 lost about $57 on $161. The older
//   combo screen systems went 0 for 31; only market first (each leg at
//   Kalshi's own mid, the measured link in full) matched how often combos
//   hit, and carried no edge by itself.
// - Lazy Edge's own main prop picks, 10,163 of them this season, beat their
//   price by 2.1 points on rebounds, 1.9 on assists and 0.8 on points. That is
//   the edge a leg brings, not the feed's own stated chance, which ran far
//   higher than what came true.
// - Player overs priced as long shots and passing yards overs lost badly in
//   what we bought (1 of 11 passing yards overs hit).
// - Across three nights of everyone's Kalshi parlays, buyers paid more than
//   fair in almost every shape; only two legs came near fair.
//
// So a combo is worth buying only at or under fair (the legs' Kalshi mids
// multiplied, times the measured link), and only when the legs' honest
// chance, each leg's mid plus the edge Lazy Edge has shown on that stat,
// clears the price and the fee. Pure, so the bots, the combo screen and the
// tests read the same numbers.
import { FEES } from './ruleset'

// Kalshi's taker fee in cents a contract at a price in cents.
const kalshiFeeC = (priceC: number): number => { const p = Math.min(1, Math.max(0, priceC / 100)); return FEES.kalshiTakerCoef * 100 * p * (1 - p) }

export interface V2Leg { contract: string; side: 'yes' | 'no'; midC: number | null }

// Points over price Lazy Edge's own picks have beaten their price by, per
// stat series, 2026-10-21 to 2026-12-08. Anything else brings none. NFL
// rushing yards (2026-12-10, for the NBA + NFL combos): the feed's main picks
// this season hit 48.75% against an average price of 47.6c over 240 picks,
// the only NFL prop stat ahead of its price; a thin sample, so counted at 1.1.
export const LEG_EDGE_PP: Record<string, number> = { KXNBAREB: 2.1, KXNBAAST: 1.9, KXNBAPTS: 0.8, KXNFLRSHYDS: 1.1 }
export const V2 = {
  // Combos bought are two or three legs: where prices come near fair.
  maxLegs: 3,
  // A leg's book no wider than this, so its mid means something.
  maxSpreadC: 6
}

const seriesOf = (contract: string): string => String(contract.split('-')[0] ?? '').toUpperCase()

// A leg the data says not to use, or null.
export function legBlocked(l: V2Leg): string | null {
  const s = seriesOf(l.contract)
  if (s === 'KXNFLPASSYDS' && l.side === 'yes') return 'a passing yards over (1 of 11 hit in what we bought)'
  if (l.side === 'yes' && l.midC !== null && l.midC < 35 && !/GAME$|SPREAD$/.test(s)) return `a long shot over at ${l.midC.toFixed(0)}c`
  if (l.midC === null) return 'a leg with no two sided Kalshi book'
  return null
}

export const legEdgePp = (l: Pick<V2Leg, 'contract' | 'side'>): number => (l.side === 'yes' || l.side === 'no' ? LEG_EDGE_PP[seriesOf(l.contract)] ?? 0 : 0)

export interface V2Read { fairC: number; honestC: number; edgeAtFairPp: number; blocked: string | null }

// The fair price and the honest chance for a set of legs and a measured link
// (1 where the legs are on different games or the link is unmeasured).
export function v2Read(legs: V2Leg[], link = 1): V2Read {
  const blocked = legs.length < 2 ? 'fewer than two legs' : legs.length > V2.maxLegs ? `${legs.length} legs (combos bought are ${V2.maxLegs} at most)` : legs.map(legBlocked).find((x) => x) ?? null
  const mids = legs.map((l) => (l.midC ?? 0) / 100)
  const honest = legs.map((l) => Math.min(0.99, ((l.midC ?? 0) + legEdgePp(l)) / 100))
  const lift = Math.max(1, link)
  const fairC = Math.round(Math.min(mids.reduce((a, p) => a * p, 1) * lift, ...mids) * 10000) / 100
  const honestC = Math.round(Math.min(honest.reduce((a, p) => a * p, 1) * lift, ...honest) * 10000) / 100
  return { fairC, honestC, edgeAtFairPp: Math.round((honestC - fairC - kalshiFeeC(fairC)) * 100) / 100, blocked }
}

// Whether a quote is worth taking: at or under fair, and the honest chance
// clears it and the fee by the minimum.
export function v2Verdict(read: V2Read, quoteC: number, minEdgePp: number): { ok: boolean; edgePp: number; why: string } {
  const edgePp = Math.round((read.honestC - quoteC - kalshiFeeC(quoteC)) * 100) / 100
  if (read.blocked) return { ok: false, edgePp, why: `left out: ${read.blocked}` }
  if (quoteC > read.fairC + 0.05) return { ok: false, edgePp, why: `the quote ${quoteC.toFixed(1)}c is over fair ${read.fairC.toFixed(1)}c (the legs' Kalshi mids multiplied${read.fairC > 0 ? ', with the measured link' : ''})` }
  if (edgePp < minEdgePp) return { ok: false, edgePp, why: `the honest chance ${read.honestC.toFixed(1)}% leaves ${edgePp.toFixed(1)} points after the fee at ${quoteC.toFixed(1)}c, under the ${minEdgePp} point minimum` }
  return { ok: true, edgePp, why: `at ${quoteC.toFixed(1)}c, at or under fair ${read.fairC.toFixed(1)}c, the honest chance ${read.honestC.toFixed(1)}% leaves ${edgePp.toFixed(1)} points after the fee` }
}
