import { describe, expect, it } from 'vitest'
import { nbaProps } from '../src/main/data/normalize'
import { evaluate, type GateContext } from '../src/main/rules/gates'
import { DEFAULT_ACCOUNT, defaultBot } from '../src/shared/ruleset'
import { playTags, type Signal } from '../src/shared/signal'

// The fields the backtests team asked for on 12-21 to join each prop trade to
// the row they served: athlete id, live model build, what priced the chance,
// and the bid beside the ask. Fake player and game.
const game = (player: Record<string, unknown>, g: Record<string, unknown> = {}) => [{
  game_id: '401909331', home_team: 'POR', away_team: 'DEN', period: 3, clock: '6:00', is_pregame: false, ...g,
  players: [{
    player_name: 'Sam Shooter', team: 'POR', availability: null, projection: 18, current_rebounds: 4,
    market_line: null, ast_market_line: null, '3pm_market_line': null,
    reb_market_line: 7.5, reb_likelihood_over: 0.3, reb_projected_final: 6.4, live_model: 'c2', ...player
  }]
}]

describe('trade by trade join fields (2026-12-21)', () => {
  it('reads the athlete id, the build and the chance source onto the play', () => {
    const s = nbaProps(game({ athlete_id: 4433134, c2_version: 'v14', reb_chance_source: 'sim_runs' }), 0).signals[0]!
    expect(s.prop).toMatchObject({ athleteId: '4433134', build: 'v14', chanceSource: 'sim_runs' })
    expect(playTags(s)).toMatchObject({ propAthleteId: '4433134', liveBuild: 'v14', propSource: 'sim_runs' })
  })

  it('takes the build from the game row when the player row has none', () => {
    const s = nbaProps(game({}, { c2_version: 'v14' }), 0).signals[0]!
    expect(playTags(s).liveBuild).toBe('v14')
  })

  it('leaves a field the feed does not send unset', () => {
    const t = playTags(nbaProps(game({}), 0).signals[0]!)
    expect(t.propAthleteId).toBeUndefined()
    expect(t.liveBuild).toBeUndefined()
    expect(t.propSource).toBeUndefined()
  })

  it('keeps the ask and the bid at the route on the decision', () => {
    const contract = 'KXNBAREB-99JAN01AAABBB-AAAPLAYER1-8'
    const play: Signal = {
      key: `nba:g1:PROP:${contract}`, sport: 'NBA', lane: 'PROP', phase: 'live', gameId: 'g1', title: 'AAA @ BBB Player One under 7.5 rebounds',
      signalType: 'BUY_UNDER', explicitSide: 'no', ourP: 0.7, marketP: 0.6, edgePp: 10, label: 'PRICE_GAP', kelly: null, trigger: false, measured: false,
      clock: { period: 3, secondsRemaining: 1500, overtime: false }, quotes: [{ venue: 'kalshi', contract, side: 'no', ask: 0.62, bid: 0.58, askSize: 100, priceAgeS: 0 }],
      prop: { line: 7.5, soFar: 4, over: false, teamLead: null, rank: 3, liveModel: 'c2', pricedAt: 0, statsAt: 0 }, why: null, receivedAt: 0
    }
    const b = defaultBot('b', 'Props'); b.enabled = true; b.mode = 'live'; b.market.sports = ['NBA']; b.market.lanes = ['PROP']; b.market.venues = ['kalshi']
    b.entry.priceBandC = [40, 92]; b.entry.minEdgePp = 3; b.entry.maxEdgePp = null; b.size.sizing = 'flat'; b.size.maxTradeUsd = 5
    const ctx: GateContext = { now: 0, venues: { kalshi: { balanceUsd: 200, equityUsd: 200 } }, keyed: ['kalshi'], openMarketKeys: new Set(), gamePositions: [], gameExposureUsd: 0, accountOpenExposureUsd: 0, botDailyPnlUsd: 0, accountDailyPnlUsd: 0, botTradesToday: 0 }
    const d = evaluate(play, b, DEFAULT_ACCOUNT, ctx)
    expect(d).toMatchObject({ kind: 'trade', book: { askC: 62, bidC: 58 } })
    expect((d as { audit: string[] }).audit.join(' ')).toContain('ask 62c bid 58c')
  })
})
