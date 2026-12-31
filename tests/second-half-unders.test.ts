import { describe, expect, it } from 'vitest'
import { evaluate, type GateContext } from '../src/main/rules/gates'
import { playerStatBought } from '../src/main/bots/supervisor'
import { DEFAULT_ACCOUNT } from '../src/shared/ruleset'
import { secondHalfUnders } from '../src/shared/testbots'
import { botProblems } from '../src/shared/validate'
import { onApiNumber } from '../src/shared/honest'
import type { Signal } from '../src/shared/signal'

const NOW = 1_800_000_000_000
const ctx = (over: Partial<GateContext> = {}): GateContext => ({ now: NOW, venues: { paper: { balanceUsd: 1000, equityUsd: 1000 }, kalshi: { balanceUsd: 200, equityUsd: 200 } }, keyed: ['kalshi'], openMarketKeys: new Set(), gamePositions: [], gameExposureUsd: 0, accountOpenExposureUsd: 0, botDailyPnlUsd: 0, accountDailyPnlUsd: 0, botTradesToday: 0, ...over })

// Made up: an in game prop at line 5.5, our chance on the side ourP, Kalshi
// asking askC with the bid bidC, priced by c2 build `build`.
const prop = (o: { stat?: 'PTS' | 'REB' | 'AST' | '3PT'; over?: boolean; ourP?: number; askC?: number; bidC?: number; period?: number; left?: number; build?: string | null; line?: number } = {}): Signal => {
  const { stat = 'PTS', over = false, ourP = 0.7, askC = 65, bidC = 61, period = 3, left = 1500, build = 'v16', line = 6 } = o
  const contract = `KXNBA${stat}-99JAN01AAABBB-AAAPLAYER1-${line}`
  return {
    key: `nba:g1:PROP:${contract}`, sport: 'NBA', lane: 'PROP', phase: 'live', gameId: 'g1', title: `AAA @ BBB Player One ${over ? 'over' : 'under'} ${line - 0.5}`,
    signalType: over ? 'BUY_OVER' : 'BUY_UNDER', explicitSide: over ? 'yes' : 'no', ourP, marketP: askC / 100, edgePp: ourP * 100 - askC, label: 'PRICE_GAP', kelly: null, trigger: false, measured: false,
    clock: { period, secondsRemaining: left, overtime: false },
    quotes: [{ venue: 'kalshi', contract, side: over ? 'yes' : 'no', ask: askC / 100, bid: bidC / 100, askSize: 40, priceAgeS: 1 }],
    prop: { line: line - 0.5, soFar: 2, over, teamLead: 4, rank: 3, liveModel: 'c2', pricedAt: NOW - 20_000, statsAt: NOW - 10_000, build },
    why: null, receivedAt: NOW
  }
}
const run = (s: Signal, c = ctx(), b = secondHalfUnders()) => evaluate(onApiNumber(s), b, DEFAULT_ACCOUNT, c)

