// The combo hunter (2026-12-18: "we need to get the best combos without
// the same ones over and over again ... finding the right combos to take at
// the right price"; "keep using the edge to decide"; "do both").
//
// Why it buys where it buys: across 654 combos other traders bought on Kalshi
// from 8 to 15 December, the ones where Lazy Edge's own chance sat 2c or more
// over the price paid made the buyer about 17c a contract (119 combos, almost
// all game lines on different games, nearly all bought as the parlay, YES).
// Within 2c of ours they made about 8c, and where ours said they overpaid,
// about 4c. Kalshi's own leg prices did not separate them. One night (9 Dec)
// carries much of it, so it starts small.
//
// It builds combos of pregame game lines (winners, spreads, totals), every leg
// on a different game, each leg on the side our chance favours over Kalshi's
// mid. Our chance for the combo is the legs multiplied, as the maker's own
// check reads it (shared/maker.ts systemChanceC). It asks makers for a price
// on the best few, never the same combo twice within a day, no leg in more
// than a set number of its combos a day, and buys only when our chance beats
// the price by the gap after Kalshi's taker fee. Pure, so the hunter, the
// screen and the tests read the same numbers.

export interface HunterSettings {
  // Our chance must beat the price by this many cents a contract after the fee.
  minGapC: number
  // The most one combo may cost, and all the hunter's combos in one trading day.
  maxComboUsd: number
  maxDayUsd: number
  maxCombosDay: number
  // Two legs up to this many.
  maxLegs: number
  // How many of the day's combos one game may sit in (any of its rungs or lines).
  legMax: number
  // A combo asked for is not asked for again within this many hours.
  repeatHours: number
  // How often it looks, and how many prices it asks for each look.
  everyMin: number
  perRun: number
}

export const HUNTER_DEFAULTS: HunterSettings = { minGapC: 2, maxComboUsd: 3, maxDayUsd: 15, maxCombosDay: 5, maxLegs: 3, legMax: 2, repeatHours: 24, everyMin: 5, perRun: 2 }

// Bounds a leg must sit in: the price not a long shot or near certain, the
// book tight enough for its mid to mean something, and our gap over the mid
// under the size the graded record calls model error (shared/parlays.ts).
// 2026-12-18: the cap was 20, and the first look bought three NFL combos on
// 13 to 18 point gaps the API itself labels RATING_Q (our team rating and the
// books' line far apart). Gaps that large are where our number is off, so the
// cap is 10 and a flagged game is never a leg.
export const HUNTER_LEG = { minMidC: 15, maxMidC: 85, maxSpreadC: 6, maxGapPp: 10 } as const

const clampN = (v: unknown, lo: number, hi: number, d: number): number => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d }
export function readHunterSettings(v: unknown): HunterSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const d = HUNTER_DEFAULTS
  return {
    minGapC: clampN(o.minGapC, 0.5, 20, d.minGapC),
    maxComboUsd: clampN(o.maxComboUsd, 1, 50, d.maxComboUsd),
    maxDayUsd: clampN(o.maxDayUsd, 1, 500, d.maxDayUsd),
    maxCombosDay: Math.round(clampN(o.maxCombosDay, 1, 50, d.maxCombosDay)),
    maxLegs: Math.round(clampN(o.maxLegs, 2, 4, d.maxLegs)),
    legMax: Math.round(clampN(o.legMax, 1, 10, d.legMax)),
    repeatHours: clampN(o.repeatHours, 1, 168, d.repeatHours),
    everyMin: clampN(o.everyMin, 2, 60, d.everyMin),
    perRun: Math.round(clampN(o.perRun, 1, 5, d.perRun))
  }
}

export interface HunterLeg {
  contract: string
  side: 'yes' | 'no'
  sport: 'NBA' | 'NFL'
  gameId: string
  // Kalshi's game code, shared by every market on one game.
  gameCode: string
  title: string
  startsAt: number | null
  // The feed's own chance this side hits, and Kalshi's book on this side.
  ourP: number
  midC: number
  bidC: number
  spreadC: number
  // The API flags this game: our rating and the books' line far apart
  // (RATING_Q on any of its winner, spread or total rows). Never a leg.
  flagged?: boolean
}

export interface HunterCandidate {
  key: string
  legs: HunterLeg[]
  // Our chance and Kalshi's fair (the mids multiplied), in cents.
  ourC: number
  fairC: number
  // What the legs' bids multiply to: a quote under this does not add up.
  bidsC: number
  gapC: number
}

const r2 = (x: number): number => Math.round(x * 100) / 100
export const legKey = (l: Pick<HunterLeg, 'contract' | 'side'>): string => `${l.contract}:${l.side}`
export const comboKey = (legs: Pick<HunterLeg, 'contract' | 'side'>[]): string => legs.map(legKey).sort().join('+')
// Kalshi's taker fee in cents a contract at a price in cents.
export const takerFeeC = (priceC: number): number => { const p = Math.min(1, Math.max(0, priceC / 100)); return 7 * p * (1 - p) }

