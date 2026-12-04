import { describe, expect, it } from 'vitest'
import { gradeCombo, legKind, openLegs, scoreChoices, scoreShown, type PickedCombo, type ShownCombo } from '../src/shared/combotrack'

// Made up tickers.
const combo = (id: string, group: ShownCombo['group'], legs: [string, 'yes' | 'no'][], chance = 0.3, estimateC = 25): ShownCombo => ({
  id, day: '2099-01-01', at: 0, sport: 'NBA', group, chance, estimateC, title: id, legs: legs.map(([contract, side]) => ({ contract, side }))
})

describe('how our picks did', () => {
  it('grades a combo lost on any lost leg, won once every leg won', () => {
    const c = combo('a', 'listed', [['X-1', 'yes'], ['X-2', 'no']])
    expect(gradeCombo(c, {})).toBe('open')
    expect(gradeCombo(c, { 'X-1': 'no' })).toBe('lost')
    expect(gradeCombo(c, { 'X-1': 'yes' })).toBe('open')
    expect(gradeCombo(c, { 'X-1': 'yes', 'X-2': 'no' })).toBe('won')
  })

  it('scores each group at one contract each at the estimate, after the fee', () => {
    const rows = [combo('a', 'recommended', [['A', 'yes']]), combo('b', 'recommended', [['B', 'yes']]), combo('c', 'filtered', [['C', 'yes']]), combo('d', 'listed', [['D', 'yes']])]
    const [rec, listed, filtered] = scoreShown(rows, { A: 'yes', B: 'no', C: 'no' })
    const fee = 0.07 * 0.25 * 0.75
    expect(rec).toMatchObject({ shown: 2, settled: 2, won: 1, expectedWins: 0.6 })
    expect(rec!.pnlUsd).toBeCloseTo(0.75 - 0.25 - 2 * fee, 2)
    expect(filtered).toMatchObject({ shown: 1, settled: 1, won: 0 })
    expect(listed).toMatchObject({ shown: 1, settled: 0 })
    expect(openLegs(rows, { A: 'yes', B: 'no', C: 'no' })).toEqual(['D'])
  })
})

describe('your own picks', () => {
  const pick = (id: string, action: PickedCombo['action'], legs: [string, 'yes' | 'no', number][], priceC?: number): PickedCombo => ({
    id, day: '2099-01-01', at: 0, sport: 'NBA', action, chance: 0.4, estimateC: 30, ...(priceC !== undefined ? { priceC } : {}), title: id,
    legs: legs.map(([contract, side, askC]) => ({ contract, side, askC }))
  })

  it('names a leg by stat, side and how the market priced it', () => {
    expect(legKind({ contract: 'KXNBAPTS-99JAN01AAABBB-AAAXX1-20', side: 'yes', askC: 52 })).toBe('Points over, standard line')
    expect(legKind({ contract: 'KXNBA3PT-99JAN01AAABBB-AAAXX1-5', side: 'yes', askC: 18 })).toBe('Threes over, long shot')
    expect(legKind({ contract: 'KXNBAREB-99JAN01AAABBB-AAAXX1-4', side: 'no', askC: 72 })).toBe('Rebounds under, favorite')
    expect(legKind({ contract: 'KXNBAGAME-99JAN01AAABBB-AAA', side: 'yes' })).toBe('NBA team to win')
  })

  it('grades bought at the price paid, cut and let go by at the estimate', () => {
    const shown = [combo('a', 'listed', [['P-1', 'yes']]), combo('b', 'listed', [['P-2', 'yes']]), combo('c', 'listed', [['P-3', 'yes']])]
    const picks = [pick('a', 'bought', [['P-1', 'yes', 50]], 40), pick('b', 'cut', [['P-2', 'yes', 50]])]
    const { choices } = scoreChoices(shown, picks, { 'P-1': 'yes', 'P-2': 'yes', 'P-3': 'no' })
    const [bought, cut, skipped] = choices
    expect(bought).toMatchObject({ combos: 1, settled: 1, won: 1, legs: 1, legsHit: 1 })
    expect(bought!.pnlUsd).toBeCloseTo(0.6 - 0.07 * 0.4 * 0.6, 2)
    expect(cut).toMatchObject({ combos: 1, won: 1 })
    expect(cut!.pnlUsd).toBeCloseTo(0.7 - 0.07 * 0.3 * 0.7, 2)
    expect(skipped).toMatchObject({ combos: 1, settled: 1, won: 0 })
  })

  it('counts a combo bought after it was cut as bought, and each leg kind per choice', () => {
    const picks = [pick('a', 'cut', [['KXNBAPTS-X-1', 'yes', 50], ['KXNBAREB-X-2', 'no', 70]]), pick('a', 'bought', [['KXNBAPTS-X-1', 'yes', 50], ['KXNBAREB-X-2', 'no', 70]], 30)]
    const { choices, kinds } = scoreChoices([], picks, { 'KXNBAPTS-X-1': 'yes', 'KXNBAREB-X-2': 'yes' })
    expect(choices.map((c) => c.combos)).toEqual([1, 0, 0])
    expect(choices[0]).toMatchObject({ settled: 1, won: 0, legs: 2, legsHit: 1 })
    expect(kinds.find((k) => k.kind === 'Points over, standard line')!.bought).toEqual({ legs: 1, hit: 1 })
    expect(kinds.find((k) => k.kind === 'Rebounds under, favorite')!.bought).toEqual({ legs: 1, hit: 0 })
  })
})
