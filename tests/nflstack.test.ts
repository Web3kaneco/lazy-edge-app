import { describe, expect, it } from 'vitest'
import { nflPairs, nflSlips } from '../src/shared/nflcombos'
import { flipToUnders, gameStacks, totalLean } from '../src/shared/nflstack'

// The shape of the feed on 2026-12-07 (DAL at SEA), names made up.
const feed = {
  slips: [{
    key: 'stack', name: 'THE STACK',
    legs: [
      { player: 'Quinn Arlo', stat: 'pass_yds', side: 'UNDER', line: 246.5, game_id: 'G1', team: 'HOM', p_over: 0.417, p_side: 0.583 },
      { player: 'Rex Bello', stat: 'rec_yds', side: 'UNDER', line: 112.5, game_id: 'G1', team: 'HOM', p_over: 0.427, p_side: 0.573 }
    ],
    quote: { our_prob: 0.3868 }
  }],
  pairs: { pairs: [
    { game_id: 'G1', type: 'T1', kickoff: '2099-01-01T01:15:00Z', joint: 0.3404, product: 0.2862, legs: [
      { player: 'Dan Cole', stat: 'pass_yds', line: 249.5, team: 'AWY', our_p_over: 0.54 },
      { player: 'Gus Penn', stat: 'rec_yds', line: 59.5, team: 'AWY', our_p_over: 0.53 }] },
    { game_id: 'G1', type: 'T1', kickoff: '2099-01-01T01:15:00Z', joint: 0.3351, product: 0.2808, legs: [
      { player: 'Dan Cole', stat: 'pass_yds', line: 249.5, team: 'AWY', our_p_over: 0.54 },
      { player: 'Ray Flynn', stat: 'rec_yds', line: 24.5, team: 'AWY', our_p_over: 0.52 }] },
    { game_id: 'G1', type: 'T1', kickoff: '2099-01-01T01:15:00Z', joint: 0.3217, product: 0.2673, legs: [
      { player: 'Quinn Arlo', stat: 'pass_yds', line: 249.5, team: 'HOM', our_p_over: 0.5 },
      { player: 'Abe Barr', stat: 'rec_yds', line: 24.5, team: 'HOM', our_p_over: 0.5347 }] }
  ] }
}

// The board's total rows: each with our chance and the market's on its own side.
const underRows = [
  { lane: 'TOTAL', side: 'UNDER', ref: 'NO: over 42.5', our_p: 0.34, market_p: 0.24 },
  { lane: 'TOTAL', side: 'UNDER', ref: 'under 51.5', our_p: 0.5839, market_p: 0.5 },
  { lane: 'PROP', side: 'OVER', ref: 'x', our_p: 0.9, market_p: 0.1 }
]

describe('The Stack', () => {
  it('reads our game total lean on the rung nearest even', () => {
    const l = totalLean(underRows)!
    expect(l.lean).toBe('UNDER')
    expect(l.line).toBe(51.5)
    expect(totalLean([{ lane: 'TOTAL', side: 'OVER', ref: 'over 44.5', our_p: 0.51, market_p: 0.5 }])).toBeNull()
  })

  it('turns a pair of overs into the same pair of unders', () => {
    const p = nflPairs(feed)[0]!
    const u = flipToUnders(p)!
    expect(u.legs.every((l) => l.side === 'UNDER')).toBe(true)
    expect(u.joint).toBeCloseTo(1 - 0.54 - 0.53 + 0.3404, 6)
    expect(u.product).toBeCloseTo(0.46 * 0.47, 6)
  })

  it("uses the feed's stack for its team and the top receiver by yards for the other", () => {
    const stacks = gameStacks(nflPairs(feed), nflSlips(feed), new Map([['G1', totalLean(underRows)]]))
    expect(stacks).toHaveLength(2)
    const home = stacks.find((s) => s.team === 'HOM')!
    expect(home.from).toBe('slip')
    expect(home.catcher).toBe('Rex Bello')
    expect(home.joint).toBeCloseTo(0.3868, 6)
    const away = stacks.find((s) => s.team === 'AWY')!
    expect(away.from).toBe('pair')
    expect(away.catcher).toBe('Gus Penn')
    expect(away.lean).toBe('UNDER')
    expect(away.legs.every((l) => l.side === 'UNDER')).toBe(true)
  })

  it('offers no pair stack where our total has no lean', () => {
    const stacks = gameStacks(nflPairs(feed), [], new Map([['G1', null]]))
    expect(stacks).toHaveLength(0)
  })
})
