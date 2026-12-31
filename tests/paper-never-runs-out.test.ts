import { describe, expect, it } from 'vitest'
import { evaluate, type GateContext } from '../src/main/rules/gates'
import { DEFAULT_ACCOUNT, defaultBot } from '../src/shared/ruleset'
import type { Signal } from '../src/shared/signal'

// 12-18: Pregame Props Data held $1,281 of the $1,000 paper balance open, and
// three other paper bots passed 183 plays for no bankroll.
const ctx = (paperUsd: number, kalshiUsd = 200): GateContext => ({ now: 0, venues: { paper: { balanceUsd: paperUsd, equityUsd: 1000 }, kalshi: { balanceUsd: kalshiUsd, equityUsd: kalshiUsd } }, keyed: ['kalshi'], openMarketKeys: new Set(), gamePositions: [], gameExposureUsd: 0, accountOpenExposureUsd: 0, botDailyPnlUsd: 0, accountDailyPnlUsd: 0, botTradesToday: 0 })

// Made up: a prop our number has at 68%, with Kalshi asking 56c.
const prop: Signal = {
  key: 'nba:g1:PROP:KXNBAAST-99JAN01AAABBB-M4', sport: 'NBA', lane: 'PROP', phase: 'live', gameId: 'g1', title: 'AAA @ BBB Player One over 3.5 assists',
  signalType: 'BUY_OVER', explicitSide: 'yes', ourP: 0.68, marketP: 0.56, edgePp: 12, label: 'PRICE_GAP', kelly: null, trigger: false, measured: false,
  clock: { period: 3, secondsRemaining: 1500, overtime: false }, quotes: [{ venue: 'kalshi', contract: 'KXNBAAST-99JAN01AAABBB-M4', side: 'yes', ask: 0.56, askSize: 100, priceAgeS: 2 }],
  why: null, receivedAt: 0
}
const bot = (live: boolean) => {
  const b = defaultBot('b', 'Props'); b.enabled = true; b.mode = live ? 'live' : 'paper'; b.market.sports = ['NBA']; b.market.lanes = ['PROP']
  b.entry.priceBandC = [25, 92]; b.entry.minEdgePp = 5
  return b
}

describe('paper never runs out', () => {
  it('a paper bot still trades when other paper bots hold the whole paper balance', () => {
    expect(evaluate(prop, bot(false), DEFAULT_ACCOUNT, ctx(-281))).toMatchObject({ kind: 'trade', venue: 'paper' })
    expect(evaluate(prop, bot(false), DEFAULT_ACCOUNT, ctx(0))).toMatchObject({ kind: 'trade', venue: 'paper' })
  })

  it('a live bot with no money on the venue still stops', () => {
    expect(evaluate(prop, bot(true), DEFAULT_ACCOUNT, ctx(1000, 0))).toMatchObject({ kind: 'skip', gate: 'no_venue', detail: 'kalshi:unfunded' })
  })

  it('a live bot is still held to what is on the venue', () => {
    const d = evaluate(prop, bot(true), DEFAULT_ACCOUNT, ctx(1000, 2))
    expect(d.kind).toBe('trade')
    expect(d.kind === 'trade' && d.costUsd).toBeLessThanOrEqual(2)
    // Paper is not held to its balance: the same play on paper stakes the flat amount.
    const p = evaluate(prop, bot(false), DEFAULT_ACCOUNT, ctx(2))
    expect(p.kind === 'trade' && p.costUsd).toBeGreaterThan(2)
  })
})
