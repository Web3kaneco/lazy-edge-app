import { describe, expect, it } from 'vitest'
import { gameCodesFrom, gameLinePairs, kalshiMarketAsk, novigRate, pairCostC, propPairs, scanArbs, type ArbIO } from '../src/main/data/arbScan'

// Made up, in the shape of a real /v1/nba/novig row and Kalshi event markets.
const side = (ask: number | null, id: string, size = 300) => ({ ask, ask_size: size, outcome_id: id })
const game = (o: Record<string, unknown> = {}) => ({
  game_id: 'g1', home_team: 'HOM', away_team: 'AWY', in_play: false, novig_age_s: 2,
  fee: { pregame_coefficient: 0.03, live_coefficient: 0.06 },
  moneyline: { home: side(0.6, 'ml-home'), away: side(0.42, 'ml-away') },
  spreads: [{ home_line: 5.5, home: side(0.8, 'sp-home-p5.5'), away: side(0.22, 'sp-away-m5.5') }],
  totals: [{ line: 219.5, over: side(0.5, 'tot-over'), under: side(0.49, 'tot-under') }],
  ...o
})
const market = (ticker: string, yes: number | null, no: number | null, extra: Record<string, unknown> = {}) => ({
  ticker, status: 'active',
  yes_ask_dollars: yes === null ? '' : yes.toFixed(4), no_ask_dollars: no === null ? '' : no.toFixed(4),
  yes_ask_size_fp: '120.00', no_ask_size_fp: '80.00', ...extra
})

describe('arb maths', () => {
  it('adds both asks and both taker fees, in cents for a $1 payout', () => {
    // 47 + 49 + Kalshi 0.07×.47×.53 + Novig 0.03×.49×.51
    expect(pairCostC(0.47, 0.49, 0.03)).toBeCloseTo(96 + 1.7437 + 0.7497, 1)
    expect(pairCostC(0.5, 0.5, 0.06)).toBeCloseTo(100 + 1.75 + 1.5, 2)
  })

  it('charges the live rate in play, and the live rate when the row has none', () => {
    expect(novigRate({ pregame_coefficient: 0.03, live_coefficient: 0.06 }, false)).toBe(0.03)
    expect(novigRate({ pregame_coefficient: 0.03, live_coefficient: 0.06 }, true)).toBe(0.06)
    expect(novigRate(null, false)).toBe(0.06)
  })

  it('reads Kalshi asks in dollars or cents, and refuses 0 or 1', () => {
    expect(kalshiMarketAsk(market('T', 0.47, 0.55), 'yes')).toEqual({ ask: 0.47, size: 120 })
    expect(kalshiMarketAsk({ yes_ask: 47 }, 'yes')).toEqual({ ask: 0.47, size: null })
    expect(kalshiMarketAsk({ no_ask_dollars: '1.0000' }, 'no').ask).toBeNull()
  })
})

describe('pairs on game lines', () => {
  it('pairs each Kalshi side with the Novig outcome that pays when it loses', () => {
    const pairs = gameLinePairs('NBA', game(), [market('KXNBATOTAL-99FEB02AWYHOM-220', 0.47, 0.55)])
    expect(pairs).toHaveLength(2)
    const over = pairs.find((p) => p.kalshi.side === 'yes')!
    expect(over).toMatchObject({ lane: 'TOTAL', game: 'AWY@HOM', novig: { outcomeId: 'tot-under', ask: 0.49, feeRate: 0.03 }, contracts: 120 })
    expect(over.costC).toBeLessThan(100)
    expect(over.label).toBe('Kalshi over 219.5, Novig the other side')
    const under = pairs.find((p) => p.kalshi.side === 'no')!
    expect(under.novig.outcomeId).toBe('tot-over')
    expect(under.costC).toBeGreaterThan(100)
  })

  it('pairs a spread with the other team at the same line', () => {
    // AWY by over 5.5 on Kalshi loses exactly when HOM +5.5 wins on Novig.
    const [p] = gameLinePairs('NBA', game(), [market('KXNBASPREAD-99FEB02AWYHOM-AWY6', 0.2, null)])
    expect(p).toMatchObject({ kalshi: { side: 'yes' }, novig: { outcomeId: 'sp-home-p5.5' } })
  })

  it('never pairs an NFL moneyline yes, which a tie would leave losing on both', () => {
    const pairs = gameLinePairs('NFL', game(), [market('KXNFLGAME-99FEB02AWYHOM-HOM', 0.55, 0.47)])
    // Only Kalshi's no (paid on a tie) against Novig's HOM moneyline (pushed on a tie).
    expect(pairs.map((p) => [p.kalshi.side, p.novig.outcomeId])).toEqual([['no', 'ml-home']])
  })

  it('skips a settled market and a side with no ask', () => {
    expect(gameLinePairs('NBA', game(), [market('KXNBATOTAL-99FEB02AWYHOM-220', 0.47, 0.55, { status: 'settled' })])).toHaveLength(0)
    expect(gameLinePairs('NBA', game({ totals: [{ line: 219.5, over: side(null, 'tot-over'), under: side(0.49, 'tot-under') }] }), [market('KXNBATOTAL-99FEB02AWYHOM-220', 0.47, 0.55)])).toHaveLength(1)
  })
})

