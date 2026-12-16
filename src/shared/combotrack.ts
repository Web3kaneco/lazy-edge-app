// How our combo picks did (2026-12-03: "track each one we publish
// even if I don't play it; need to see winners overall and how it does").
// Every combo the Combos screen shows is recorded once a day, played or not,
// with the group it showed in and the price we estimated; after the games
// each is graded from Kalshi's own result on every leg. Pure, so the screen,
// the morning report and the tests read the same numbers. It records and
// grades only; nothing here buys.

export type ShownGroup = 'recommended' | 'listed' | 'filtered'

// A leg as shown: its Kalshi contract and side, and the ask it showed at.
export interface ShownLeg { contract: string; side: 'yes' | 'no'; askC?: number }

export interface ShownCombo {
  id: string
  day: string
  at: number
  sport: 'NFL' | 'NBA'
  group: ShownGroup
  // Our chance under our rules (for a filtered one, what our rules made of
  // it), the estimate we showed, in cents, and whether it was bought.
  chance: number
  estimateC: number
  title: string
  legs: ShownLeg[]
  // Which way the list was built: market first from 4 Dec 2026, else the
  // earlier rules (legs at our own cut chance).
  system?: 'market_first'
}

// The trader's own choice on a combo (2026-12-04: "learn from
// what's cut on each user's preferences and show things they cut are hitting
// or things they select"): bought, or marked Not for me. Kept for good on the
// trader's own computer, never sent anywhere: each user learns from their own
// record only, nothing is pooled ("we are not sucking data in").
export type PickAction = 'bought' | 'cut'
export interface PickedCombo {
  id: string
  day: string
  at: number
  sport: 'NFL' | 'NBA'
  action: PickAction
  chance: number
  estimateC: number
  // What was paid a contract, for a bought one.
  priceC?: number
  title: string
  legs: ShownLeg[]
  system?: 'market_first'
}

export type Grade = 'won' | 'lost' | 'open'

// Lost as soon as one leg lost; won once every leg won.
export function gradeCombo(c: Pick<ShownCombo, 'legs'>, results: Record<string, 'yes' | 'no'>): Grade {
  let open = false
  for (const l of c.legs) {
    const r = results[l.contract]
    if (!r) { open = true; continue }
    if (r !== l.side) return 'lost'
  }
  return open ? 'open' : 'won'
}

export interface GroupScore {
  group: ShownGroup
  shown: number
  settled: number
  won: number
  // What our chances said on the settled ones, summed: wins expected.
  expectedWins: number
  // One contract each at the estimate, after Kalshi's taker fee, in dollars.
  pnlUsd: number
  costUsd: number
}

const fee = (p: number): number => 0.07 * p * (1 - p)

export function scoreShown(rows: ShownCombo[], results: Record<string, 'yes' | 'no'>): GroupScore[] {
  const groups: ShownGroup[] = ['recommended', 'listed', 'filtered']
  return groups.map((group) => {
    const mine = rows.filter((r) => r.group === group)
    const s: GroupScore = { group, shown: mine.length, settled: 0, won: 0, expectedWins: 0, pnlUsd: 0, costUsd: 0 }
    for (const r of mine) {
      const g = gradeCombo(r, results)
      if (g === 'open') continue
      const p = r.estimateC / 100
      s.settled++
      s.expectedWins += r.chance
      s.costUsd += p
      s.pnlUsd += (g === 'won' ? 1 - p : -p) - fee(p)
      if (g === 'won') s.won++
    }
    s.pnlUsd = Math.round(s.pnlUsd * 100) / 100
    s.costUsd = Math.round(s.costUsd * 100) / 100
    s.expectedWins = Math.round(s.expectedWins * 10) / 10
    return s
  })
}

// ── The trader's choices, graded ─────────────────────────────────────────
// What each leg is, in words the trader uses: the stat, over or under, and
// how the market priced it when shown. Priced near a coin flip is the
// player's standard line; a long shot is a rung above it, a favorite one below.
const STATS: [RegExp, string][] = [
  [/^KXNBA3PT-/, 'Threes'], [/^KXNBAPTS-/, 'Points'], [/^KXNBAREB-/, 'Rebounds'], [/^KXNBAAST-/, 'Assists'], [/^KXNBAPRA-/, 'Pts+reb+ast'],
  [/^KXNBAGAME-/, 'NBA team to win'], [/^KXNBASPREAD-/, 'NBA spread'], [/^KXNBATOTAL-/, 'NBA total'],
  [/^KXNFLRECYDS-/, 'Receiving yards'], [/^KXNFLREC-/, 'Receptions'], [/^KXNFLRSHYDS-/, 'Rushing yards'], [/^KXNFLPASSYDS-/, 'Passing yards'],
  [/^KXNFL[A-Z]*TD/, 'Touchdown'], [/^KXNFLGAME-/, 'NFL team to win']
]
export function legKind(l: ShownLeg): string {
  const stat = STATS.find(([re]) => re.test(l.contract))?.[1] ?? 'Other'
  const side = /to win$/.test(stat) ? (l.side === 'yes' ? '' : ' (no)') : l.side === 'yes' ? ' over' : ' under'
  const band = l.askC == null ? '' : l.askC < 45 ? ', long shot' : l.askC <= 60 ? ', standard line' : ', favorite'
  return `${stat}${side}${band}`
}

