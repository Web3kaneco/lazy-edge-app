import { describe, expect, it } from 'vitest'
import { EDGE_CLASS, edgeGrade, missingEdgeWhy, THIN_UNDER_PP } from '../src/shared/edgegrade'

// The brand guide (2026-12-15): the edge is graded good, watch or bad with a word.
describe('edge grade', () => {
  it('grades by points with a word and a colour', () => {
    expect(edgeGrade(THIN_UNDER_PP)).toBe('edge')
    expect(edgeGrade(8.2)).toBe('edge')
    expect(edgeGrade(4.9)).toBe('thin')
    expect(edgeGrade(0)).toBe('thin')
    expect(edgeGrade(-0.1)).toBe('against')
    expect(EDGE_CLASS[edgeGrade(-3)]).toBe('bad')
    expect(EDGE_CLASS[edgeGrade(2)]).toBe('warn')
  })
  it('says why there is no edge instead of leaving the cell empty', () => {
    expect(missingEdgeWhy(null, true)).toBe('no number yet')
    expect(missingEdgeWhy(0.6, false)).toBe('no price')
    expect(missingEdgeWhy(0.6, true)).toBe('not measured')
  })
})
