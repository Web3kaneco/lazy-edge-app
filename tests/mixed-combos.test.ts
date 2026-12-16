import { describe, expect, it } from 'vitest'
import { mainLines, mixedPicks, sideMidC } from '../src/shared/mixedcombos'
import type { PickLeg } from '../src/shared/parlays'

const leg = (sport: 'NBA' | 'NFL', contract: string, player: string, side: 'yes' | 'no' = 'yes', askC = 55): PickLeg => {
  const gameCode = contract.split('-')[1]!
  return { id: `${contract}:${side}`, sport, gameId: gameCode, gameCode, matchup: gameCode, startsAt: null, player, stat: 'x', over: side === 'yes', line: 1, contract, side, rawP: 0.6, ourP: 0.6, honest: [], askC, edgePp: 3, label: `${player} ${contract}` } as PickLeg
}
const book = (mid: number, w = 2) => ({ bidC: mid - w / 2, askC: mid + w / 2 })

describe('NBA + NFL combos', () => {
  const nba = [
    leg('NBA', 'KXNBAREB-99JAN10NYKCHA-NYKAPLAYER32-10', 'A Player'),
    leg('NBA', 'KXNBAAST-99JAN10DETPHI-DETBPLAYER2-8', 'B Player'),
    leg('NBA', 'KXNBA3PT-99JAN10DETPHI-PHICPLAYER0-3', 'C Player')
  ]
  const nfl = [leg('NFL', 'KXNFLRSHYDS-99JAN10MINNE-NEDPLAYER25-60', 'D Player'), leg('NFL', 'KXNFLRECYDS-99JAN10MINNE-MINEPLAYER18-70', 'E Player')]
  const books = new Map([
    ['KXNBAREB-99JAN10NYKCHA-NYKAPLAYER32-10', book(62)],
    ['KXNBAAST-99JAN10DETPHI-DETBPLAYER2-8', book(60)],
    ['KXNBA3PT-99JAN10DETPHI-PHICPLAYER0-3', book(60)],
    ['KXNFLRSHYDS-99JAN10MINNE-NEDPLAYER25-60', book(56)],
    ['KXNFLRECYDS-99JAN10MINNE-MINEPLAYER18-70', book(60)]
  ])

  it('ties measured legs only, both sports in every combo, at fair', () => {
    const picks = mixedPicks(nba, nfl, books, 3, 0.5, 3)
    expect(picks).toHaveLength(1)
    const p = picks[0]!
    expect(p.legs.map((l) => l.contract.split('-')[0]).sort()).toEqual(['KXNBAAST', 'KXNBAREB', 'KXNFLRSHYDS'])
    expect(p.source).toBe('mixed')
    expect(p.legsPriceC).toBeCloseTo(0.62 * 0.6 * 0.56 * 100, 1)
    expect(p.read.edgeAtFairPp).toBeGreaterThanOrEqual(0.5)
    expect(p.chance * 100 - p.legsPriceC).toBeGreaterThan(0.5)
  })

  it('never builds a combo of one sport', () => {
    expect(mixedPicks(nba, [], books, 2, 0, 3)).toEqual([])
  })

  it('needs the minimum left after the fee', () => {
    expect(mixedPicks(nba, nfl, books, 2, 5, 3)).toEqual([])
  })

  it('leaves out a wide book and a long shot over', () => {
    const wide = new Map(books)
    wide.set('KXNFLRSHYDS-99JAN10MINNE-NEDPLAYER25-60', book(56, 10))
    expect(mixedPicks(nba, nfl, wide, 3, 0, 3)).toEqual([])
    expect(sideMidC(book(30), 'yes')).toBe(30)
    const long = new Map(books)
    long.set('KXNFLRSHYDS-99JAN10MINNE-NEDPLAYER25-60', book(30))
    expect(mixedPicks(nba, nfl, long, 3, -99, 3)).toEqual([])
  })

  it('reads a NO leg from the YES book', () => {
    expect(sideMidC(book(40), 'no')).toBe(60)
  })

  it('keeps the rung nearest even for each NFL player', () => {
    const rungs = [leg('NFL', 'KXNFLRSHYDS-99JAN10MINNE-NEDPLAYER25-40', 'D Player', 'yes', 78), leg('NFL', 'KXNFLRSHYDS-99JAN10MINNE-NEDPLAYER25-60', 'D Player', 'yes', 52), leg('NFL', 'KXNFLRSHYDS-99JAN10MINNE-NEDPLAYER25-80', 'D Player', 'yes', 30)]
    expect(mainLines(rungs).map((l) => l.contract)).toEqual(['KXNFLRSHYDS-99JAN10MINNE-NEDPLAYER25-60'])
  })
})