export type Choice = 'bought' | 'cut' | 'skipped'
export interface ChoiceScore {
  choice: Choice
  combos: number
  settled: number
  won: number
  expectedWins: number
  // One contract each: at the price paid for a bought one, at the estimate
  // shown for the rest, after Kalshi's taker fee, in dollars.
  pnlUsd: number
  costUsd: number
  // Legs graded so far, and how many hit.
  legs: number
  legsHit: number
}
export interface KindCount { legs: number; hit: number }
export interface KindRow { kind: string; bought: KindCount; cut: KindCount; skipped: KindCount }
export interface TrackScore { days: number; groups: GroupScore[]; waiting: number; choices: ChoiceScore[]; kinds: KindRow[] }

// Bought, cut and skipped (shown but neither), each combo once. A combo
// bought after it was cut counts as bought.
export function scoreChoices(shown: ShownCombo[], picks: PickedCombo[], results: Record<string, 'yes' | 'no'>, maxKinds = 12): { choices: ChoiceScore[]; kinds: KindRow[] } {
  const bought = new Map<string, PickedCombo>(), cut = new Map<string, PickedCombo>()
  for (const p of picks) (p.action === 'bought' ? bought : cut).set(p.id, p)
  for (const id of bought.keys()) cut.delete(id)
  const skipped = new Map<string, ShownCombo>()
  for (const s of shown) if (!bought.has(s.id) && !cut.has(s.id) && !skipped.has(s.id)) skipped.set(s.id, s)
  const sets: [Choice, { legs: ShownLeg[]; chance: number; estimateC: number; priceC?: number }[]][] = [
    ['bought', [...bought.values()]], ['cut', [...cut.values()]], ['skipped', [...skipped.values()]]
  ]
  const kinds = new Map<string, KindRow>()
  const zero = (): KindCount => ({ legs: 0, hit: 0 })
  const choices = sets.map(([choice, list]) => {
    const s: ChoiceScore = { choice, combos: list.length, settled: 0, won: 0, expectedWins: 0, pnlUsd: 0, costUsd: 0, legs: 0, legsHit: 0 }
    for (const c of list) {
      for (const l of c.legs) {
        const r = results[l.contract]
        if (!r) continue
        const hit = r === l.side
        s.legs++; if (hit) s.legsHit++
        const k = legKind(l)
        const row = kinds.get(k) ?? { kind: k, bought: zero(), cut: zero(), skipped: zero() }
        row[choice].legs++; if (hit) row[choice].hit++
        kinds.set(k, row)
      }
      const g = gradeCombo(c, results)
      if (g === 'open') continue
      const p = (c.priceC ?? c.estimateC) / 100
      s.settled++
      s.expectedWins += c.chance
      s.costUsd += p
      s.pnlUsd += (g === 'won' ? 1 - p : -p) - fee(p)
      if (g === 'won') s.won++
    }
    s.pnlUsd = Math.round(s.pnlUsd * 100) / 100
    s.costUsd = Math.round(s.costUsd * 100) / 100
    s.expectedWins = Math.round(s.expectedWins * 10) / 10
    return s
  })
  const total = (r: KindRow): number => r.bought.legs + r.cut.legs + r.skipped.legs
  return { choices, kinds: [...kinds.values()].sort((a, b) => total(b) - total(a) || a.kind.localeCompare(b.kind)).slice(0, maxKinds) }
}

// The legs still waiting for a result, each once.
export function openLegs(rows: Pick<ShownCombo, 'legs'>[], results: Record<string, 'yes' | 'no'>): string[] {
  const out = new Set<string>()
  for (const r of rows) if (gradeCombo(r, results) === 'open') for (const l of r.legs) if (!results[l.contract]) out.add(l.contract)
  return [...out]
}
