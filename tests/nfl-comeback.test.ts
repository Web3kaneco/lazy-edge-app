import { describe, expect, it } from 'vitest'
import { DEFAULT_ACCOUNT, defaultBot } from '@shared/ruleset'
import { BotSettings } from '@shared/schema'
import { nflComebacks } from '../src/main/data/normalize'
import { evaluate, type GateContext } from '../src/main/rules/gates'

// The NE @ KC spot on 2026-12-21: KC up 20 to 16, 1:49 left, NE at 1 to 2c on
// Kalshi, a public win chance at about 4 to 9%. The row is /v1/nfl/live's shape (the API's
// b2b_routes.get_nfl_live and nfl_live_edges).
const NOW = Date.UTC(2026, 11, 22, 4, 4, 0)
const MAPS = { '2026_15_NE_KC': { kalshi_moneyline_home: 'KXNFLGAME-99JAN01NEKC-KC', kalshi_moneyline_away: 'KXNFLGAME-99JAN01NEKC-NE' } }
const row = (over: Record<string, unknown> = {}, live: Record<string, unknown> = {}) => ({
  game_id: '2026_15_NE_KC', home_team: 'KC', away_team: 'NE', status: 'IN_PROGRESS',
  home_score: 20, away_score: 16, quarter: 4, clock: '1:49', game_seconds_remaining: 109,
  model_source: 'live', ...over,
  live: { win_prob_home: 0.93, mkt_ml_home: 0.98, comeback_prob: 0.06, ...live }
})

describe('NFL comebacks from /v1/nfl/live', () => {
  it("gives the trailing team's moneyline, with the score and the clock", () => {
    const { signals } = nflComebacks([row()], NOW, MAPS)
    expect(signals).toHaveLength(1)
    const s = signals[0]!
    expect(s).toMatchObject({ key: 'nfl:2026_15_NE_KC:comeback:MONEYLINE:AWAY', label: 'COMEBACK', explicitSide: 'yes', team: { lead: -4 }, clock: { period: 4, secondsRemaining: 109, overtime: false } })
    expect(s.ourP).toBeCloseTo(0.07)
    expect(s.marketP).toBeCloseTo(0.02)
    expect(s.edgePp).toBeCloseTo(5)
    expect(s.quotes[0]).toMatchObject({ venue: 'kalshi', contract: 'KXNFLGAME-99JAN01NEKC-NE', side: 'yes', ask: null })
  })

  it('gives nothing for a tie, a game with no live number or no ticker, and the home team when it trails', () => {
    expect(nflComebacks([row({ away_score: 20 })], NOW, MAPS).signals).toHaveLength(0)
    expect(nflComebacks([row({ model_source: 'pregame_only' })], NOW, MAPS).signals).toHaveLength(0)
    expect(nflComebacks([row()], NOW, {}).signals).toHaveLength(0)
    const [h] = nflComebacks([row({ home_score: 13, away_score: 20 }, { win_prob_home: 0.1, mkt_ml_home: 6 })], NOW, MAPS).signals
    expect(h).toMatchObject({ signalType: 'BUY_HOME', team: { lead: -7 } })
    expect(h!.marketP).toBeCloseTo(0.06)
  })
})

describe('a comeback bot', () => {
  const bot = (): BotSettings => {
    const b = defaultBot('c1', 'comeback')
    b.enabled = true
    b.market.sports = ['NFL']; b.market.lanes = ['MONEYLINE']; b.market.phase = 'live'; b.market.quarters = ['Q4']
    b.market.labels = ['COMEBACK']; b.market.venues = ['kalshi']
    b.entry.priceBandC = [1, 10]; b.entry.minEdgePp = 3; b.entry.maxEdgePp = null; b.entry.minChancePct = { pregame: 0, Q1: 0, Q2: 0, Q3: 0, Q4: 0 }
    b.entry.maxTrailing = { Q1: null, Q2: null, Q3: null, Q4: 8 }
    b.guards.noEntryFinalS = 15
    return b
  }
  const ctx = (): GateContext => ({
    now: NOW, venues: { paper: { balanceUsd: 1000, equityUsd: 1000 }, kalshi: { balanceUsd: 200, equityUsd: 200 } }, keyed: ['kalshi'], openMarketKeys: new Set(), gamePositions: [],
    gameExposureUsd: 0, accountOpenExposureUsd: 0, botDailyPnlUsd: 0, accountDailyPnlUsd: 0, botTradesToday: 0
  })
  const priced = (over: Record<string, unknown> = {}, ask = 0.02) => {
    const s = nflComebacks([row(over)], NOW, MAPS).signals[0]!
    s.quotes[0] = { ...s.quotes[0]!, ask, askSize: 5000, priceAgeS: 5 }
    return s
  }

  it('buys one score down at 2c, and not two scores down or over 10c', () => {
    expect(evaluate(priced(), bot(), structuredClone(DEFAULT_ACCOUNT), ctx()).kind).toBe('trade')
    expect(evaluate(priced({ home_score: 27 }), bot(), structuredClone(DEFAULT_ACCOUNT), ctx())).toMatchObject({ gate: 'trailing' })
    expect(evaluate(priced({}, 0.12), bot(), structuredClone(DEFAULT_ACCOUNT), ctx()).kind).toBe('skip')
  })

  it('is never read by a bot without the label, and an NFL hot play is not held to a score', () => {
    const b = bot(); b.market.labels = ['PRICE_GAP']
    expect(evaluate(priced(), b, structuredClone(DEFAULT_ACCOUNT), ctx())).toMatchObject({ gate: 'label_not_enabled' })
    const hot = { ...priced(), label: 'PRICE_GAP', team: undefined }
    expect(evaluate(hot, b, structuredClone(DEFAULT_ACCOUNT), ctx()).kind).not.toBe('skip_score')
    expect(evaluate(hot, b, structuredClone(DEFAULT_ACCOUNT), ctx())).not.toMatchObject({ gate: 'score_unknown' })
  })
})
