import { describe, expect, it } from 'vitest'
import { crowdLegWords, gradeOf, gradeParlay, letterOf, sharePct } from '../src/shared/legrade'
import type { Parlay } from '../src/shared/parlays'

describe('Lazy Edge grade', () => {
  it('reads the made up Passer and Catcher pair: B overall, the Passer leg against us', () => {
    // Passer over 249.5 ours 37% vs 43c, Catcher over 9.5 ours 64% vs 49c,
    // 28% priced together against about 23.3c at Kalshi's prices.
    const g = gradeOf({ chance: 0.2806, legs: [0.3672, 0.6355], market: [0.43, 0.49], fairC: 23.3 })
    expect(g.letter).toBe('B')
    expect(g.edgePp).toBe(4.8)
    expect(g.legs[0]!.agrees).toBe(false)
    expect(g.legs[1]!.agrees).toBe(true)
    expect(g.against).toBe(1)
  })

  it('gives letters on the points over fair', () => {
    expect(letterOf(6)).toBe('A')
    expect(letterOf(2)).toBe('B')
    expect(letterOf(0)).toBe('C')
    expect(letterOf(-3)).toBe('D')
    expect(letterOf(-5.1)).toBe('F')
  })

  it('marks a leg gap of 20 points or more as mostly model error', () => {
    const g = gradeOf({ chance: 0.4, legs: [0.75], market: [0.5], fairC: 50 })
    expect(g.legs[0]!.big).toBe(true)
    expect(g.big).toBe(1)
  })

  it('has no grade for a market first pair the feed sent no chances for', () => {
    const p = { system: 'market_first', legs: [], lift: 1, estimateC: 20 } as unknown as Parlay
    expect(gradeParlay(p)).toBeNull()
  })

  it('says the crowd in plain words', () => {
    const l = { people: 1240, otherSide: 169, gamePeople: 13_000 }
    expect(sharePct(l)).toBe(9.5)
    expect(crowdLegWords(l)).toBe("1,240 people, 9.5% of this game's askers; 169 on the other side")
    expect(crowdLegWords({ people: 0, otherSide: 0, gamePeople: 50 })).toBe('nobody asked today')
  })
})
