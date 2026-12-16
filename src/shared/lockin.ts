// Open combos during the game (2026-12-07: "interested in the last
// leg sometimes and seeing cash out options on some things especially in
// combos").
//
// Every combo held on Kalshi, bought here or in Kalshi's own app, read leg by
// leg: which legs are in, which are out, which are still to play, and with
// one leg left, the hedge that pays the same whichever way that leg goes.
// Pure, so the screen, the main process and the tests read the same numbers.

export type LegState = 'won' | 'lost' | 'open'

export interface OpenComboLeg {
  contract: string
  // The side the combo needs.
  side: 'yes' | 'no'
  title: string
  state: LegState
  // Kalshi's book on the side the combo needs, in cents, and the ask on the
  // other side, which is the hedge.
  bidC: number | null
  askC: number | null
  hedgeAskC: number | null
}

export interface LockIn {
  // Buy this many of the last leg's other side at its ask.
  contract: string
  side: 'yes' | 'no'
  contracts: number
  priceC: number
  costUsd: number
  feeUsd: number
  // What the combo and the hedge return together, whichever way the leg goes,
  // less what the combo cost.
  lockedUsd: number
}

export interface OpenCombo {
  contract: string
  title: string
  contracts: number
  costUsd: number | null
  legs: OpenComboLeg[]
  status: 'alive' | 'lost' | 'won'
  // The open legs' Kalshi mids multiplied, in cents: what one contract is
  // about worth now, before any link between the legs.
  worthC: number | null
  lock: LockIn | null
  // Why there is no lock in, in plain words.
  lockWhy: string | null
}

const r2 = (x: number): number => Math.round(x * 100) / 100
// Kalshi's taker fee on a buy, rounded up to the cent.
export const buyFeeUsd = (priceC: number, contracts: number): number => Math.ceil(0.07 * contracts * (priceC / 100) * (1 - priceC / 100) * 100) / 100

// The combo as it stands from its legs.
export function comboStatus(legs: OpenComboLeg[]): OpenCombo['status'] {
  if (legs.some((l) => l.state === 'lost')) return 'lost'
  if (legs.every((l) => l.state === 'won')) return 'won'
  return 'alive'
}

export function worthNowC(legs: OpenComboLeg[]): number | null {
  if (comboStatus(legs) !== 'alive') return comboStatus(legs) === 'won' ? 100 : 0
  let p = 1
  for (const l of legs.filter((x) => x.state === 'open')) {
    if (l.bidC === null || l.askC === null) return null
    p *= (l.bidC + l.askC) / 200
  }
  return r2(p * 100)
}

// With one leg left, buy as many of its other side as the combo holds: the
// combo pays $1 a contract if the leg hits, the hedge $1 a contract if it
// misses, so the two together return the same either way.
export function lockIn(contracts: number, costUsd: number | null, legs: OpenComboLeg[]): { lock: LockIn | null; why: string | null } {
  if (comboStatus(legs) === 'lost') return { lock: null, why: 'a leg has already missed' }
  if (comboStatus(legs) === 'won') return { lock: null, why: 'every leg is in' }
  const open = legs.filter((l) => l.state === 'open')
  if (open.length > 1) return { lock: null, why: `${open.length} legs still to play; a lock in needs one left` }
  const last = open[0]!
  if (last.hedgeAskC === null) return { lock: null, why: `nobody is offering the other side of ${last.title} right now` }
  const n = Math.floor(contracts)
  const costUsdH = r2((n * last.hedgeAskC) / 100)
  const feeUsd = buyFeeUsd(last.hedgeAskC, n)
  const lockedUsd = r2(n - costUsdH - feeUsd - (costUsd ?? 0))
  return { lock: { contract: last.contract, side: last.side === 'yes' ? 'no' : 'yes', contracts: n, priceC: last.hedgeAskC, costUsd: costUsdH, feeUsd, lockedUsd }, why: null }
}

// A Kalshi combo market's legs (mve_selected_legs on the market).
export function comboLegsOf(market: unknown): { contract: string; side: 'yes' | 'no' }[] {
  const m = market as any
  const legs = Array.isArray(m?.mve_selected_legs) ? m.mve_selected_legs : []
  return legs.flatMap((l: any) => {
    const side = String(l?.side ?? '').toLowerCase()
    return l?.market_ticker && (side === 'yes' || side === 'no') ? [{ contract: String(l.market_ticker), side: side as 'yes' | 'no' }] : []
  })
}

// One leg's state from its market: settled to its side, settled against, or
// still to play.
export function legState(market: unknown, side: 'yes' | 'no'): LegState {
  const m = market as any
  const st = String(m?.status ?? '').toLowerCase()
  const result = String(m?.result ?? '').toLowerCase()
  if (['settled', 'finalized', 'determined'].includes(st) && (result === 'yes' || result === 'no')) return result === side ? 'won' : 'lost'
  return 'open'
}

export const isComboContract = (ticker: string): boolean => /^KXMVE/i.test(ticker)
