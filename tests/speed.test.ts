import { describe, expect, it } from 'vitest'
import { crossings, kalshiDecidedAt, nbaReads, nflReads, readSpeedSettings, rungThreshold, scoreboard, type SpeedEvent } from '../src/shared/speed'

// Made up players and tickers, in the feeds' shapes.
const nbaRow = (points: number) => ({
  player_name: 'Pat Guard', in_game: true, current_points: points, current_rebounds: 3, current_assists: 1,
  pts_market_id: 'KXNBAPTS-99JAN01AAABBB-BBBPGUARD1-20', reb_market_id: 'KXNBAREB-99JAN01AAABBB-BBBPGUARD1-6', ast_market_id: null,
  pts_live_at: '2099-01-01T01:00:00Z'
})
const listed = ['KXNBAPTS-99JAN01AAABBB-BBBPGUARD1-15', 'KXNBAPTS-99JAN01AAABBB-BBBPGUARD1-25']
const prefix = (p: string): string[] => listed.filter((t) => t.startsWith(p))

describe('the speed lane', () => {
  it('reads a rung as N or more from its ticker', () => {
    expect(rungThreshold('KXNBAPTS-99JAN01AAABBB-BBBPGUARD1-20')).toBe(20)
    expect(rungThreshold('KXNBAPTS-99JAN01AAABBB-BBBPGUARD1-X')).toBeNull()
  })

  it("reads the NBA feed's in game stats with every rung Kalshi lists for the player", () => {
    const r = nbaReads([nbaRow(18)], prefix)
    const pts = r.find((x) => x.stat === 'points')!
    expect(pts.value).toBe(18)
    expect(pts.rungs.map((g) => g.threshold).sort((a, b) => a - b)).toEqual([15, 20, 25])
    expect(pts.sourceAt).toBe(Date.parse('2099-01-01T01:00:00Z'))
    expect(nbaReads([{ ...nbaRow(18), in_game: false, live: false }], prefix)).toHaveLength(0)
  })

  it('finds a rung crossed between two reads, and never one already past when first seen', () => {
    const last = new Map<string, number>()
    const first = nbaReads([nbaRow(18)], prefix)
    expect(crossings(last, first)).toHaveLength(0)
    for (const r of first) last.set(`${r.key}|${r.stat}`, r.value)
    const next = nbaReads([nbaRow(21)], prefix)
    const c = crossings(last, next)
    expect(c.map((x) => x.threshold)).toEqual([20])
    expect(c[0]!.ticker).toBe('KXNBAPTS-99JAN01AAABBB-BBBPGUARD1-20')
  })

  it('reads NFL live props with their Kalshi ladder', () => {
    const body = { as_of: '2099-01-01T01:00:00Z', props: [{ player: 'Rex Bello', stat: 'rec_yds', current_value: 95, ladder: [{ ticker: 'KXNFLRECYDS-99JAN01AAABBB-ARBELLO1-100', bid: 0.4, ask: 0.42 }] }] }
    const r = nflReads(body, () => [])
    expect(r).toHaveLength(1)
    expect(r[0]!.rungs).toEqual([{ ticker: 'KXNFLRECYDS-99JAN01AAABBB-ARBELLO1-100', threshold: 100 }])
  })

  it("finds when Kalshi's price showed a rung decided, and scores lead and cents left", () => {
    const hist = [{ bidC: 60, askC: 62, at: 1000 }, { bidC: 90, askC: 93, at: 2000 }, { bidC: 96, askC: 98, at: 4000 }]
    expect(kalshiDecidedAt(hist, 0)).toBe(4000)
    expect(kalshiDecidedAt(hist, 5000)).toBeNull()
    const e = (askAtSeen: number, leadS: number, lane = 'lane off'): SpeedEvent => ({ sport: 'NBA', ticker: 't', player: 'p', stat: 'points', threshold: 20, value: 21, sourceAt: null, seenAt: 0, askAtSeen, sizeAtSeen: 10, kalshiAt: 0, leadS, lane })
    const [row] = scoreboard([e(90, 2), e(99, -5), e(80, 4, 'bought 5 at 80c')])
    expect(row).toMatchObject({ n: 3, ahead: 2, medianLeadS: 2, medianCentsLeft: 20, boughtN: 1 })
  })

  it('keeps settings in bounds', () => {
    expect(readSpeedSettings({ maxPriceC: 120, confirmReads: 0 })).toMatchObject({ maxPriceC: 99, confirmReads: 1 })
  })
})
