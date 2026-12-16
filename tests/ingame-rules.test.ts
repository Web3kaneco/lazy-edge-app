import { describe, expect, it } from 'vitest'
import { evaluate, type GateContext } from '../src/main/rules/gates'
import { DEFAULT_ACCOUNT, defaultBot } from '../src/shared/ruleset'
import { followExitDue, newExit } from '../src/shared/exits'
import type { Signal } from '../src/shared/signal'

const ctx = (): GateContext => ({ now: 0, venues: { paper: { balanceUsd: 1000, equityUsd: 1000 }, kalshi: { balanceUsd: 200, equityUsd: 200 } }, keyed: ['kalshi'], openMarketKeys: new Set(), gamePositions: [], gameExposureUsd: 0, accountOpenExposureUsd: 0, botDailyPnlUsd: 0, accountDailyPnlUsd: 0, botTradesToday: 0 })

// Made up: an in game spread our number has at ourP, Kalshi asking askC, in the given period.
const spread = (ourP: number, askC: number, period: number): Signal => ({
  key: 'nba:g1:SPREAD:KXNBASPREAD-99JAN01AAABBB-BBB5:yes', sport: 'NBA', lane: 'SPREAD', phase: 'live', gameId: 'g1', title: 'AAA @ BBB BBB by over 4.5',
  signalType: 'BUY', explicitSide: 'yes', ourP, marketP: askC / 100, edgePp: ourP * 100 - askC, label: 'PRICE_GAP', kelly: null, trigger: false, measured: false,
  clock: { period, secondsRemaining: 2400, overtime: false }, quotes: [{ venue: 'kalshi', contract: 'KXNBASPREAD-99JAN01AAABBB-BBB5', side: 'yes', ask: askC / 100, askSize: 100, priceAgeS: 1 }],
  why: null, receivedAt: 0
})
const bot = () => {
  const b = defaultBot('b', 'Sides'); b.enabled = true; b.market.sports = ['NBA']; b.market.lanes = ['SPREAD']; b.market.phase = 'live'
  b.market.quarters = ['Q1', 'Q2', 'Q3', 'Q4']; b.entry.priceBandC = [10, 92]; b.entry.minEdgePp = 3; b.entry.maxEdgePp = null
  return b
}

describe('the Q1 big gap block (2026-12-12)', () => {
  it('skips a Q1 side entry 8+ points over the market, on any bot', () => {
    expect(evaluate(spread(0.62, 50, 1), bot(), DEFAULT_ACCOUNT, ctx())).toMatchObject({ kind: 'skip', gate: 'q1_big_gap' })
  })
  it('still takes a smaller Q1 gap, and the same gap in Q3', () => {
    expect(evaluate(spread(0.56, 50, 1), bot(), DEFAULT_ACCOUNT, ctx()).kind).not.toBe('skip')
    expect(evaluate(spread(0.62, 50, 3), bot(), DEFAULT_ACCOUNT, ctx()).kind).not.toBe('skip')
  })
})

describe('the follow our number exit (2026-12-12)', () => {
  it('sells at any bid once our number falls to the market, holds before', () => {
    const e = newExit('follow', 55, 10)
    expect(e.targetC).toBe(1)
    expect(followExitDue(e, 0.6, 0.55)).toBe(false)
    expect(followExitDue(e, 0.55, 0.55)).toBe(true)
    expect(followExitDue(e, 0.5, 0.56)).toBe(true)
    expect(followExitDue(e, null, 0.5)).toBe(false)
    expect(followExitDue(newExit('time', 55, 10), 0.4, 0.6)).toBe(false)
  })
})

import { nbaRunSignals } from '../src/main/data/normalize'
import { runExitDue } from '../src/shared/exits'