export function usableLeg(l: HunterLeg, now: number): boolean {
  if (l.startsAt !== null && l.startsAt <= now) return false
  if (l.flagged) return false
  if (!(l.ourP > 0 && l.ourP < 1)) return false
  if (l.midC < HUNTER_LEG.minMidC || l.midC > HUNTER_LEG.maxMidC || l.spreadC > HUNTER_LEG.maxSpreadC) return false
  const gap = l.ourP * 100 - l.midC
  return gap > 0 && gap <= HUNTER_LEG.maxGapPp
}

function make(legs: HunterLeg[]): HunterCandidate {
  const ourC = r2(legs.reduce((a, l) => a * l.ourP, 1) * 100)
  const fairC = r2(legs.reduce((a, l) => a * (l.midC / 100), 1) * 100)
  const bidsC = r2(legs.reduce((a, l) => a * (l.bidC / 100), 1) * 100)
  return { key: comboKey(legs), legs, ourC, fairC, bidsC, gapC: r2(ourC - fairC) }
}

// The combos worth asking a price for, best first. `asked` is when each combo
// was last asked for, `legUse` how many of today's hunter combos hold each
// game (by Kalshi game code, so TEN by 2 and TEN by 3 count as one game),
// `bought` the combos already held. Each game appears at most once in what
// comes back, so one look spreads across games instead of asking for the same
// favourite in every combo.
export function hunterCandidates(all: HunterLeg[], s: HunterSettings, o: { now: number; asked: Record<string, number>; legUse: Record<string, number>; bought: Set<string>; limit: number }): HunterCandidate[] {
  const legs = all.filter((l) => usableLeg(l, o.now) && (o.legUse[l.gameCode] ?? 0) < s.legMax)
    .sort((a, b) => (b.ourP * 100 - b.midC) - (a.ourP * 100 - a.midC)).slice(0, 30)
  const fresh = (c: HunterCandidate): boolean => !o.bought.has(c.key) && !(o.now - (o.asked[c.key] ?? 0) < s.repeatHours * 3_600_000)
  const worth = (c: HunterCandidate): boolean => c.gapC - takerFeeC(c.fairC) >= s.minGapC
  const out: HunterCandidate[] = []
  const pairs: HunterCandidate[] = []
  for (let i = 0; i < legs.length; i++) for (let j = i + 1; j < legs.length; j++) if (legs[i]!.gameCode !== legs[j]!.gameCode) pairs.push(make([legs[i]!, legs[j]!]))
  out.push(...pairs)
  if (s.maxLegs >= 3) {
    const seeds = [...pairs].sort((a, b) => b.gapC - a.gapC).slice(0, 40)
    for (const p of seeds) for (const l of legs) if (p.legs.every((x) => x.gameCode !== l.gameCode && legKey(x) !== legKey(l))) out.push(make([...p.legs, l]))
  }
  if (s.maxLegs >= 4) {
    const seeds = out.filter((c) => c.legs.length === 3).sort((a, b) => b.gapC - a.gapC).slice(0, 30)
    for (const p of seeds) for (const l of legs) if (p.legs.every((x) => x.gameCode !== l.gameCode && legKey(x) !== legKey(l))) out.push(make([...p.legs, l]))
  }
  const seen = new Set<string>()
  const used = new Set<string>()
  const picked: HunterCandidate[] = []
  for (const c of out.sort((a, b) => b.gapC - a.gapC)) {
    if (picked.length >= o.limit) break
    if (seen.has(c.key) || !worth(c) || !fresh(c)) continue
    seen.add(c.key)
    if (c.legs.some((l) => used.has(l.gameCode))) continue
    for (const l of c.legs) used.add(l.gameCode)
    picked.push(c)
  }
  return picked
}

// Buy only when our chance beats the price by the gap after the taker fee.
export function hunterVerdict(ourC: number, quoteC: number, minGapC: number): { buy: boolean; edgeC: number; feeC: number; why: string } {
  const feeC = r2(takerFeeC(quoteC))
  const edgeC = r2(ourC - quoteC - feeC)
  return edgeC >= minGapC
    ? { buy: true, edgeC, feeC, why: `ours ${ourC.toFixed(1)}c, price ${quoteC.toFixed(1)}c, fee ${feeC.toFixed(2)}c: ${edgeC.toFixed(1)}c a contract over the ${minGapC}c gap` }
    : { buy: false, edgeC, feeC, why: `ours ${ourC.toFixed(1)}c, price ${quoteC.toFixed(1)}c, fee ${feeC.toFixed(2)}c: ${edgeC.toFixed(1)}c, under the ${minGapC}c gap` }
}

export interface HunterEvent { at: number; kind: 'looked' | 'asked' | 'passed' | 'bought' | 'no_quote' | 'error' | 'on' | 'off' | 'capped'; title: string; detail: string }
export interface HunterDay { asked: number; bought: number; spentUsd: number }
export interface HunterRecord { n: number; settled: number; won: number; costUsd: number; pnlUsd: number }
export interface HunterState { on: boolean; onSince: number | null; settings: HunterSettings; today: HunterDay; record: HunterRecord; events: HunterEvent[]; lastLook: number | null; problem: string | null }
