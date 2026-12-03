// Ported from the Lazy Edge server engine's EV maths. Pure arithmetic, unit tested
// rather than believed. EV = p - c - fee(c) for a contract held to settlement.
import { FEES } from '@shared/ruleset'
import type { VenueId } from '@shared/schema'

const clamp01 = (x: number): number => Math.min(Math.max(x, 0), 1)

export function kalshiFee(price: number, count = 1, isTaker = true, makerRate: number = FEES.kalshiMakerRate): number {
  const p = clamp01(price)
  const base = FEES.kalshiTakerCoef * count * p * (1 - p)
  return isTaker ? base : base * makerRate
}

// Novig charges takers c × P × (1 − P) (docs.novig.com/api/concepts/fees),
// with c read from each market; props are not in its published table, so a
// quote without a read rate is charged the live game line rate, the higher one.
export const NOVIG_DEFAULT_FEE = 0.06

export function venueFee(venue: VenueId, price: number, count = 1, rate?: number | null): number {
  if (venue === 'kalshi') return kalshiFee(price, count)
  if (venue === 'polymarket') return (rate ?? FEES.polymarketFeeRate) * count * Math.min(price, 1 - price)
  if (venue === 'novig') return (rate ?? NOVIG_DEFAULT_FEE) * count * clamp01(price) * (1 - clamp01(price))
  // Paper charges what Kalshi would, so a paper record is not flattered.
  return kalshiFee(price, count)
}

// What one order is actually charged. Kalshi charges 0.07 × C × P × (1 − P)
// to the hundredth of a cent, not rounded up to the cent: checked against 609
// real fills on 2 December 2026. Novig rounds up to the millicent. Rounding
// up to $0.0001 covers both. EV stays per contract and unrounded.
export function orderFee(venue: VenueId, price: number, count: number): number {
  return Math.ceil(venueFee(venue, price, count) * 10_000 - 1e-6) / 10_000
}

export function netEv(pModel: number, cost: number, venue: VenueId = 'kalshi', feeRate?: number | null): number {
  const p = clamp01(pModel)
  const c = clamp01(cost)
  return p - c - venueFee(venue, c, 1, feeRate)
}

export const evCents = (pModel: number, cost: number, venue: VenueId = 'kalshi', feeRate?: number | null): number =>
  100 * netEv(pModel, cost, venue, feeRate)

export const breakevenProb = (cost: number, venue: VenueId = 'kalshi'): number =>
  Math.min(clamp01(cost) + venueFee(venue, clamp01(cost)), 1)
