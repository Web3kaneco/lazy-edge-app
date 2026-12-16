import { describe, expect, it } from 'vitest'
import { mapNbaProps, nbaGameCodes, nbaPropEvents } from '../src/main/data/nbakalshi'
import { nbaProps } from '../src/main/data/normalize'
import { propSideOf } from '../src/main/rules/gates'
import { kalshiRungs } from '../src/shared/nflcombos'
import { PropSide } from '../src/shared/schema'
import { botSentence } from '../src/shared/sentence'
import { defaultBot } from '../src/shared/ruleset'

// Threes made (added to the API 2026-12-15): the feed names them with the 3pm_
// prefix and current_threes, and Kalshi lists them as KXNBA3PT, titled
// "Name: 3+" at a strike of 2.5. Fake players and a fake 2099 game.
const game = (player: Record<string, unknown>) => [{
  game_id: '401909331', home_team: 'POR', away_team: 'DEN', period: 3, clock: '6:00', is_pregame: false,
  players: [{
    player_name: 'Sam Shooter', team: 'POR', availability: null, projection: 18, current_threes: 2,
    market_line: null, reb_market_line: null, ast_market_line: null,
    '3pm_market_line': 2.5, '3pm_likelihood_over': 0.64, '3pm_sim_p_over': 0.55, '3pm_projected_final': 3.4,
    '3pm_venue': null, '3pm_market_id': null, '3pm_live_price': null, '3pm_live_edge_pp': null, ...player
  }]
}]
const EVENT = 'KXNBA3PT-99JAN27DENPOR'
const LADDER = [2, 3, 4, 5].map((n) => ({ ticker: `${EVENT}-PORSSHOOTER0-${n}`, yes_sub_title: `Sam Shooter: ${n}+`, floor_strike: n - 0.5, strike_type: 'greater' }))
const ML = [{ sport: 'NBA', gameId: '401909331', quotes: [{ venue: 'kalshi', contract: 'KXNBAGAME-99JAN27DENPOR-POR' }] }] as never

describe('threes made props', () => {
  it('reads the 3pm_ fields into a threes play', () => {
    const n = nbaProps(game({}), 0)
    expect(n.signals).toHaveLength(1)
    const s = n.signals[0]!
    expect(s.prop).toMatchObject({ stat: '3pm', line: 2.5, soFar: 2, over: true, mean: 3.4 })
    expect(s.title).toContain('Sam Shooter over 2.5 threes')
    expect(s.ourP).toBeCloseTo(0.64)
  })

  it("matches Kalshi's threes rung at the same line, over YES and under NO", () => {
    const n = nbaProps(game({}), 0)
    const codes = nbaGameCodes(ML)
    expect(nbaPropEvents(n, codes)).toEqual([EVENT])
    expect(mapNbaProps(n, codes, new Map([[EVENT, kalshiRungs(EVENT, LADDER)]]))).toBe(1)
    expect(n.signals[0]!.quotes[0]).toMatchObject({ contract: `${EVENT}-PORSSHOOTER0-3`, side: 'yes' })
    const under = nbaProps(game({ '3pm_likelihood_over': 0.3 }), 0)
    mapNbaProps(under, codes, new Map([[EVENT, kalshiRungs(EVENT, LADDER)]]))
    expect(under.signals[0]!.quotes[0]).toMatchObject({ contract: `${EVENT}-PORSSHOOTER0-3`, side: 'no' })
  })

  it('keeps an API given Kalshi contract and its live price', () => {
    const n = nbaProps(game({ '3pm_venue': 'kalshi', '3pm_market_id': `${EVENT}-PORSSHOOTER0-3`, '3pm_live_price': 0.55, '3pm_live_edge_pp': 9 }), 0)
    expect(n.signals[0]!.marketP).toBe(0.55)
    expect(n.signals[0]!.edgePp).toBe(9)
  })

  it('names the side 3PM so a bot can switch threes off', () => {
    const n = nbaProps(game({ '3pm_venue': 'kalshi', '3pm_market_id': `${EVENT}-PORSSHOOTER0-3` }), 0)
    expect(propSideOf(n.signals[0]!)).toBe('3PM over')
    expect(PropSide.options).toEqual(expect.arrayContaining(['3PM over', '3PM under']))
  })

  it('says threes in words in the bot sentence', () => {
    const b = defaultBot('t', 'Threes test')
    b.market.lanes = ['PROP']
    b.market.propSidesOff = ['3PM over', '3PM under']
    expect(botSentence(b)).toContain('never three overs and three unders')
  })
})

describe('threes in the bot sentence', () => {
  it('an NFL only bot does not list NBA prop sides', () => {
    const b = defaultBot('n', 'NFL props')
    b.market.sports = ['NFL']
    b.market.lanes = ['PROP']
    b.market.propSidesOff = ['3PM over', '3PM under']
    expect(botSentence(b)).not.toContain('three')
  })
})
