import { describe, expect, it } from 'vitest'
import { legBlocked, legEdgePp, v2Read, v2Verdict } from '../src/shared/combov2'

const reb = { contract: 'KXNBAREB-99JAN10AAABBB-AAAX1-8', side: 'yes' as const, midC: 56 }
const ast = { contract: 'KXNBAAST-99JAN10CCCDDD-CCCY2-6', side: 'no' as const, midC: 56 }

describe('combo system v2', () => {
  it("gives each leg only the edge Lazy Edge has shown on its stat", () => {
    expect(legEdgePp(reb)).toBe(2.1)
    expect(legEdgePp(ast)).toBe(1.9)
    expect(legEdgePp({ contract: 'KXNFLREC-99JAN13AAABBB-X-4', side: 'yes' })).toBe(0)
  })

  it('leaves out passing yards overs, long shot overs and legs with no book', () => {
    expect(legBlocked({ contract: 'KXNFLPASSYDS-99JAN13AAABBB-X-250', side: 'yes', midC: 50 })).toMatch(/passing yards/)
    expect(legBlocked({ contract: 'KXNBAPTS-99JAN10AAABBB-X-30', side: 'yes', midC: 20 })).toMatch(/long shot/)
    expect(legBlocked({ contract: 'KXNBAGAME-99JAN10AAABBB-AAA', side: 'yes', midC: 20 })).toBeNull()
    expect(legBlocked({ ...reb, midC: null })).toMatch(/no two sided/)
  })

  it('reads fair at the mids and the honest chance with each leg\'s shown edge', () => {
    const r = v2Read([reb, ast])
    expect(r.fairC).toBeCloseTo(31.36, 2)
    expect(r.honestC).toBeCloseTo(58.1 * 57.9 / 100, 1)
    expect(r.blocked).toBeNull()
    expect(v2Read([reb, ast, reb, ast]).blocked).toMatch(/4 legs/)
    // A measured link lifts both.
    expect(v2Read([reb, ast], 1.2).fairC).toBeCloseTo(37.63, 1)
  })

  it('takes a quote only at or under fair and with the edge left after the fee', () => {
    const r = v2Read([reb, ast])
    expect(v2Verdict(r, 32.5, 0).ok).toBe(false)
    expect(v2Verdict(r, 32.5, 0).why).toMatch(/over fair/)
    const at = v2Verdict(r, 31.3, 0)
    expect(at.ok).toBe(true)
    expect(v2Verdict(r, 31.3, 3).ok).toBe(false)
  })
})
