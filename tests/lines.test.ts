import { describe, expect, it } from 'vitest'
import { ladderAt, ladderPoints, leAtRung, nbaPropLines, nflPropRows } from '../src/shared/lines'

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

describe('NBA lines before the tip', () => {
  const now = Date.parse('2099-01-01T17:00:00Z')
  const player = { player_name: 'Star One', availability: null, market_line: 24.5, pts_sim_p_over: 0.41, pts_venue: 'kalshi', pts_market_id: 'KXNBAPTS-99JAN01AAABBB-AAASONE1-25', pts_sim_p50: 23, pts_rungs: null, reb_market_line: 6.5, reb_sim_p_over: 0.5, reb_venue: 'polymarket', reb_market_id: '0xabc', ast_market_line: null, ast_venue: null }
  const game = { game_id: '1', tip_time: '2099-01-01T18:00:00+00:00', is_pregame: true, players: [player] }

  it('reads the one line a stat the feed sends, on Kalshi only', () => {
    expect(nbaPropLines([game], now)).toEqual([{ game: '1', startsAt: Date.parse(game.tip_time), player: 'Star One', stat: 'pts', line: 24.5, ticker: 'KXNBAPTS-99JAN01AAABBB-AAASONE1-25', le: 0.41, src: 'sim_main_line', median: 23 }])
  })

  it('reads the ladder when there is one', () => {
    const rungs = [{ line: 19.5, p_over: 0.7, ticker: 'KXNBAPTS-99JAN01AAABBB-AAASONE1-20' }, { line: 24.5, p_over: 0.41, ticker: 'KXNBAPTS-99JAN01AAABBB-AAASONE1-25' }]
    expect(nbaPropLines([{ ...game, players: [{ ...player, pts_rungs: rungs }] }], now).map((l) => [l.line, l.le])).toEqual([[19.5, 0.7], [24.5, 0.41]])
  })

  it('leaves out a game that has tipped and a player who is out', () => {
    expect(nbaPropLines([{ ...game, is_pregame: false }], now)).toEqual([])
    expect(nbaPropLines([game], now + 3_600_000)).toEqual([])
    expect(nbaPropLines([{ ...game, players: [{ ...player, availability: 'OUT' }] }], now)).toEqual([])
    expect(nbaPropLines(null, now)).toEqual([])
  })
})
