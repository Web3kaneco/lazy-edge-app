import { describe, expect, it } from 'vitest'
import { fairChance, nflPairSense, pricePair } from '../src/shared/marketfirst'
import { nflPairs, nflSlips } from '../src/shared/nflcombos'

// Made up players, in the feed's shape: legs are overs with our_p_over, the
// game on the pair's row.
const body = {
  pairs: [
    { game_id: '2099_01_AAA_BBB', kickoff: '2099-01-01T18:00:00Z', type: 'P1', type_words: 'One receiver: catches and yards', joint: 0.4339, product: 0.2921,
      legs: [{ player: 'Wide Out', team: 'AAA', stat: 'receptions', line: 1.5, our_p_over: 0.5641, market_p_over: 0.54 }, { player: 'Wide Out', team: 'AAA', stat: 'rec_yds', line: 19.5, our_p_over: 0.5179, market_p_over: 0.5 }] },
    { game_id: '2099_01_AAA_BBB', kickoff: '2099-01-01T18:00:00Z', type: 'T1', type_words: 'QB and his pass-catcher', joint: 0.2945, product: 0.2404,
      legs: [{ player: 'Quarter Back', stat: 'pass_yds', line: 224.5, our_p_over: 0.46 }, { player: 'Tight End', stat: 'rec_yds', line: 19.5, our_p_over: 0.5226 }] },
    { game_id: 'x', joint: 0.3, legs: [{ player: 'Broken' }] }
  ]
}

describe("the feed's linked NFL pairs", () => {
  it('reads both legs as overs, the game from the row, and the link', () => {
    const ps = nflPairs(body)
    expect(ps).toHaveLength(2)
    expect(ps[0]).toMatchObject({ type: 'P1', gameId: '2099_01_AAA_BBB', legs: [{ side: 'OVER', pSide: 0.5641, line: 1.5 }, { stat: 'rec_yds' }] })
    expect(ps[0]!.lift).toBeCloseTo(1.4855, 3)
    expect(ps[0]!.kickoff).toBe(Date.parse('2099-01-01T18:00:00Z'))
  })

  it('reads the list inside the live feed\'s pairs block', () => {
    expect(nflPairs({ slips: [], pairs: { status: 'ready', week: 13, pairs: body.pairs } })).toHaveLength(2)
  })

  it('leaves the slips bot reading only a bare list, as before', () => {
    expect(nflSlips(body).filter((s) => s.key.startsWith('pair:'))).toHaveLength(2)
    expect(nflSlips({ slips: [], pairs: { pairs: body.pairs } })).toHaveLength(0)
  })

  it('says why each kind makes sense, and leaves out kinds not named', () => {
    expect(nflPairSense('P1', ['Wide Out'], '')).toMatchObject({ ok: true, why: expect.stringContaining('catches and yards') })
    expect(nflPairSense('T1r', ['Quarter Back', 'Tight End'], '')).toMatchObject({ ok: true, why: expect.stringContaining("Quarter Back's passes") })
    expect(nflPairSense('X9', ['A'], 'something new')).toMatchObject({ ok: false })
  })

  it('shows a receiver pair near even at Kalshi: fair above 25%, not nested', () => {
    const lift = 0.4339 / 0.2921
    const v = pricePair({ lift, nBoth: null }, [{ mid: 0.54, spreadC: 2, askC: 55 }, { mid: 0.5, spreadC: 2, askC: 51 }], null)
    expect(v.ok).toBe(true)
    if (v.ok) expect(v.priced.fair).toBeCloseTo(fairChance([0.54, 0.5], lift), 6)
  })
})
