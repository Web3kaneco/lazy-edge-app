import { describe, expect, it } from 'vitest'
import { ladderAt, ladderPoints, leAtRung, nflPropRows } from '../src/shared/lines'

describe('line tracker ladder', () => {
  it('reads a ladder as a map, a list of pairs or a list of objects', () => {
    expect(ladderPoints({ '200': 0.69, '175': 0.79, '250': 0.37 })).toEqual([[175, 0.79], [200, 0.69], [250, 0.37]])
    expect(ladderPoints([[249.5, 0.37], [224.5, 0.52]])).toEqual([[224.5, 0.52], [249.5, 0.37]])
    expect(ladderPoints([{ line: 174.5, p_over: 0.68 }, { line: 'x', p_over: 1 }])).toEqual([[174.5, 0.68]])
  })

  it('reads a rung exactly, on whole numbers for Kalshi\'s half point, or between two points', () => {
    const pts = ladderPoints({ '200': 0.69, '225': 0.52, '250': 0.37 })
    expect(ladderAt(pts, 249.5)).toBe(0.37)
    expect(ladderAt(pts, 212.5)).toBeCloseTo(0.605, 3)
    expect(ladderAt(pts, 300)).toBeNull()
  })

  it('uses the feed\'s own number at its main line, the ladder elsewhere', () => {
    const [row] = nflPropRows([{ game_id: '2099_14_MIN_NE', player: 'Sam Passer', stat: 'pass_yds', projection_median: 235.9, line: 249.5, our_p_over_line: 0.367, p_over_ladder: { '200': 0.69, '250': 0.36 } }])
    expect(leAtRung(row!, 249.5)).toBe(0.367)
    expect(leAtRung(row!, 199.5)).toBe(0.69)
    expect(row!.median).toBe(235.9)
  })
})
