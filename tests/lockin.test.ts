import { describe, expect, it } from 'vitest'
import { buyFeeUsd, comboLegsOf, comboStatus, legState, lockIn, worthNowC, type OpenComboLeg } from '../src/shared/lockin'

const leg = (state: OpenComboLeg['state'], extra: Partial<OpenComboLeg> = {}): OpenComboLeg => ({ contract: 'K-1', side: 'no', title: 'Lamb under 100', state, bidC: 70, askC: 74, hedgeAskC: 25, ...extra })

describe('lock in on the last leg', () => {
  it('pays the same whichever way the last leg goes', () => {
    // $25 for 145 contracts; the last leg's other side at 25c.
    const { lock } = lockIn(145, 25, [leg('won', { contract: 'K-0' }), leg('open')])
    expect(lock!.contracts).toBe(145)
    expect(lock!.side).toBe('yes')
    expect(lock!.costUsd).toBeCloseTo(36.25, 2)
    const fee = buyFeeUsd(25, 145)
    expect(lock!.lockedUsd).toBeCloseTo(145 - 36.25 - fee - 25, 2)
    // Leg hits: combo pays 145, hedge 0. Leg misses: combo 0, hedge 145.
    const ifHits = 145 - 25 - lock!.costUsd - lock!.feeUsd
    const ifMisses = lock!.contracts - 25 - lock!.costUsd - lock!.feeUsd
    expect(ifHits).toBeCloseTo(ifMisses, 6)
  })

  it('needs one leg left, nothing missed, and someone selling the other side', () => {
    expect(lockIn(10, 2, [leg('open'), leg('open')]).why).toMatch(/2 legs still to play/)
    expect(lockIn(10, 2, [leg('lost'), leg('open')]).why).toMatch(/missed/)
    expect(lockIn(10, 2, [leg('won'), leg('open', { hedgeAskC: null })]).why).toMatch(/nobody/)
  })

  it('reads the combo and its legs from Kalshi', () => {
    expect(comboStatus([leg('won'), leg('won')])).toBe('won')
    expect(comboStatus([leg('won'), leg('lost')])).toBe('lost')
    expect(worthNowC([leg('won'), leg('open')])).toBe(72)
    expect(comboLegsOf({ mve_selected_legs: [{ market_ticker: 'A', side: 'yes' }, { market_ticker: 'B', side: 'NO' }, { side: 'yes' }] })).toEqual([{ contract: 'A', side: 'yes' }, { contract: 'B', side: 'no' }])
    expect(legState({ status: 'finalized', result: 'no' }, 'no')).toBe('won')
    expect(legState({ status: 'finalized', result: 'yes' }, 'no')).toBe('lost')
    expect(legState({ status: 'active', result: '' }, 'no')).toBe('open')
  })
})
