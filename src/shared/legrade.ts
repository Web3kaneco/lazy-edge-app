// Lazy Edge's grade on a combo, and the crowd asking for it (2026-12-10: "to act a combo needs a Lazy Edge grade by it", and "the
// percentage we see coming in, like tons of people taking this combo").
//
// The grade is Lazy Edge's own chance that every leg hits, priced together,
// against what Kalshi's prices say the combo is worth. It sits beside the
// card's pricing math and changes none of it: fair, the most worth paying and
// v2 still decide Buy. Each leg says which side of Kalshi Lazy Edge is on, so
// a pair built on a leg Lazy Edge thinks is the wrong side (Sam Passer over
// 249.5 at 44c, ours 37%) shows it before anyone pays.
import type { Parlay, PickLeg } from './parlays'

export type Letter = 'A' | 'B' | 'C' | 'D' | 'F'

// Points of Lazy Edge's chance over Kalshi's fair price for each letter.
export const GRADE_FROM: readonly [Letter, number][] = [['A', 5], ['B', 2], ['C', -2], ['D', -5]]
// A leg this far from Kalshi has, in the graded record, mostly been our model
// being wrong (22% of such gaps came true through 2026-12-02, GAP_TRUST).
export const BIG_GAP_PP = 20

export interface LeView {
  // Lazy Edge's chance every leg hits, priced together where the legs move
  // together.
  chance: number
  // Lazy Edge's chance of each leg's own side, and Kalshi's mid on that side.
  legs: number[]
  market: number[]
  // What Kalshi's own prices say the combo is worth, in cents.
  fairC: number
}

export interface LegGrade { p: number; marketP: number; gapPp: number; agrees: boolean; big: boolean }
export interface Grade { letter: Letter; chance: number; fairC: number; edgePp: number; legs: LegGrade[]; against: number; big: number }

const r1 = (x: number): number => Math.round(x * 10) / 10

export function letterOf(edgePp: number): Letter {
  for (const [l, from] of GRADE_FROM) if (edgePp >= from) return l
  return 'F'
}

// Lazy Edge's view of a combo: the one the picker set where the card's own
// chance is Kalshi's (market first, the Stack), otherwise the feed's raw
// chances, which every other kind of combo already carries.
export function leViewOf(p: Parlay): LeView | null {
  if (p.le) return p.le
  if (p.system === 'market_first') return null
  const legs = p.legs.map((l) => l.rawP)
  if (legs.some((x) => !(x > 0 && x < 1))) return null
  const lift = p.lift > 0 ? p.lift : 1
  return { chance: Math.min(0.99, legs.reduce((a, x) => a * x, 1) * lift), legs, market: p.legs.map((l) => l.askC / 100), fairC: p.estimateC }
}

export function gradeOf(v: LeView): Grade {
  const legs = v.legs.map((p, i) => {
    const m = v.market[i] ?? p
    const gapPp = r1((p - m) * 100)
    return { p, marketP: m, gapPp, agrees: gapPp >= 0, big: Math.abs(gapPp) >= BIG_GAP_PP }
  })
  const edgePp = r1(v.chance * 100 - v.fairC)
  return { letter: letterOf(edgePp), chance: v.chance, fairC: v.fairC, edgePp, legs, against: legs.filter((l) => !l.agrees && l.gapPp <= -2).length, big: legs.filter((l) => l.big).length }
}

export function gradeParlay(p: Parlay): Grade | null {
  const v = leViewOf(p)
  return v ? gradeOf(v) : null
}

// One leg in words: "Lazy Edge 37% vs Kalshi 44%, leans the other side".
export function legWords(l: PickLeg, g: LegGrade): string {
  const lean = Math.abs(g.gapPp) < 2 ? 'about level' : g.agrees ? `leans this side, ${g.gapPp > 0 ? '+' : ''}${g.gapPp}` : `leans the other side, ${g.gapPp}`
  return `LazyEdge ${(g.p * 100).toFixed(0)}% vs Kalshi ${(g.marketP * 100).toFixed(0)}%, ${lean}${g.big ? ' (a gap this big has mostly been our model wrong)' : ''}`
}

// ── The crowd ───────────────────────────────────────────────────────────────
// From every Kalshi combo request today (combos/requestLog.ts): for each leg,
// how many different requesters asked for a combo with it, how many asked for
// the other side of the same line, and how many asked for anything on that
// game; and how many asked for this exact combo.
export interface CrowdLeg { people: number; otherSide: number; gamePeople: number }
export interface Crowd { legs: CrowdLeg[]; combo: number; since: number }

export const sharePct = (l: CrowdLeg): number => (l.gamePeople > 0 ? Math.round((l.people / l.gamePeople) * 1000) / 10 : 0)

export function crowdLegWords(l: CrowdLeg): string {
  if (!l.people && !l.otherSide) return 'nobody asked today'
  const share = sharePct(l)
  return `${l.people.toLocaleString('en-US')} ${l.people === 1 ? 'person' : 'people'}${l.gamePeople ? `, ${share}% of this game's askers` : ''}${l.otherSide ? `; ${l.otherSide.toLocaleString('en-US')} on the other side` : ''}`
}
