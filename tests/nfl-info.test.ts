import { describe, expect, it } from 'vitest'
import { nflBoardRows, nflInfoToKalshi, type NflMarketMap } from '../src/main/data/normalize'
import { resolveSide } from '../src/main/rules/side'

// Made up: AAA at BBB, the API's consensus row "AAA wins" with no contract.
const maps: Record<string, NflMarketMap> = { g1: { kalshi_moneyline_home: 'KXNFLGAME-99JAN01AAABBB-BBB', kalshi_moneyline_away: 'KXNFLGAME-99JAN01AAABBB-AAA', kickoff: '2099-01-01T18:00:00Z' } }
const info = (side: string, game = 'g1') => nflBoardRows([{ game_id: game, lane: 'ML', side, ref: `${side} wins`, our_p: 0.71, market_p: 0.64, edge_pp: 7, label: 'PRICE_GAP' }], 0).signals
// The board's own Kalshi moneyline rows since 2026-12: YES on one team, NO on the other.
const kalshiRows = (yesTeam: 'AAA' | 'BBB') => {
  const other = yesTeam === 'AAA' ? 'BBB' : 'AAA'
  return nflBoardRows([
    { game_id: 'g1', lane: 'ML', venue: 'KALSHI', side: 'YES', ref: `${yesTeam} wins`, ticker: `KXNFLGAME-99JAN01AAABBB-${yesTeam}`, our_p: 0.3, market_p: 0.25, price_c: 25, edge_pp: 5, label: 'PRICE_GAP' },
    { game_id: 'g1', lane: 'ML', venue: 'KALSHI', side: 'NO', ref: `NO: ${other} wins`, ticker: `KXNFLGAME-99JAN01AAABBB-${other}`, our_p: 0.3, market_p: 0.25, price_c: 25, edge_pp: 5, label: 'PRICE_GAP' }
  ], 0).signals
}

describe('NFL consensus picks matched to Kalshi moneylines', () => {
  it('a team that matches a ticker becomes YES on that ticker', () => {
    const [s] = nflInfoToKalshi(info('AAA'), maps)
    expect(s).toMatchObject({ key: 'nfl:g1:MONEYLINE:KXNFLGAME-99JAN01AAABBB-AAA:yes', signalType: 'BUY_AWAY', explicitSide: 'yes', ourP: 0.71 })
    expect(s!.quotes).toEqual([expect.objectContaining({ venue: 'kalshi', contract: 'KXNFLGAME-99JAN01AAABBB-AAA', side: 'yes' })])
    expect(resolveSide(s!)).toBe('yes')
  })

  it('a pick on the team Kalshi rows only sell NO on is still YES on its own ticker', () => {
    const out = nflInfoToKalshi([...kalshiRows('BBB'), ...info('AAA')], maps)
    expect(out).toHaveLength(3)
    expect(out[2]).toMatchObject({ explicitSide: 'yes', quotes: [expect.objectContaining({ contract: 'KXNFLGAME-99JAN01AAABBB-AAA', side: 'yes' })] })
  })

  it('a pick on the team a Kalshi YES row already backs is dropped as a repeat', () => {
    const out = nflInfoToKalshi([...kalshiRows('AAA'), ...info('AAA')], maps)
    expect(out).toHaveLength(2)
  })

  it('a pick that matches no ticker is a refusal in the checks, never a signal with no contract', () => {
    const refused: { source: string; reason: string }[] = []
    expect(nflInfoToKalshi(info('ZZZ'), maps, refused)).toEqual([])
    expect(nflInfoToKalshi(info('AAA', 'g9'), maps, refused)).toEqual([])
    expect(refused.map((r) => r.source)).toEqual(['nfl.consensus', 'nfl.consensus'])
    expect(refused[1]!.reason).toMatch(/no market map/)
  })

  it('no NFL moneyline leaves with no contract, whatever the board sends', () => {
    for (const rows of [[...kalshiRows('AAA'), ...info('AAA'), ...info('BBB')], [...kalshiRows('BBB'), ...info('AAA')], info('AAA'), info('BBB'), info('ZZZ')]) {
      const out = nflInfoToKalshi(rows, maps)
      expect(out.filter((s) => s.lane === 'MONEYLINE' && !s.quotes.length)).toEqual([])
    }
  })
})