describe('pairs on NBA props', () => {
  const props = [{ game_id: 'g1', home_team: 'HOM', away_team: 'AWY', player: 'Cam Spender', stat: 'ast', line: 5.5, in_play: false, over: side(0.66, 'o1'), under: side(0.6, 'u1'), novig_age_s: 4 }]
  const rung = (who: string, floor: number, yes: number, no: number) => market(`KXNBAAST-99FEB02AWYHOM-${who.replace(/\W/g, '').toUpperCase()}-${floor + 0.5}`, yes, no, { floor_strike: floor, strike_type: 'greater', yes_sub_title: `${who}: ${floor + 0.5}+` })

  it('pairs Kalshi over with Novig under at the same player and line', () => {
    const pairs = propPairs('g1', '99FEB02AWYHOM', props, () => [rung('Cam Spender', 5.5, 0.35, 0.68), rung('Cam Spender', 6.5, 0.2, 0.82)])
    expect(pairs).toHaveLength(2)
    const p = pairs.find((x) => x.kalshi.side === 'yes')!
    // Pregame, and prop rows carry no fee: Novig's pregame prop rate.
    expect(p).toMatchObject({ lane: 'PROP', novig: { outcomeId: 'u1', ask: 0.6, feeRate: 0.03 } })
    expect(p.costC).toBeLessThan(100)
  })

  it('refuses two players behind one initial', () => {
    expect(propPairs('g1', '99FEB02AWYHOM', props, () => [rung('C. Spender', 5.5, 0.35, 0.68), rung('C Spender', 5.5, 0.3, 0.7)])).toHaveLength(0)
  })
})

describe('the scan', () => {
  it('reads the books again and only confirms a pair still under $1', async () => {
    const io: ArbIO = {
      novigGames: async (sport) => (sport === 'NBA' ? [game()] : []),
      novigProps: async () => [],
      eventMarkets: async (e) => (e.startsWith('KXNBATOTAL-') ? [market('KXNBATOTAL-99FEB02AWYHOM-220', 0.47, 0.55)] : e.startsWith('KXNBAGAME-') ? [market('KXNBAGAME-99FEB02AWYHOM-HOM', 0.61, 0.41)] : []),
      kalshiBook: async (t) => (t.includes('TOTAL') ? { ask: 0.47, askSize: 40 } : { ask: 0.62, askSize: 10 }),
      novigBook: async (id) => (id === 'tot-under' ? { ask: 0.49, askSize: 25, feeRate: 0.03 } : { ask: 0.42, askSize: 10, feeRate: 0.03 })
    }
    const scan = await scanArbs([{ sport: 'NBA', gameId: 'g1', code: '99FEB02AWYHOM' }], io)
    expect(scan.errors).toEqual([])
    const total = scan.candidates.find((c) => c.kalshi.ticker.includes('TOTAL'))!
    expect(total).toMatchObject({ confirmed: true, book: { contracts: 25 } })
    // The moneyline pairs cost over $1 on the feed (61 + 42, 41 + 60), so
    // they are never read again.
    expect(scan.candidates.every((c) => c.costC < 100)).toBe(true)
    expect(scan.closest[0]!.costC).toBe(total.costC)
  })

  it('stops reading Novig books for the scan once Novig says rate limit', async () => {
    let novigReads = 0
    const io: ArbIO = {
      novigGames: async () => [game()],
      novigProps: async () => [],
      eventMarkets: async (e) => (e.startsWith('KXNBATOTAL-') ? [market('KXNBATOTAL-99FEB02AWYHOM-220', 0.47, 0.55)] : e.startsWith('KXNBAGAME-') ? [market('KXNBAGAME-99FEB02AWYHOM-HOM', 0.4, 0.41)] : []),
      kalshiBook: async () => ({ ask: 0.4, askSize: 10 }),
      novigBook: async () => { novigReads++; throw new Error('HTTP 429 from api.novig.com: {"code":"RATE_LIMIT_EXCEEDED"}') }
    }
    const scan = await scanArbs([{ sport: 'NBA', gameId: 'g1', code: '99FEB02AWYHOM' }], io)
    expect(scan.rateLimited).toBe(true)
    expect(novigReads).toBe(1)
  })

  it('marks a pair the live book no longer shows as not confirmed', async () => {
    const io: ArbIO = {
      novigGames: async () => [game()],
      novigProps: async () => [],
      eventMarkets: async (e) => (e.startsWith('KXNBATOTAL-') ? [market('KXNBATOTAL-99FEB02AWYHOM-220', 0.47, 0.55)] : []),
      kalshiBook: async () => ({ ask: 0.52, askSize: 40 }),
      novigBook: async () => ({ ask: 0.49, askSize: 25, feeRate: 0.03 })
    }
    const scan = await scanArbs([{ sport: 'NBA', gameId: 'g1', code: '99FEB02AWYHOM' }], io)
    expect(scan.candidates).toHaveLength(1)
    expect(scan.candidates[0]).toMatchObject({ confirmed: false })
    expect(scan.candidates[0]!.book!.costC).toBeGreaterThan(100)
  })

  it('finds each game code from any Kalshi ticker of that game', () => {
    const q = (contract: string) => ({ venue: 'kalshi' as const, contract, side: 'yes' as const, ask: 0.5, askSize: 1, priceAgeS: 0 })
    expect(gameCodesFrom([
      { sport: 'NBA', gameId: 'g1', quotes: [q('KXNBAPTS-99FEB02AWYHOM-X-20')] },
      { sport: 'NBA', gameId: 'g1', quotes: [q('KXNBAGAME-99FEB02AWYHOM-HOM')] },
      { sport: 'NFL', gameId: '2026_13_A_B', quotes: [q('KXNFLGAME-99FEB07AB-B')] },
      { sport: 'MLB', gameId: 'm', quotes: [q('KXMLBGAME-99FEB02AB-B')] }
    ])).toEqual([{ sport: 'NBA', gameId: 'g1', code: '99FEB02AWYHOM' }, { sport: 'NFL', gameId: '2026_13_A_B', code: '99FEB07AB' }])
  })
})
