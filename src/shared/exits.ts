// Getting out before settlement (2026-11-16). A bot set to exit sells what it
// bought at entry + target cents: limit rests the sell on the book the moment
// the entry fills; mark watches the book and sells at the bid once the bid
// reaches the target. Whatever does not sell is held to settlement. Pure, so
// the engine and the tests read the same numbers.
//
// Paper exits are judged against the real book, never flattered: a resting
// limit sell fills only once the bid on our side reaches it, at its own price
// and as a maker; a mark sell fills at the bid, as a taker, and no more than
// the bid offers.
import { FEES } from './ruleset'

// Kalshi fills and sells fractions of a contract (2026-11-23: 0.5, 0.12, 0.1),
// to the hundredth. Nothing is held once less than a hundredth is left, which
// also absorbs float dust from subtracting fills.
export const nothingHeld = (contracts: number): boolean => !(contracts >= 0.01)
// A contract count as Kalshi's fixed point string: 9 -> "9.00", 0.5 -> "0.50".
export const countFp = (contracts: number): string => (Math.round(contracts * 100) / 100).toFixed(2)

export type ExitMode = 'limit' | 'mark' | 'time' | 'follow' | 'run'

export interface TicketExit {
  mode: ExitMode
  // The sell price on our side, in cents.
  targetC: number
  // waiting: nothing on the book yet. resting: a limit sell is on the book.
  // done: everything held was sold, or the rest settled. failed: the venue
  // refused the sell; the position is held to settlement.
  status: 'waiting' | 'resting' | 'done' | 'failed'
  orderId: string | null
  filledContracts: number
  avgC: number | null
  feeUsd: number
  error: string | null
  // What had already sold before the resting order went on the book, since
  // the venue reports each order's own totals.
  prior?: { contracts: number; avgC: number | null; feeUsd: number }
  // The client order id of a sell sent whose outcome is not yet known: written
  // before sending, so a timeout or a crash is looked up, never sent twice.
  pending?: { clientOrderId: string; timeInForce: 'gtc' | 'ioc'; sentAt?: number } | null
  // The kill switch cancelled the resting sell. Once the venue reports it
  // done, what it sold is kept and the rest waits to be placed again.
  killed?: boolean
  // Cashed out by hand: nothing more is sold on its own. What the cash out
  // could not sell is held to settlement.
  cashout?: boolean
  // A time exit: when it is due, the quarter it was bought in, and whether
  // that quarter's end makes it due sooner.
  dueAt?: number
  period?: number | null
  atQuarterEnd?: boolean
  // A run exit: the side held (home or away), its deficit when bought, and
  // the points that sell it.
  run?: { home: boolean; down: number; within: number; stop: number }
}

export interface CashOutResult {
  // Positions sold in full, in part, and left held, with why.
  sold: number
  partly: number
  kept: { title: string; why: string }[]
  contracts: number
  // Realised on what sold, after both fees.
  pnlUsd: number
  botsOff: number
}

// The exit once a resting order reports its own totals so far.
export function withOrderTotals(exit: TicketExit, order: { contracts: number; avgC: number | null; feeUsd: number | null }): TicketExit {
  const base = exit.prior ?? { contracts: 0, avgC: null, feeUsd: 0 }
  const n = base.contracts + order.contracts
  const avgC = n ? ((base.avgC ?? 0) * base.contracts + (order.avgC ?? exit.targetC) * order.contracts) / n : null
  return { ...exit, filledContracts: n, avgC: avgC === null ? null : Math.round(avgC * 100) / 100, feeUsd: Math.round((base.feeUsd + (order.feeUsd ?? 0)) * 10000) / 10000 }
}

export const exitTargetC = (entryC: number, targetC: number): number => Math.min(99, Math.round(entryC) + targetC)

export interface ExitTiming { now: number; afterMin: number; atQuarterEnd: boolean; period: number | null }

export function newExit(mode: ExitMode, entryC: number, targetC: number, timing?: ExitTiming): TicketExit {
  const base: TicketExit = { mode, targetC: exitTargetC(entryC, targetC), status: 'waiting', orderId: null, filledContracts: 0, avgC: null, feeUsd: 0, error: null }
  // Follow our number (2026-12-12): sells at whatever the bid is once our
  // chance falls to the market's, so any bid meets it.
  if (mode === 'follow') return { ...base, targetC: 1 }
  if (mode !== 'time') return base
  // A time exit sells at whatever the bid is once due, so any bid meets it.
  const t = timing ?? { now: Date.now(), afterMin: 15, atQuarterEnd: false, period: null }
  return { ...base, targetC: 1, dueAt: t.now + t.afterMin * 60_000, period: t.period, atQuarterEnd: t.atQuarterEnd }
}

// Whether a time exit should sell now: its minutes are up, or it was set to
// go at the end of its quarter and the clock reads a later period or no time
// left. An unreadable clock leaves only the minutes. Never due on any other mode.
export function timeExitDue(exit: TicketExit, now: number, clock: { period: number | null; secondsRemaining: number | null } | null): boolean {
  if (exit.mode !== 'time') return false
  if (exit.dueAt === undefined || now >= exit.dueAt) return true
  if (!exit.atQuarterEnd || exit.period === null || exit.period === undefined || !clock || clock.period === null) return false
  return clock.period > exit.period || (clock.period === exit.period && clock.secondsRemaining === 0)
}

