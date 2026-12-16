import { describe, expect, it } from 'vitest'
import { evaluate, type GateContext } from '../src/main/rules/gates'
import { kalshiQueue } from '../src/main/venues/kalshi'
import { DEFAULT_ACCOUNT, defaultBot } from '../src/shared/ruleset'
import type { Signal } from '../src/shared/signal'

// Made up: a pregame moneyline pick at ourP, Kalshi asking askC, starting in startInS.
const NOW = 1_000_000
const ctx = (over: Partial<GateContext> = {}): GateContext => ({ now: NOW, venues: { kalshi: { balanceUsd: 200, equityUsd: 200 } }, keyed: ['kalshi'], openMarketKeys: new Set(), gamePositions: [], gameExposureUsd: 0, accountOpenExposureUsd: 0, botDailyPnlUsd: 0, accountDailyPnlUsd: 0, botTradesToday: 0, ...over })
const pick = (ourP: number, askC: number, startInS = 240): Signal => ({
  key: 'nba:g1:MONEYLINE:home', sport: 'NBA', lane: 'MONEYLINE', phase: 'pregame', gameId: 'g1', title: 'AAA @ BBB BBB to win',
  signalType: 'BUY', explicitSide: 'yes', ourP, marketP: askC / 100, edgePp: ourP * 100 - askC, label: 'PRICE_GAP', kelly: null, trigger: false, measured: false,
  clock: null, startsAt: NOW + startInS * 1000, quotes: [{ venue: 'kalshi', contract: 'KXNBAGAME-99JAN01AAABBB-BBB', side: 'yes', ask: askC / 100, askSize: 100, bid: (askC - 1) / 100, priceAgeS: 1 }],
  why: null, receivedAt: 0
})
const bot = (orderType: 'take' | 'join' = 'join') => {
  const b = defaultBot('p', 'Pregame'); b.enabled = true; b.mode = 'live'; b.market.sports = ['NBA']; b.market.lanes = ['MONEYLINE']; b.market.phase = 'pregame'
  b.entry.basis = 'pick'; b.entry.priceBandC = [60, 70]; b.entry.maxEdgePp = 11; b.entry.pregameWindowMin = 5
  b.size.sizing = 'flat'; b.size.maxTradeUsd = 10
  b.entry.orderType = orderType; b.entry.bidRestS = 120; b.entry.joinC = 1
  return b
}

describe('bid under the ask first, then take (2026-12-12)', () => {
  it('bids a cent under an ask that passes and waits', () => {
    const d = evaluate(pick(0.66, 63), bot(), DEFAULT_ACCOUNT, ctx())
    expect(d).toMatchObject({ kind: 'trade', limitPriceC: 62, rest: true, autoCancelS: 120, join: { askC: 63 } })
  })
  it('takes the ask once its bid on the play has waited', () => {
    const d = evaluate(pick(0.66, 63), bot(), DEFAULT_ACCOUNT, ctx({ restedToday: 1, attemptsToday: 1, cancelledToday: 1 }))
    expect(d).toMatchObject({ kind: 'trade', limitPriceC: 63 })
    expect(d.kind === 'trade' && d.rest).toBeFalsy()
  })
  it('never waits past the start, and takes when the start is too close', () => {
    expect(evaluate(pick(0.66, 63, 90), bot(), DEFAULT_ACCOUNT, ctx())).toMatchObject({ kind: 'trade', limitPriceC: 62, autoCancelS: 90 })
    const late = evaluate(pick(0.66, 63, 20), bot(), DEFAULT_ACCOUNT, ctx())
    expect(late).toMatchObject({ kind: 'trade', limitPriceC: 63 })
    expect(late.kind === 'trade' && late.rest).toBeFalsy()
  })
  it('judges the max edge at the ask, so the bid cannot trip it', () => {
    // 11 points over the 63c ask passes; the 62c bid is 12 over and still goes.
    expect(evaluate(pick(0.74, 63), bot(), DEFAULT_ACCOUNT, ctx())).toMatchObject({ kind: 'trade', limitPriceC: 62 })
  })
  it('leaves a take bot as it was', () => {
    const d = evaluate(pick(0.66, 63), bot('take'), DEFAULT_ACCOUNT, ctx())
    expect(d).toMatchObject({ kind: 'trade', limitPriceC: 63 })
    expect(d.kind === 'trade' && d.join).toBeFalsy()
  })
})

describe('the queue a bid joins', () => {
  it('counts our side bids at the price or better', () => {
    const res = { orderbook_fp: { yes_dollars: [['0.6000', '500.00'], ['0.6200', '1200.00'], ['0.6300', '40.00']], no_dollars: [['0.3600', '90.00'], ['0.3700', '10.00']] } }
    expect(kalshiQueue(res, 'yes', 62)).toBe(1240)
    expect(kalshiQueue(res, 'no', 37)).toBe(10)
    expect(kalshiQueue({ orderbook: { yes: [[62, 300]] } }, 'yes', 62)).toBe(300)
  })
})
