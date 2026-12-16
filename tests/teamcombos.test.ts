import { describe, expect, it } from 'vitest'
import { COMBO_RISK, fits, honestLegs, riskWords, usableLegs, type PickLeg } from '../src/shared/parlays'
import { pricePair } from '../src/shared/marketfirst'
import type { Signal } from '../src/shared/signal'
import { teamFits, teamLegs, teamParlays } from '../src/shared/teamcombos'

// Made up games and tickers, in Kalshi's shape.
const NOW = Date.parse('2099-01-01T12:00:00Z')
const sig = (game: string, lane: 'MONEYLINE' | 'SPREAD' | 'PROP', ourP: number, ask: number, over: Partial<Signal> = {}): Signal => ({
  key: `${game}:${lane}`, sport: 'NBA', lane, phase: 'pregame', gameId: game, title: `${game} home to ${lane === 'MONEYLINE' ? 'win' : 'cover'}`, matchup: game,
  signalType: 'BUY_HOME', explicitSide: 'yes', ourP, marketP: ask, edgePp: (ourP - ask) * 100, label: 'PRICE_GAP', kelly: null, trigger: false, measured: false, clock: null,
  quotes: [{ venue: 'kalshi', contract: `KXNBA${lane === 'MONEYLINE' ? 'GAME' : 'SPREAD'}-99JAN01${game}-HOME`, side: 'yes', ask, askSize: 100, priceAgeS: 1 }],
  why: null, receivedAt: NOW, startsAt: NOW + 3_600_000, ...over
})
const board = [
  sig('AAABBB', 'MONEYLINE', 0.62, 0.55), sig('AAABBB', 'SPREAD', 0.58, 0.5),
  sig('CCCDDD', 'MONEYLINE', 0.7, 0.62), sig('EEEFFF', 'SPREAD', 0.6, 0.53),
  sig('GGGHHH', 'MONEYLINE', 0.66, 0.6, { phase: 'live' }), sig('IIIJJJ', 'MONEYLINE', 0.66, 0.6, { startsAt: NOW - 1 }),
  sig('KKKLLL', 'PROP', 0.6, 0.5)
]

describe('team line legs', () => {
  it('takes pregame moneylines and spreads still to start, by the kind chosen', () => {
    expect(teamLegs(board, 'NBA', 'both', NOW)).toHaveLength(4)
    expect(teamLegs(board, 'NBA', 'moneyline', NOW).map((l) => l.stat)).toEqual(['moneyline', 'moneyline'])
    expect(teamLegs(board, 'NBA', 'spread', NOW).every((l) => l.stat === 'spread')).toBe(true)
    expect(teamLegs(board, 'NFL', 'both', NOW)).toHaveLength(0)
  })

  it('never puts two legs on one game, for either sport', () => {
    const [a, b] = teamLegs(board, 'NBA', 'both', NOW).filter((l) => l.gameCode === '99JAN01AAABBB') as [PickLeg, PickLeg]
    expect(teamFits([a], b)).toBe(false)
    expect(fits([a], b)).toBe(false)
    expect(fits([{ ...a, sport: 'NFL' }], { ...b, sport: 'NFL' })).toBe(false)
  })

  it('builds two and three leg combos across games, chance multiplied', () => {
    const pool = usableLegs(honestLegs(teamLegs(board, 'NBA', 'both', NOW)), NOW)
    const ps = teamParlays(pool, 12)
    expect(ps.length).toBeGreaterThan(0)
    for (const p of ps) {
      expect(new Set(p.legs.map((l) => l.gameCode)).size).toBe(p.legs.length)
      expect(p.chance).toBeCloseTo(p.legs.reduce((a, l) => a * l.ourP, 1), 9)
    }
    expect(ps.some((p) => p.legs.length === 3)).toBe(true)
  })
})

describe('combo risk', () => {
  const more = [...board, sig('MMMNNN', 'MONEYLINE', 0.64, 0.57), sig('OOOPPP', 'SPREAD', 0.61, 0.54)]
  const pool = usableLegs(honestLegs(teamLegs(more, 'NBA', 'both', NOW)), NOW)

  it('grows combos only to the legs the risk allows', () => {
    expect(Math.max(...teamParlays(pool, 12, COMBO_RISK.low.maxLegs).map((p) => p.legs.length))).toBe(2)
    expect(Math.max(...teamParlays(pool, 12, COMBO_RISK.high.maxLegs).map((p) => p.legs.length))).toBe(4)
  })

  it('lets a higher risk take longer odds and wider legs, and says so', () => {
    const books = [{ mid: 0.27, spreadC: 2, askC: 28 }, { mid: 0.5, spreadC: 2, askC: 51 }]
    expect(pricePair({ lift: 1.3, nBoth: null }, books, null, COMBO_RISK.low)).toMatchObject({ ok: false })
    expect(pricePair({ lift: 1.3, nBoth: null }, books, null, COMBO_RISK.high).ok).toBe(true)
    expect(riskWords('medium')).toContain('up to 3 legs')
  })
})
