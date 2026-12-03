import { describe, expect, it } from 'vitest'
import { BAR, buildGame, labSection, score, STRATEGIES, type LabCandle, type LabGameInput } from '../src/main/report/lab'

// A made up game: tip at t0, quarters 30 minutes apart, the away team at 30c
// from the tip, rising to 60c in Q3; it wins.
const t0 = 1_800_000_000
const min = (m: number): number => t0 + m * 60
function game(o: { awayAsk?: (m: number) => number; won?: [number, number]; day?: string } = {}): LabGameInput {
  const ask = o.awayAsk ?? ((m) => (m < 60 ? 0.3 : 0.6))
  const away: LabCandle[] = [], home: LabCandle[] = []
  for (let m = -10; m < 140; m++) {
    const a = ask(m)
    away.push({ ts: min(m), ask: a, bid: a - 0.01, bidHi: a - 0.01 })
    home.push({ ts: min(m), ask: 1 - a + 0.01, bid: 1 - a, bidHi: 1 - a })
  }
  return { g: 'g', day: o.day ?? '2026-11-01', won: o.won ?? [1, 0], q1: min(0), q2: min(30), q3: min(60), q4: min(90), plays: [[min(1), 1, 2, 0, 680], [min(2), 1, 2, 3, 650], [min(100), 4, 90, 80, 200]], away, home }
}
const run = (name: string, g: LabGameInput) => STRATEGIES.find((s) => s.name === name)!.run(buildGame(g)!)

describe('the strategy lab', () => {
  it('buys the underdog at the real ask and pays the taker fee', () => {
    const [t] = run('Underdog 20-49c, first look Q1-Q3, hold', game())
    // $5 at 30c is 16.67 contracts: won 0.70 each, less 0.07 x 0.3 x 0.7.
    expect(t!.pnl).toBeCloseTo((5 / 0.3) * (0.7 - 0.0147), 3)
  })

  it('sells at the target when the bid gets there, as a maker', () => {
    const trades = run('Flip at +10%, other side each time', game())
    // In at 30c, out at 33c once the bid reaches 59c, then the home side.
    expect(trades.length).toBeGreaterThanOrEqual(2)
    expect(trades[0]!.pnl).toBeCloseTo((5 / 0.3) * (0.33 - 0.3 - 0.0147 - 0.25 * 0.07 * 0.33 * 0.67), 3)
  })

  it('fills a resting buy only when the ask comes down to it', () => {
    expect(run('Underdog 20-49c, resting buy at the bid, hold', game())).toEqual([])
    const dip = run('Underdog 20-49c, resting buy at the bid, hold', game({ awayAsk: (m) => (m === 3 ? 0.29 : 0.3) }))
    expect(dip).toHaveLength(1)
  })

  it('keeps score by the side that scored', () => {
    const g = buildGame(game())!
    expect(g.tl.find((x) => x.ts === min(2))!.sc).toEqual([2, 3])
    expect(g.tl.find((x) => x.ts === min(2))!.run).toEqual([0, 3])
  })

  it('buys the late leader by the game clock, never by when the game ended', () => {
    // Away leads 90-80 with 3:20 left in Q4 and costs 60c, outside 90-97c.
    expect(run('Leader 90-97c, any lead, Q4, hold', game())).toEqual([])
    const late = run('Leader 90-97c, any lead, Q4, hold', game({ awayAsk: (m) => (m >= 100 ? 0.93 : 0.3) }))
    expect(late).toHaveLength(1)
    expect(late[0]!.pnl).toBeGreaterThan(0)
  })

  it('calls nothing before the bar and something past it', () => {
    const few = Array.from({ length: 20 }, (_, i) => buildGame(game({ day: `2026-11-${String(i + 1).padStart(2, '0')}` }))!)
    expect(score('x', STRATEGIES[0]!.run, few)!.verdict).toBe('too early')
    const many = Array.from({ length: BAR.games }, (_, i) => buildGame(game({ day: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`, won: i % 3 ? [1, 0] : [0, 1] }))!)
    expect(score('x', STRATEGIES[0]!.run, many)!.verdict).toBe('passes the bar')
    expect(labSection(many)).toContain('Passing it now: Underdog 20-49c')
  })
})
