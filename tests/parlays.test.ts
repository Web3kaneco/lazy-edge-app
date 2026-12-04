import { describe, expect, it } from 'vitest'
import { quotePrice } from '../src/shared/combos'
import { buildParlays, fits, honestLegs, nbaPropLegs, nextLeg, nflBoardLegs, nflPriceBody, parlayOf, nbaComboRows, pairChance, pairProblem, pricedChance, rawLegs, recommend, ruleChance, rulesVerdict, trustedChance, usableLegs, type Parlay, type PickLeg } from '../src/shared/parlays'

const now = Date.parse('2099-02-03T18:00:00Z')
const later = now + 3 * 3600_000

const nfl = nflBoardLegs({ gameId: '2026_13_KC_LA', matchup: 'KC @ LA', startsAt: later }, [
  { lane: 'PROP', side: 'OVER', line: 224.5, our_p: 0.62, price_c: 52, player: 'Matt Stanford', stat: 'pass_yds', ticker: 'KXNFLPASSYDS-99FEB03KCLAR-LARMSTANFORD9-225' },
  { lane: 'PROP', side: 'UNDER', line: 89.5, our_p: 0.9658, price_c: 99, player: 'Tyler Highby', stat: 'rec_yds', ticker: 'KXNFLRECYDS-99FEB03KCLAR-LARTHIGHBY89-90' },
  { lane: 'SPREAD', side: 'HOME', line: -3.5, our_p: 0.55, price_c: 50, ticker: 'KXNFLSPREAD-99FEB03KCLAR-LAR3' }
])

const leg = (o: Partial<PickLeg> & { id: string }): PickLeg => ({
  sport: 'NBA', gameId: 'g', gameCode: 'G1', matchup: 'A @ B', startsAt: later, player: o.id, stat: 'pts', over: true, line: 10.5,
  contract: `KXNBAPTS-${o.gameCode ?? 'G1'}-${o.id}`, side: 'yes', rawP: o.ourP ?? 0.6, ourP: 0.6, honest: [], askC: 52, edgePp: 8, ...o
})

