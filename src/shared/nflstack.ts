// The Stack, every game (2026-12-07: "That's the one i want to
// play easily every game", on Sam Darnold under 249.5 passing yards with
// Jaxon Smith-Njigba under 119.5 receiving yards).
//
// A quarterback's passing yards with his own top pass catcher's receiving
// yards, both the same way, picked for every game still to kick off:
// - where the feed sends its own stack slip for the game, that one, its
//   direction and its chance priced together;
// - otherwise the quarterback with the pass catcher on the highest receiving
//   yards line among the feed's linked pairs, pointed the way our game total
//   leans against Kalshi's main total line.
// It is the trader's own play: shown with what Kalshi's prices say, never
// recommended by our rules.
import type { NflPair, Slip, SlipLeg } from './nflcombos'

export type Lean = 'OVER' | 'UNDER'

export interface TotalLean { lean: Lean; ourOver: number; marketOver: number; line: number | null }

// The smallest lean, in points of over chance, that picks a direction.
export const MIN_LEAN_PP = 2

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

// Our game total against Kalshi's: on the rung the market puts nearest even,
// our over chance less the market's. Each board row carries both chances on
// its own side.
export function totalLean(rows: unknown): TotalLean | null {
  if (!Array.isArray(rows)) return null
  let best: { ourOver: number; marketOver: number; line: number | null } | null = null
  for (const r of rows as any[]) {
    if (String(r?.lane ?? '').toUpperCase() !== 'TOTAL') continue
    const our = num(r?.our_p), mkt = num(r?.market_p)
    const side = String(r?.side ?? '').toUpperCase()
    if (our === null || mkt === null || (side !== 'OVER' && side !== 'UNDER')) continue
    const ourOver = side === 'OVER' ? our : 1 - our
    const marketOver = side === 'OVER' ? mkt : 1 - mkt
    const nums = String(r?.ref ?? '').match(/\d+(\.\d+)?/g)
    const line = nums ? Number(nums[nums.length - 1]) : num(r?.line)
    if (!best || Math.abs(marketOver - 0.5) < Math.abs(best.marketOver - 0.5)) best = { ourOver, marketOver, line }
  }
  if (!best) return null
  const pp = (best.ourOver - best.marketOver) * 100
  if (Math.abs(pp) < MIN_LEAN_PP) return null
  return { lean: pp < 0 ? 'UNDER' : 'OVER', ...best }
}

export interface Stack {
  gameId: string
  team: string | null
  qb: string
  catcher: string
  lean: Lean
  legs: SlipLeg[]
  // Our chance both hit, priced together, and the two multiplied.
  joint: number
  product: number
  // Where it came from, in plain words.
  from: 'slip' | 'pair'
  why: string
}

// A pair of overs turned to the same pair of unders: both under is one less
// either over, so 1 − pA − pB + P(both over).
export function flipToUnders(pair: NflPair): { legs: SlipLeg[]; joint: number; product: number } | null {
  if (pair.legs.some((l) => l.side !== 'OVER')) return null
  const [a, b] = pair.legs as [SlipLeg, SlipLeg]
  const joint = 1 - a.pSide - b.pSide + pair.joint
  const product = (1 - a.pSide) * (1 - b.pSide)
  if (!(joint > 0 && joint < 1 && product > 0)) return null
  return { legs: pair.legs.map((l) => ({ ...l, side: 'UNDER' as const, pSide: 1 - l.pSide })), joint, product }
}

const isQb = (l: SlipLeg): boolean => l.stat === 'pass_yds'
const isCatch = (l: SlipLeg): boolean => l.stat === 'rec_yds'

// The stack for every game the feed covers, one per team at most.
export function gameStacks(pairs: NflPair[], slips: Slip[], leans: Map<string, TotalLean | null>): Stack[] {
  const out: Stack[] = []
  const done = new Set<string>()
  // The feed's own stack slips first, as sent.
  for (const s of slips) {
    if (s.key !== 'slip:stack' || s.legs.length !== 2) continue
    const qb = s.legs.find(isQb), c = s.legs.find((l) => l !== qb)
    if (!qb || !c || qb.side !== c.side || qb.gameId !== c.gameId) continue
    const product = qb.pSide * c.pSide
    out.push({
      gameId: qb.gameId, team: qb.team, qb: qb.player, catcher: c.player, lean: qb.side, legs: [qb, c], joint: s.chance, product, from: 'slip',
      why: `LazyEdge's own stack for this game: ${qb.player} and ${c.player} both ${qb.side.toLowerCase()}, priced together`
    })
    done.add(`${qb.gameId}|${qb.team ?? qb.player}`)
  }
  // Every other team: the quarterback with his pass catcher on the highest
  // receiving yards line, the way our game total leans.
  const best = new Map<string, NflPair>()
  for (const p of pairs) {
    const qb = p.legs.find(isQb), c = p.legs.find(isCatch)
    if (!qb || !c || p.legs.some((l) => l.side !== 'OVER')) continue
    const k = `${p.gameId}|${qb.team ?? qb.player}`
    if (done.has(k)) continue
    const had = best.get(k)
    const hadLine = had?.legs.find(isCatch)?.line ?? -1
    if (!had || c.line > hadLine) best.set(k, p)
  }
  for (const p of best.values()) {
    const lean = leans.get(p.gameId) ?? null
    if (!lean) continue
    const qb = p.legs.find(isQb)!, c = p.legs.find(isCatch)!
    const total = lean.line !== null ? ` ${lean.line}` : ''
    const leanWords = `our total leans ${lean.lean.toLowerCase()}${total}: ${(lean.ourOver * 100).toFixed(0)}% over against Kalshi's ${(lean.marketOver * 100).toFixed(0)}%`
    if (lean.lean === 'OVER') {
      out.push({ gameId: p.gameId, team: qb.team, qb: qb.player, catcher: c.player, lean: 'OVER', legs: [qb, c], joint: p.joint, product: p.product, from: 'pair', why: `${qb.player} and his top receiver by yards, both over, since ${leanWords}` })
    } else {
      const u = flipToUnders({ ...p, legs: [qb, c] })
      if (!u) continue
      out.push({ gameId: p.gameId, team: qb.team, qb: qb.player, catcher: c.player, lean: 'UNDER', legs: u.legs, joint: u.joint, product: u.product, from: 'pair', why: `${qb.player} and his top receiver by yards, both under, since ${leanWords}` })
    }
  }
  return out
}