// Whether a follow exit should sell now: our chance for the side held has
// fallen to the market's price or under it (2026-12-12). Over 19
// days of in game NBA this matched holding or beat it, Q3 spreads +4.5c a
// contract against +3.8c held, and it cuts a loser once the number turns.
// No reading of either keeps the position.
export function followExitDue(exit: TicketExit, ourP: number | null | undefined, marketP: number | null | undefined): boolean {
  if (exit.mode !== 'follow' || ourP == null || marketP == null) return false
  return ourP <= marketP
}

// Whether a run exit should sell now at whatever the bid is: the team held is
// back within its points, or has fallen its stop further behind. The home
// team's lead now, null when not known, keeps the position.
export function runExitDue(exit: TicketExit, homeLead: number | null | undefined): { due: boolean; why: string } {
  if (exit.mode !== 'run' || !exit.run || homeLead == null) return { due: false, why: '' }
  const down = exit.run.home ? -homeLead : homeLead
  if (down <= exit.run.within) return { due: true, why: down <= 0 ? `back level or ahead (${-down})` : `back within ${down}` }
  if (down >= exit.run.down + exit.run.stop) return { due: true, why: `down ${down}, ${down - exit.run.down} more than when bought` }
  return { due: false, why: '' }
}

// Kalshi's fee, rounded up per order; a maker pays a quarter of the taker fee.
export function exitFee(priceC: number, contracts: number, taker: boolean): number {
  const p = Math.min(Math.max(priceC / 100, 0), 1)
  const fee = FEES.kalshiTakerCoef * contracts * p * (1 - p) * (taker ? 1 : FEES.kalshiMakerRate)
  return Math.ceil(fee * 100 - 1e-9) / 100
}

// The bid on our side, read as the ask on the other side: someone selling the
// other side at 30c is buying ours at 70c.
export function bidFromOtherAsk(otherAsk: number | null, otherAskSize: number | null): { bidC: number; size: number } | null {
  if (otherAsk === null || !otherAskSize || otherAskSize < 1) return null
  return { bidC: Math.round((1 - otherAsk) * 100), size: Math.floor(otherAskSize) }
}

export interface ExitFill { contracts: number; priceC: number; feeUsd: number }

export function paperExitFill(exit: TicketExit, heldContracts: number, bid: { bidC: number; size: number } | null): ExitFill | null {
  if (!bid || heldContracts < 1 || bid.bidC < exit.targetC) return null
  const contracts = Math.min(heldContracts, bid.size)
  if (contracts < 1) return null
  const priceC = exit.mode === 'limit' ? exit.targetC : bid.bidC
  return { contracts, priceC, feeUsd: exitFee(priceC, contracts, exit.mode !== 'limit') }
}

// The exit after one more fill, averaging the price over everything sold.
export function addExitFill(exit: TicketExit, fill: ExitFill): TicketExit {
  const n = exit.filledContracts + fill.contracts
  const avgC = ((exit.avgC ?? 0) * exit.filledContracts + fill.priceC * fill.contracts) / n
  return { ...exit, filledContracts: n, avgC: Math.round(avgC * 100) / 100, feeUsd: Math.round((exit.feeUsd + fill.feeUsd) * 100) / 100 }
}

// A Kalshi market read as a fair price settlement: settled, the result
// `scalar`, and what one YES paid, 0 to 1. Null for yes, no or still open.
export function fairSettlement(m: Record<string, unknown> | undefined | null): number | null {
  if (!m) return null
  const st = String(m.status ?? '').toLowerCase()
  if (!['settled', 'finalized', 'determined'].includes(st) || String(m.result ?? '').toLowerCase() !== 'scalar') return null
  const v = m.settlement_value_dollars !== undefined ? Number(m.settlement_value_dollars) : Number(m.settlement_value) / 100
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : null
}

// A Kalshi market read as a settlement: 'yes' or 'no', a fair price for one
// YES, or null while it is still open.
export function marketSettlement(m: Record<string, unknown> | undefined | null): 'yes' | 'no' | number | null {
  if (!m) return null
  const st = String(m.status ?? '').toLowerCase()
  if (!['settled', 'finalized', 'determined'].includes(st)) return null
  const result = String(m.result ?? '').toLowerCase()
  return result === 'yes' || result === 'no' ? result : fairSettlement(m)
}

interface Position { filledContracts: number; avgFillC: number | null; feeUsd: number; side: 'yes' | 'no'; exit?: TicketExit | null }

// Profit and loss after every fee: what was sold at its exit price, and what
// was still held at settlement. Null while anything is still held and the
// market has not settled. A number is a fair price settlement: what one YES
// paid, 0 to 1 (Kalshi, 2026-12-10: a player who never takes the court has his
// prop settled at a fair price, and every combo with that leg at the product).
export function positionPnl(t: Position, settled: 'yes' | 'no' | number | null): number | null {
  // Kalshi fills fractions of a contract (0.5, 0.12), so any fill counts.
  if (t.avgFillC === null || !(t.filledContracts > 0)) return null
  const entry = t.avgFillC / 100
  const sold = Math.min(t.exit?.filledContracts ?? 0, t.filledContracts)
  const held = t.filledContracts - sold
  if (held > 0 && settled === null) return null
  const fromExit = sold * (((t.exit?.avgC ?? 0) / 100) - entry)
  const paid = typeof settled === 'number' ? (t.side === 'yes' ? settled : 1 - settled) : settled === t.side ? 1 : 0
  const fromSettle = held === 0 ? 0 : held * (paid - entry)
  return Math.round((fromExit + fromSettle - t.feeUsd - (t.exit?.feeUsd ?? 0)) * 100) / 100
}