describe('the second half unders paper test (2026-12-24)', () => {
  it('is a paper bot the Bots screen can save as it is', () => {
    const b = secondHalfUnders()
    expect(b.mode).toBe('paper')
    expect(botProblems(b)).toEqual([])
  })

  it('buys 10 contracts of an under 3+ points under our chance in the 3rd quarter, on c2 v16', () => {
    const d = run(prop({ ourP: 0.68, askC: 65 }))
    expect(d).toMatchObject({ kind: 'trade', side: 'no', contracts: 10, limitPriceC: 65 })
    if (d.kind === 'trade') expect(d.book?.askSize).toBe(40)
    expect(run(prop({ stat: '3PT', ourP: 0.68, askC: 65 })).kind).toBe('trade')
  })

  it('refuses a gap under 3 points, before the fee', () => {
    expect(run(prop({ ourP: 0.679, askC: 65 })).kind).toBe('skip')
  })

  it('refuses overs and stats it cannot read', () => {
    expect(run(prop({ over: true }))).toMatchObject({ kind: 'skip', gate: 'prop_side_off' })
  })

  it('trades from the start of the 3rd quarter to 3:00 left in the 4th, never overtime', () => {
    expect(run(prop({ period: 2, left: 1500 }))).toMatchObject({ kind: 'skip', gate: 'quarter_not_enabled' })
    expect(run(prop({ period: 3, left: 1440 })).kind).toBe('trade')
    expect(run(prop({ period: 4, left: 181 })).kind).toBe('trade')
    expect(run(prop({ period: 4, left: 180 }))).toMatchObject({ kind: 'skip', gate: 'final_seconds' })
  })

  it('takes c2 build v16 only, and says what it saw', () => {
    expect(run(prop({ build: 'v14' }))).toMatchObject({ kind: 'skip', gate: 'c2_build', detail: expect.stringContaining('v14') })
    expect(run(prop({ build: null }))).toMatchObject({ kind: 'skip', gate: 'c2_build' })
    expect(run(prop({ build: 'V16' })).kind).toBe('trade')
  })

  it('refuses a chance over 75 seconds old', () => {
    const s = prop()
    s.prop!.pricedAt = NOW - 76_000
    expect(run(s)).toMatchObject({ kind: 'skip', gate: 'stale_numbers' })
  })

  it('holds the book to 6c wide and its middle to 5 to 95c', () => {
    expect(run(prop({ askC: 65, bidC: 59, ourP: 0.7 })).kind).toBe('trade')
    expect(run(prop({ askC: 65, bidC: 58, ourP: 0.7 }))).toMatchObject({ kind: 'skip', gate: 'no_venue', detail: expect.stringContaining('wide') })
    expect(run(prop({ askC: 6, bidC: 2, ourP: 0.2 }))).toMatchObject({ kind: 'skip', gate: 'no_venue', detail: expect.stringContaining('middle') })
    expect(run(prop({ askC: 97, bidC: 95, ourP: 1 }))).toMatchObject({ kind: 'skip', gate: 'no_venue', detail: expect.stringContaining('middle') })
  })

  it('takes one entry per player and stat a game', () => {
    expect(run(prop(), ctx({ playerStatEntered: 'KXNBAPTS-99JAN01AAABBB-AAAPLAYER1-8' }))).toMatchObject({ kind: 'skip', gate: 'player_stat_entered' })
    const s = prop({ line: 6 })
    expect(playerStatBought(s, ['KXNBAPTS-99JAN01AAABBB-AAAPLAYER1-8'])).toBe('KXNBAPTS-99JAN01AAABBB-AAAPLAYER1-8')
    expect(playerStatBought(s, ['KXNBAREB-99JAN01AAABBB-AAAPLAYER1-8', 'KXNBAPTS-99JAN01AAABBB-BBBPLAYER2-8'])).toBeNull()
  })

  it('has no game cap on paper, while a live bot keeps its own', () => {
    expect(run(prop(), ctx({ gameExposureUsd: 5000 })).kind).toBe('trade')
    const live = secondHalfUnders(); live.mode = 'live'
    expect(evaluate(onApiNumber(prop()), live, DEFAULT_ACCOUNT, ctx({ gameExposureUsd: 5000, venues: { kalshi: { balanceUsd: 2000, equityUsd: 2000 } } }))).toMatchObject({ kind: 'skip', gate: 'game_cap' })
  })

  it('a fixed size never slips past the Novig cap on a live bot', () => {
    const b = secondHalfUnders(); b.mode = 'live'; b.market.venues = ['novig']
    const s = onApiNumber(prop())
    s.quotes = [{ ...s.quotes[0]!, venue: 'novig' }]
    const account = { ...DEFAULT_ACCOUNT, novigMaxOpenUsd: 25 }
    const d = evaluate(s, b, account, ctx({ keyed: ['novig'], novigOpenUsd: 22, venues: { novig: { balanceUsd: 500, equityUsd: 500 } } }))
    expect(d.kind).toBe('skip')
  })
})
