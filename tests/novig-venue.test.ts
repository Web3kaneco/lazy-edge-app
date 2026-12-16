import { describe, expect, it } from 'vitest'
import { attachNovigQuotes } from '../src/main/data/nbanovig'
import { evaluate, type GateContext } from '../src/main/rules/gates'
import { evCents, venueFee } from '../src/main/rules/fees'
import { novigClientId, novigPrice, novigQuote, novigTotals } from '../src/main/venues/novigVenue'
import { DEFAULT_ACCOUNT, defaultBot, FEES } from '../src/shared/ruleset'
import { AccountSettings } from '../src/shared/schema'
import type { Signal } from '../src/shared/signal'
import { botVenues } from '../src/shared/venues'

// Made up, in the shape of a real /v1/nba/novig/props row from 2 December 2026.
const row = (o: Record<string, unknown> = {}) => ({
  game_id: 'g1', player: 'Ausar Thompson', stat: 'ast', line: 3.5, in_play: true,
  over: { bid: 0.69, ask: 0.72, ask_size: 470, outcome_id: 'out-over' },
  under: { bid: 0.28, ask: 0.31, ask_size: 94, outcome_id: 'out-under' },
  novig_age_s: 2, ...o
})

const prop = (over: boolean, kalshiAskC: number, ourP: number): Signal => ({
  key: 'nba:g1:PROP:KXNBAAST-99JAN01AAABBB-ATHOMPSON-4', sport: 'NBA', lane: 'PROP', phase: 'live', gameId: 'g1', title: 'Ausar Thompson 3.5 assists',
  signalType: over ? 'BUY_OVER' : 'BUY_UNDER', explicitSide: over ? 'yes' : 'no', ourP, marketP: kalshiAskC / 100, edgePp: ourP * 100 - kalshiAskC, label: 'PRICE_GAP', kelly: null, trigger: false, measured: false,
  clock: { period: 2, secondsRemaining: 1500, overtime: false },
  quotes: [{ venue: 'kalshi', contract: 'KXNBAAST-99JAN01AAABBB-ATHOMPSON-4', side: over ? 'yes' : 'no', ask: kalshiAskC / 100, askSize: 100, priceAgeS: 2 }],
  prop: { line: 3.5, soFar: null, over, teamLead: null, player: 'Ausar Thompson', stat: 'ast', liveModel: 'c2', pricedAt: 0, statsAt: 0 },
  why: null, receivedAt: 0
})

const ctx = (novigOpenUsd = 0): GateContext => ({
  now: 0, venues: { paper: { balanceUsd: 1000, equityUsd: 1000 }, kalshi: { balanceUsd: 200, equityUsd: 200 }, novig: { balanceUsd: 50, equityUsd: 50 } },
  keyed: ['kalshi', 'novig'], openMarketKeys: new Set(), gamePositions: [], gameExposureUsd: 0, accountOpenExposureUsd: 0, novigOpenUsd, botDailyPnlUsd: 0, accountDailyPnlUsd: 0, botTradesToday: 0
})

const bot = (venues: ('kalshi' | 'novig')[]) => {
  const b = defaultBot('b', 'Props'); b.enabled = true; b.mode = 'live'; b.market.sports = ['NBA']; b.market.lanes = ['PROP']; b.market.venues = venues
  b.entry.priceBandC = [10, 92]; b.entry.minEdgePp = 3; b.size.sizing = 'flat'; b.size.maxTradeUsd = 10; b.size.minTradeUsd = 1
  return b
}