describe('the combo picker', () => {
  it('reads NFL prop rungs from a game board, the under as NO', () => {
    expect(nfl).toHaveLength(2)
    expect(nfl[0]).toMatchObject({ side: 'yes', gameCode: '99FEB03KCLAR', edgePp: 10, ourP: 0.62 })
    expect(nfl[1]).toMatchObject({ side: 'no', over: false })
  })

  it('reads NBA props on Kalshi, pregame only, on the side our chance favours', () => {
    const body = [
      { game_id: '1', away_team: 'WAS', home_team: 'MIA', tip_time: new Date(later).toISOString(), is_pregame: true, players: [
        { player_name: 'Bam Adeyemi', market_line: 19.5, pts_sim_p_over: 0.6, pts_live_price: 0.5, pts_venue: 'kalshi', pts_market_id: 'KXNBAPTS-99FEB03WASMIA-MIABADEYEMI13-20', reb_market_line: 9.5, reb_sim_p_over: 0.4, reb_market_price: 0.5, reb_venue: 'kalshi', reb_market_id: 'KXNBAREB-99FEB03WASMIA-MIABADEYEMI13-10' },
        { player_name: 'Out Guy', availability: 'OUT', market_line: 9.5, pts_sim_p_over: 0.9, pts_live_price: 0.5, pts_venue: 'kalshi', pts_market_id: 'X-Y-Z' }
      ] },
      { game_id: '2', tip_time: new Date(now - 60_000).toISOString(), players: [{ player_name: 'Late', market_line: 9.5, pts_sim_p_over: 0.9, pts_live_price: 0.5, pts_venue: 'kalshi', pts_market_id: 'A-B-C' }] }
    ]
    const legs = nbaPropLegs(body, now)
    expect(legs.map((l) => [l.player, l.stat, l.side, l.askC])).toEqual([['Bam Adeyemi', 'pts', 'yes', 50], ['Bam Adeyemi', 'reb', 'no', 50]])
    expect(legs[1]!.ourP).toBeCloseTo(0.6)
  })

  it('counts only the share of our gap the record says comes true', () => {
    // 15 points over a 50c ask: gaps of 10 to 20 came true 37% of the way.
    expect(trustedChance(0.65, 0.5)).toBeCloseTo(0.5 + 0.15 * 0.37)
    expect(trustedChance(0.57, 0.5)).toBeCloseTo(0.5 + 0.07 * 0.58)
    expect(trustedChance(0.52, 0.5)).toBeCloseTo(0.5)
  })

  it('keeps legs whose raw gap is 5 to 20 points, cut to the trusted chance, then the trader\'s record', () => {
    const legs = [leg({ id: 'small', rawP: 0.55, askC: 52 }), leg({ id: 'wide', rawP: 0.8, askC: 52 }), leg({ id: 'ok', rawP: 0.65, askC: 50 })]
    const [ok] = honestLegs(legs)
    expect(honestLegs(legs).map((l) => l.id)).toEqual(['ok'])
    expect(ok!.ourP).toBeCloseTo(0.5555)
    expect(ok!.edgePp).toBeCloseTo(5.55, 1)
    const cut = honestLegs(legs, () => ({ shift: -0.03, note: 'your record' }))[0]!
    expect(cut.ourP).toBeCloseTo(0.5255)
    expect(cut.honest).toContain('your record')
  })

  it('rules one leg the same way for the picker and the slips bot', () => {
    // Under 5 points: counts at the market, never above ours.
    const small = ruleChance(0.533, 54)
    expect('p' in small && small.p).toBeCloseTo(0.533)
    const close = ruleChance(0.57, 54)
    expect('p' in close && close.p).toBeCloseTo(0.54)
    // 5 to 20: the trusted share.
    const mid = ruleChance(0.65, 50)
    expect('p' in mid && mid.p).toBeCloseTo(0.5 + 0.15 * 0.37)
    // Over 20: refused as model error.
    expect('refuse' in ruleChance(0.85, 44)).toBe(true)
    // The trader's record lowers it further.
    const rec = ruleChance(0.57, 54, () => ({ shift: -0.02, note: 'record' }))
    expect('p' in rec && rec.p).toBeCloseTo(0.52)
  })

  it('reads Lazy Edge\'s NBA same game pairs and prices them with the lift, never above a leg', () => {
    const rows = nbaComboRows({ combos: [
      { game_id: '401910087', type: 'P_pr', lift: 1.3, why: 'points and rebounds', legs: [
        { ticker: 'KXNBAPTS-99FEB03CLECHI-CLEEMOBILE4-18', label: 'Evan Mobile: 18+ points', kalshi_ask: 0.5, ours: 0.55 },
        { ticker: 'KXNBAREB-99FEB03CLECHI-CLEEMOBILE4-9', label: 'Evan Mobile: 9+ rebounds', kalshi_ask: 48, ours: 0.52 }] },
      { lift: 1.2, legs: [{ ticker: 'X-Y-Z', ours: 0.5 }] }
    ] })
    expect(rows).toHaveLength(1)
    expect(rows[0]!.legs.map((l) => l.askC)).toEqual([50, 48])
    expect(pairChance(0.5, 0.5, 1.3)).toBeCloseTo(0.325)
    expect(pairChance(0.9, 0.9, 1.5)).toBe(0.9)
  })

  it('prices a correlated pair against what an informed maker would charge', () => {
    const legs = [leg({ id: 'a', ourP: 0.5, askC: 50 }), leg({ id: 'b', ourP: 0.5, askC: 50 })]
    const p = parlayOf(legs, 0.325)
    expect(p.lift).toBeCloseTo(1.3)
    expect(p.estimateC).toBeCloseTo(32.5)
    expect(p.edgePp).toBeLessThan(0)
  })

  it('recommends the best few across sources, no player twice, no long shots', () => {
    const mk = (id: string, players: string[], chance: number, edge: number): Parlay => ({ ...parlayOf(players.map((pl, i) => leg({ id: `${id}${i}`, player: pl, gameCode: `G${id}${i}` }))), id, chance, edgePp: edge })
    const out = recommend([mk('a', ['x', 'y'], 0.3, 6), mk('b', ['x', 'z'], 0.3, 5), mk('c', ['w', 'v'], 0.05, 9), mk('d', ['u', 't'], 0.3, 3), mk('e', ['s', 'r'], 0.3, 1)])
    expect(out.filter((p) => p.recommended).map((p) => p.id)).toEqual(['a', 'd'])
    expect(out).toHaveLength(5)
  })

  it('shows filtered out legs on the feed\'s own chance and says what our rules make of them', () => {
    const legs = rawLegs([leg({ id: 'a', rawP: 0.53, askC: 50 }), leg({ id: 'b', rawP: 0.45, askC: 50 }), leg({ id: 'c', rawP: 0.8, askC: 50, gameCode: 'G2' })])
    expect(legs.map((l) => [l.id, l.ourP])).toEqual([['a', 0.53], ['c', 0.8]])
    // A leg 30 points over is left out by our rules.
    const wide = rulesVerdict(parlayOf(legs))
    expect(wide.passes).toBe(false)
    expect(wide.note).toContain('past 20')
    // Two small gaps: both count at the market, so no edge under our rules.
    const small = rulesVerdict(parlayOf([leg({ id: 'x', rawP: 0.53, askC: 50 }), leg({ id: 'y', rawP: 0.53, askC: 50, gameCode: 'G3' })]))
    expect(small.passes).toBe(false)
    expect(small.note).toContain('counts at the market')
    // Gaps in the band pass with the trusted chance.
    const ok = rulesVerdict(parlayOf([leg({ id: 'm', rawP: 0.62, askC: 50 }), leg({ id: 'n', rawP: 0.62, askC: 50, gameCode: 'G4' })]))
    expect(ok.passes).toBe(true)
  })

  it('checks a correlated combo\'s quote against what the legs moving together are worth', () => {
    // Legs 1.22c one by one, worth 3.1c moving together: a 5c quote is fair.
    // (Two prices to buy that sum over 100 read as YES at the first.)
    expect(quotePrice(5, 96, 1.22, 'yes_bid').buyYesC).toBeNull()
    expect(quotePrice(5, 96, 1.22, 'yes_bid', 3.1).buyYesC).toBe(5)
    expect(quotePrice(20, 81, 1.22, 'yes_bid', 3.1).buyYesC).toBeNull()
  })

  it('leaves out far rungs, nested pairs and thin simulation counts', () => {
    const row = (pa: number, pb: number, o: { lift?: number; simJoint?: number | null; nBoth?: number | null } = {}) => ({
      key: 'k', type: 'P_p3', why: '', gameId: 'g', startsAt: null, lift: o.lift ?? 1.3,
      legs: [{ ticker: 'A-B-C', label: 'a', askC: 40, ours: pa }, { ticker: 'A-B-D', label: 'b', askC: 40, ours: pb }],
      simJoint: o.simJoint ?? null, nBoth: o.nBoth ?? null
    })
    expect(pairProblem(row(0.4, 0.5))).toBeNull()
    expect(pairProblem(row(0.05, 0.5))).toContain('far rung')
    // Five threes with fifteen points: the joint is the threes leg alone.
    expect(pairProblem(row(0.25, 0.6, { simJoint: 0.25 }))).toContain('nested')
    expect(pairProblem(row(0.4, 0.5, { nBoth: 30 }))).toContain('too few')
  })

  it('offers no leg outside 10 to 90c, without an edge, or after the start', () => {
    const legs = [leg({ id: 'a', edgePp: 0 }), leg({ id: 'b', askC: 95 }), leg({ id: 'c', startsAt: now - 1 }), leg({ id: 'd' })]
    expect(usableLegs(legs, now).map((l) => l.id)).toEqual(['d'])
  })

  it('keeps NBA legs on different games, and never two rungs of one ladder', () => {
    const a = leg({ id: 'a' })
    expect(fits([a], leg({ id: 'b' }))).toBe(false)
    expect(fits([a], leg({ id: 'b', gameCode: 'G2' }))).toBe(true)
    expect(fits([a], leg({ id: 'a2', player: 'a', gameCode: 'G2' }))).toBe(false)
    expect(fits([{ ...a, sport: 'NFL' }], leg({ id: 'b', sport: 'NFL' }))).toBe(true)
  })

  it('estimates a parlay at the legs bought one by one, less the fee', () => {
    const p = parlayOf([leg({ id: 'a', ourP: 0.6, askC: 50 }), leg({ id: 'b', gameCode: 'G2', ourP: 0.6, askC: 50 })])
    expect(p.chance).toBeCloseTo(0.36)
    expect(p.legsPriceC).toBe(25)
    expect(p.edgePp).toBeCloseTo((0.36 - 0.25 - 0.07 * 0.25 * 0.75) * 100, 1)
    expect(p.payoutPerUsd).toBe(4)
    expect(parlayOf(p.legs, 0.4).chanceBy).toBe('lazy_edge')
  })

  it('builds the best pairs, each leg in two at most, and adds the next best leg', () => {
    const legs = ['a', 'b', 'c', 'd', 'e'].map((id, i) => leg({ id, gameCode: `G${i}`, ourP: 0.7 - i * 0.02, askC: 55 }))
    const list = buildParlays(legs, 10)
    expect(list.length).toBeGreaterThan(2)
    for (const id of ['a', 'b', 'c', 'd', 'e']) expect(list.filter((p) => p.legs.some((l) => l.id === id)).length).toBeLessThanOrEqual(2)
    expect(list[0]!.legs.map((l) => l.id).sort()).toEqual(['a', 'b'])
    expect(nextLeg(list[0]!, legs)!.id).toBe('c')
  })

  it('asks the API for the NFL chance with our chance of the over, and reads its answer', () => {
    expect(nflPriceBody(nfl).legs[1]).toMatchObject({ player: 'Tyler Highby', side: 'UNDER', line: 89.5 })
    expect((nflPriceBody(nfl).legs[1]!.p_over as number)).toBeCloseTo(0.0342, 4)
    expect(pricedChance({ our_prob: 0.33, independent_prob: 0.29 })).toBe(0.33)
    expect(pricedChance({ error: 'x' })).toBeNull()
  })
})