describe('comeback runs (2026-12-12)', () => {
  // Made up: BBB at home down 6 in Q3, gets back within 3 from here 62% of the time.
  const row = {
    game_id: 'g9', home_team: 'BBB', away_team: 'AAA', period: 3, clock: '5:32', home_score: 74, away_score: 80,
    trade_signal: 'HOLD', our_prob: 0.36, edge_score: 0.02, kalshi_implied: 0.3, momentum_state: 'BLEED_OUT', edge_velocity: 0.01,
    signal_stale: false, signal_age_s: 5, kalshi_home_ticker: 'KXNBAGAME-99JAN01AAABBB-BBB', kalshi_away_ticker: 'KXNBAGAME-99JAN01AAABBB-AAA',
    comeback_trailing_team: 'BBB', comeback_deficit: 6, comeback_win_prob: 0.27, comeback_cover_prob: 0.62, comeback_bucket: 'Q3_LATE', comeback_tier: 'BLEND'
  }
  const runBot = (runPts: number | null = null) => {
    const b = bot(); b.market.lanes = ['MONEYLINE']; b.market.quarters = ['Q3', 'Q4']; b.entry.minEdgePp = 1; b.entry.priceBandC = [20, 45]
    b.entry.run = { minDown: 5, maxDown: 7, minCoverPct: 50, runPts }
    return b
  }
  const sig = (over: Record<string, unknown> = {}) => {
    const s = nbaRunSignals([{ ...row, ...over }], 0).signals[0]!
    s.quotes[0]!.ask = 0.31; s.quotes[0]!.askSize = 100; s.quotes[0]!.priceAgeS = 0
    return s
  }

  it('gives one run play, the trailing team, marked for run bots only', () => {
    const s = sig()
    expect(s).toMatchObject({ key: 'nba:g9:MONEYLINE:home:run', runOnly: true, ourP: 0.36, marketP: 0.3, team: { lead: -6 } })
    expect(s.comeback).toMatchObject({ coverP: 0.62, tier: 'BLEND' })
    expect(s.quotes[0]!.contract).toBe('KXNBAGAME-99JAN01AAABBB-BBB')
    expect(nbaRunSignals([{ ...row, comeback_cover_prob: null }], 0).signals).toHaveLength(0)
  })

  it('a run bot buys inside its deficit and chance; an ordinary bot never sees it', () => {
    expect(evaluate(sig(), runBot(), DEFAULT_ACCOUNT, ctx()).kind).toBe('trade')
    const plain = bot(); plain.market.lanes = ['MONEYLINE']
    expect(evaluate(sig(), plain, DEFAULT_ACCOUNT, ctx())).toMatchObject({ kind: 'skip', gate: 'run_only' })
    expect(evaluate(sig({ away_score: 84, comeback_deficit: 10 }), runBot(), DEFAULT_ACCOUNT, ctx())).toMatchObject({ kind: 'skip', gate: 'run_deficit' })
    expect(evaluate(sig({ comeback_cover_prob: 0.4 }), runBot(), DEFAULT_ACCOUNT, ctx())).toMatchObject({ kind: 'skip', gate: 'run_cover' })
  })

  it('with points cut set, waits for the run to start', () => {
    const s = sig(); s.runPts = 2
    expect(evaluate(s, runBot(4), DEFAULT_ACCOUNT, ctx())).toMatchObject({ kind: 'skip', gate: 'run_not_on' })
    s.runPts = 5
    expect(evaluate(s, runBot(4), DEFAULT_ACCOUNT, ctx()).kind).toBe('trade')
  })

  it('the run exit sells back within 3 or 5 further behind, else holds', () => {
    const e = { ...newExit('run', 31, 12), run: { home: true, down: 6, within: 3, stop: 5 } }
    expect(runExitDue(e, -5).due).toBe(false)
    expect(runExitDue(e, -3).due).toBe(true)
    expect(runExitDue(e, 2).due).toBe(true)
    expect(runExitDue(e, -11).due).toBe(true)
    expect(runExitDue(e, null).due).toBe(false)
    expect(runExitDue({ ...e, run: { home: false, down: 6, within: 3, stop: 5 } }, 3).due).toBe(true)
  })
})
