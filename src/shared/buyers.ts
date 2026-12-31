// Who the maker sells to (2026-12-31: "block people who obscured their
// customer id ... look for sharps and block their id also ... the same people
// spamming the same parlay over and over again"). Kalshi shows a maker a
// public ID for each buyer who asks, the same one every time, never a name.
// Everything here stays on this computer.
//
// What the grade behind it found (161,390 parlays asked for,
// 20 to 29 December 2026): buyers ahead of Kalshi's prices on some
// nights were not reliably ahead on the others, and before games not at all.
// So the sharps list is a caution, not a proven edge, and the screen says so.

// What Kalshi sends in place of the ID when a buyer hides it (its docs: the
// SHA-256 of nothing), the same for every hidden buyer.
export const HIDDEN_BUYER = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
export const isHiddenBuyer = (id: string): boolean => !id || id === HIDDEN_BUYER

export interface AskedParlay { creator: string; market: string; misses?: number; legs: [string, 'yes' | 'no', number | null][] }

// A parlay that can be graded against its price: every leg on its own game, so
// the legs multiply, and each with a real price. A mid of exactly 50c is left
// out: a finished game's empty book (1c bid, 99c ask) reads as one, which made
// buyers asking late look brilliant. So is a leg all but decided.
export function gradable(r: AskedParlay): boolean {
  if (r.misses || !Array.isArray(r.legs) || r.legs.length < 2 || r.legs.length > 12 || isHiddenBuyer(r.creator)) return false
  if (r.legs.some(([, , mid]) => typeof mid !== 'number' || mid === 50 || mid <= 2 || mid >= 98)) return false
  return new Set(r.legs.map(([c]) => c.split('-')[1])).size === r.legs.length
}

// One buyer's night: parlays graded, cents won over the price in all, and the
// spread luck alone would give (variance, cents squared).
export type BuyerNight = [n: number, overC: number, varC: number]
export const MIN_A_NIGHT = 5
const LEVELS = [0.05, 0.12, 0.25, 0.45]
const level = (p: number): number => LEVELS.filter((x) => p >= x).length

// Each buyer's night set against the other buyers' at a like price, everyone
// counted once, so a night the favorites all won makes nobody a sharp.
export function gradeNight(rows: AskedParlay[], results: Map<string, unknown>): Record<string, BuyerNight> {
  const seen = new Set<string>()
  const graded: { id: string; lv: number; p: number; over: number }[] = []
  for (const r of rows) {
    const key = `${r.creator}|${r.market}`
    if (seen.has(key) || !gradable(r)) continue
    seen.add(key)
    const ends = r.legs.map(([c]) => results.get(c))
    if (ends.some((e) => e !== 'yes' && e !== 'no')) continue
    const p = r.legs.reduce((a, [, , mid]) => a * (mid! / 100), 1)
    const won = r.legs.every(([, side], i) => ends[i] === side)
    graded.push({ id: r.creator, lv: level(p), p, over: ((won ? 1 : 0) - p) * 100 })
  }
  const cells = new Map<number, Map<string, { n: number; sum: number }>>()
  for (const g of graded) {
    const cell = cells.get(g.lv) ?? cells.set(g.lv, new Map()).get(g.lv)!
    const who = cell.get(g.id) ?? cell.set(g.id, { n: 0, sum: 0 }).get(g.id)!
    who.n++; who.sum += g.over
  }
  const usual = new Map([...cells].map(([lv, cell]) => [lv, [...cell.values()].reduce((a, x) => a + x.sum / x.n, 0) / cell.size]))
  const out: Record<string, BuyerNight> = {}
  for (const g of graded) {
    const x = (out[g.id] ??= [0, 0, 0])
    x[0]++; x[1] += g.over - usual.get(g.lv)!; x[2] += g.p * (1 - g.p) * 1e4
  }
  for (const [id, x] of Object.entries(out)) if (x[0] < MIN_A_NIGHT) delete out[id]
  return out
}

export interface BuyerRecord { id: string; parlays: number; nights: number; ahead: number; overC: number; score: number }
export function buyerRecords(nights: Record<string, BuyerNight>[]): BuyerRecord[] {
  const all = new Map<string, { n: number; over: number; v: number; nights: number; ahead: number }>()
  for (const night of nights) for (const [id, [n, over, v]] of Object.entries(night)) {
    const x = all.get(id) ?? all.set(id, { n: 0, over: 0, v: 0, nights: 0, ahead: 0 }).get(id)!
    x.n += n; x.over += over; x.v += v; x.nights++; if (over > 0) x.ahead++
  }
  return [...all].map(([id, x]) => ({ id, parlays: x.n, nights: x.nights, ahead: x.ahead, overC: Math.round((x.over / x.n) * 10) / 10, score: x.v > 0 ? Math.round((x.over / Math.sqrt(x.v)) * 100) / 100 : 0 }))
}

// On the sharps list: at least 30 graded parlays over 3 nights, ahead by twice
// what luck usually gives, and ahead on most of those nights.
export const SHARP = { parlays: 30, nights: 3, score: 2, aheadShare: 0.6 } as const
export const isSharp = (r: BuyerRecord): boolean =>
  r.parlays >= SHARP.parlays && r.nights >= SHARP.nights && r.score >= SHARP.score && r.ahead >= Math.ceil(r.nights * SHARP.aheadShare)

export interface BuyerRules { skipHidden: boolean; skipSharps: boolean; repeatLimit: number }
export type BuyerSkip = 'hidden_buyer' | 'sharp_buyer' | 'repeat_buyer' | 'blocked_buyer'
// Why a buyer is not quoted, or null. A block or an allow set by hand wins over
// the lists; an allow cannot reach a hidden buyer, whose ID is everyone's.
export function buyerSkip(id: string, about: { blocked: boolean; allowed: boolean; sharp: boolean; asks: number }, s: BuyerRules): BuyerSkip | null {
  if (isHiddenBuyer(id)) return s.skipHidden ? 'hidden_buyer' : null
  if (about.blocked) return 'blocked_buyer'
  if (about.allowed) return null
  if (s.skipSharps && about.sharp) return 'sharp_buyer'
  if (s.repeatLimit > 0 && about.asks > s.repeatLimit) return 'repeat_buyer'
  return null
}

export interface BuyersView {
  // Requests today from buyers who hide their ID, and all requests today.
  hidden: number
  asked: number
  sharps: (BuyerRecord & { allowed: boolean })[]
  blocked: string[]
  // Today's most repeated: one buyer, one parlay.
  repeats: { id: string; asks: number; legs: string; blocked: boolean; allowed: boolean }[]
  overLimit: number
  // Days of requests graded so far, and why the last try failed.
  days: number
  problem: string | null
}
export const shortBuyer = (id: string): string => id.slice(0, 8)
