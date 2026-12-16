import { describe, expect, it } from 'vitest'
import { comboOpposes } from '../src/main/rules/stance'

const NYK = 'KXNBAGAME-99JAN10NYKCHA-NYK'
const CHA = 'KXNBAGAME-99JAN10NYKCHA-CHA'
const LAL = 'KXNBAGAME-99JAN10UTALAL-LAL'
const legs = [{ contract: NYK, side: 'yes' as const }, { contract: LAL, side: 'yes' as const }]

describe('the maker never bets against what we hold', () => {
  it('holding NO on a Knicks parlay goes against our Knicks bet', () => {
    expect(comboOpposes(legs, 'no', [{ contract: NYK, side: 'yes' }])).toBe(`YES ${NYK}`)
  })
  it('the same team bet from the other moneyline counts too', () => {
    expect(comboOpposes(legs, 'no', [{ contract: CHA, side: 'no' }])).toBe(`NO ${CHA}`)
  })
  it('holding YES on the parlay agrees with our Knicks bet', () => {
    expect(comboOpposes(legs, 'yes', [{ contract: NYK, side: 'yes' }])).toBeNull()
  })
  it('holding YES on the parlay goes against our Hornets bet', () => {
    expect(comboOpposes(legs, 'yes', [{ contract: CHA, side: 'yes' }])).toBe(`YES ${CHA}`)
  })
  it('a spread on the same team counts, a total does not', () => {
    expect(comboOpposes(legs, 'no', [{ contract: 'KXNBASPREAD-99JAN10NYKCHA-NYK5', side: 'yes' }])).not.toBeNull()
    expect(comboOpposes(legs, 'no', [{ contract: 'KXNBATOTAL-99JAN10NYKCHA-220', side: 'yes' }])).toBeNull()
  })
  it('totals: holding NO on an over leg goes against our over', () => {
    const t = [{ contract: 'KXNFLTOTAL-99JAN10MINNE-44', side: 'yes' as const }, { contract: LAL, side: 'yes' as const }]
    expect(comboOpposes(t, 'no', [{ contract: 'KXNFLTOTAL-99JAN10MINNE-41', side: 'yes' }])).not.toBeNull()
    expect(comboOpposes(t, 'no', [{ contract: 'KXNFLTOTAL-99JAN10MINNE-41', side: 'no' }])).toBeNull()
  })
  it('another game is never in the way', () => {
    expect(comboOpposes(legs, 'no', [{ contract: 'KXNBATOTAL-99JAN10HOULAC-220', side: 'yes' }, { contract: 'KXNBAGAME-99JAN10HOULAC-HOU', side: 'yes' }])).toBeNull()
  })
  it('player props are left out, ours or the combo leg', () => {
    const p = [{ contract: 'KXNBAPTS-99JAN10NYKCHA-NYKFPLAYER11-25', side: 'yes' as const }, { contract: LAL, side: 'yes' as const }]
    expect(comboOpposes(p, 'no', [{ contract: 'KXNBAPTS-99JAN10NYKCHA-NYKFPLAYER11-25', side: 'yes' }])).toBeNull()
  })
})