describe('Novig as a venue', () => {
  it('is used only by a bot that ticks it, and never instead of Kalshi', () => {
    expect(botVenues({ market: { venues: [] } } as any, ['kalshi', 'novig'])).toEqual(['kalshi'])
    expect(botVenues({ market: { venues: ['kalshi'] } } as any, ['kalshi', 'novig'])).toEqual(['kalshi'])
    expect(botVenues({ market: { venues: ['kalshi', 'novig'] } } as any, ['kalshi', 'novig'])).toEqual(['kalshi', 'novig'])
    // Novig alone still keeps Kalshi for a prop Novig does not list.
    expect(botVenues({ market: { venues: ['novig'] } } as any, ['kalshi', 'novig'])).toEqual(['kalshi', 'novig'])
    // No Novig key: ticking it does nothing.
    expect(botVenues({ market: { venues: ['novig'] } } as any, ['kalshi'])).toEqual(['kalshi'])
  })

  it('charges c × P × (1 − P), the live rate when the market gave none', () => {
    expect(venueFee('novig', 0.5, 1, 0.03)).toBeCloseTo(0.0075, 6)
    expect(venueFee('novig', 0.5)).toBeCloseTo(0.015, 6)
    expect(venueFee('polymarket', 0.4)).toBe(FEES.polymarketFeeRate * 0.4) // unchanged default
    expect(evCents(0.8, 0.7, 'novig', 0.03)).toBeCloseTo(100 * (0.8 - 0.7 - 0.03 * 0.7 * 0.3), 6)
  })

  it('puts limits on Novig’s grid, rounding down so it never pays more', () => {
    expect(novigPrice(72)).toBe('0.720')
    expect(novigPrice(3)).toBe('0.030')
    expect(novigPrice(97)).toBe('0.970')
    expect(novigPrice(50)).toBe('0.500')
  })

  it('reads fills in engine units: 100 Novig contracts are one $1 contract', () => {
    // 250 contracts at 0.72 cost $1.80 with a $0.0151 fee.
    expect(novigTotals([{ qty: 200, cost: '1.44000', fee: '0.01210' }, { qty: 50, cost: '0.36000', fee: '0.00300' }])).toEqual({ contracts: 2.5, avgC: 72, feeUsd: 0.0151 })
    expect(novigTotals([])).toEqual({ contracts: 0, avgC: null, feeUsd: 0 })
  })

  it('reads the ask on an outcome as 1 minus the best bid on the other', () => {
    // Several orders at the best price add up, as in Novig's real book.
    const q = novigQuote({ orders: { 'out-over': [{ price: '0.690', qty: 9400 }], 'out-under': [{ price: '0.280', qty: 40000 }, { price: '0.280', qty: 7000 }, { price: '0.270', qty: 100 }] } }, 'out-over')
    expect(q).toMatchObject({ ask: 0.72, askSize: 470, bid: 0.69, priceAgeS: 0 })
    expect(novigQuote({ orders: { a: [], b: [] } }, 'a')).toMatchObject({ ask: null, bid: null })
    // A book without our outcome, or with more than two, gives no quote at all.
    expect(novigQuote({ orders: { x: [{ price: '0.4', qty: 100 }], y: [{ price: '0.5', qty: 100 }] } }, 'a')).toBeNull()
    expect(novigQuote({ orders: { a: [{ price: '0.4', qty: 100 }], y: [], z: [] } }, 'a')).toBeNull()
  })

  it('makes a stable UUID shaped client id from the order key', () => {
    const id = novigClientId('abc')
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(novigClientId('abc')).toBe(id)
  })

  it('adds Novig’s quote at exactly the same line, the over or the under outcome', () => {
    const over = prop(true, 75, 0.85), under = prop(false, 33, 0.45)
    const other = { ...prop(true, 60, 0.8), prop: { ...prop(true, 60, 0.8).prop!, line: 4.5 } }
    expect(attachNovigQuotes([over, under, other], [row()])).toBe(2)
    expect(over.quotes[1]).toEqual({ venue: 'novig', contract: 'out-over', side: 'yes', ask: 0.72, askSize: 470, bid: 0.69, priceAgeS: 2 })
    expect(under.quotes[1]).toMatchObject({ venue: 'novig', contract: 'out-under', side: 'no', ask: 0.31 })
    expect(other.quotes).toHaveLength(1)
    // Once only.
    expect(attachNovigQuotes([over], [row()])).toBe(0)
  })

  it('buys on Novig when it is cheaper after fees, and on Kalshi otherwise', () => {
    const s = prop(true, 75, 0.85); attachNovigQuotes([s], [row()])
    const d = evaluate(s, bot(['kalshi', 'novig']), DEFAULT_ACCOUNT, ctx())
    expect(d).toMatchObject({ kind: 'trade', venue: 'novig', contract: 'out-over', limitPriceC: 72 })
    const k = prop(true, 70, 0.85); attachNovigQuotes([k], [row()])
    expect(evaluate(k, bot(['kalshi', 'novig']), DEFAULT_ACCOUNT, ctx())).toMatchObject({ kind: 'trade', venue: 'kalshi' })
    // Not ticked: Kalshi, though Novig is cheaper.
    const n = prop(true, 75, 0.85); attachNovigQuotes([n], [row()])
    expect(evaluate(n, bot(['kalshi']), DEFAULT_ACCOUNT, ctx())).toMatchObject({ kind: 'trade', venue: 'kalshi' })
  })

  it('holds Novig to its cap: smaller to fit, then Kalshi once full', () => {
    const s = prop(true, 75, 0.85); attachNovigQuotes([s], [row()])
    const fit = evaluate(s, bot(['kalshi', 'novig']), DEFAULT_ACCOUNT, ctx(20))
    expect(fit).toMatchObject({ kind: 'trade', venue: 'novig' })
    expect((fit as { costUsd: number }).costUsd).toBeLessThanOrEqual(5)
    expect(evaluate(s, bot(['kalshi', 'novig']), DEFAULT_ACCOUNT, ctx(24.5))).toMatchObject({ kind: 'trade', venue: 'kalshi' })
  })

  it('an account file from before Novig loads with the $25 cap', () => {
    const old = { ...DEFAULT_ACCOUNT } as Record<string, unknown>
    delete old.novigMaxOpenUsd
    expect(AccountSettings.parse(old).novigMaxOpenUsd).toBe(25)
  })
})
