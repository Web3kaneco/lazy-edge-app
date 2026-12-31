import { describe, expect, it } from 'vitest'
import { allLegs } from '@shared/parlays'
import { teamLegs, teamParlays } from '@shared/teamcombos'
import { nbaGameSides } from '../src/main/data/normalize'

// 2026-12-18: the Combos screen's NBA team lines came back empty even in the
// filtered out view, because the board only holds a moneyline when the feed
// flags a trade or a pick bot is on. The screen now reads both teams of every
// game from the feed, and the filtered out view keeps legs with no edge.
const NOW = Date.UTC(2026, 11, 19, 0, 0, 0)
const TIP = NOW + 3_600_000
const row = (id: string, a: string, h: string, pHome: number, mid: number, extra: Record<string, unknown> = {}) => ({
  game_id: id, home_team: h, away_team: a, period: 0, clock: 'PRE', home_score: 0, away_score: 0, tip_time: new Date(TIP).toISOString(),
  trade_signal: 'HOLD', kalshi_home_ticker: `KXNBAGAME-99JAN01${a}${h}-${h}`, kalshi_away_ticker: `KXNBAGAME-99JAN01${a}${h}-${a}`,
  our_prob: pHome, kalshi_implied: mid, signal_stale: false, signal_age_s: 40, ...extra
})

describe('NBA team combos read from the feed (2026-12-18)', () => {
  it('gives both teams of every game at our chance, pregame, with the tip', () => {
    const s = nbaGameSides([row('g1', 'UTA', 'BOS', 0.9, 0.83)], NOW).signals
    expect(s.map((x) => x.key)).toEqual(['nba:g1:MONEYLINE:home', 'nba:g1:MONEYLINE:away'])
    expect(s[0]).toMatchObject({ phase: 'pregame', ourP: 0.9, startsAt: TIP, quotes: [{ contract: 'KXNBAGAME-99JAN01UTABOS-BOS', side: 'yes' }] })
    expect(s[1]!.ourP).toBeCloseTo(0.1, 6)
    expect(s[1]!.marketP).toBeCloseTo(0.17, 6)
  })

  it('reads a pregame row however old the live tick, but not one the server calls stale', () => {
    expect(nbaGameSides([row('g1', 'UTA', 'BOS', 0.9, 0.83, { signal_age_s: 9999 })], NOW).signals).toHaveLength(2)
    expect(nbaGameSides([row('g1', 'UTA', 'BOS', 0.9, 0.83, { signal_stale: true })], NOW).signals).toHaveLength(0)
  })

  it('builds team combos from those legs even with no edge in the filtered out view', () => {
    const feed = [row('g1', 'UTA', 'BOS', 0.9, 0.83), row('g2', 'CHI', 'SA', 0.8, 0.83), row('g3', 'LAC', 'MIA', 0.77, 0.79)]
    const signals = nbaGameSides(feed, NOW).signals.map((s) => ({ ...s, quotes: s.quotes.map((q) => ({ ...q, ask: (s.marketP ?? 0.5) + 0.005 })) }))
    const legs = teamLegs(signals, 'NBA', 'moneyline', NOW)
    expect(legs.length).toBe(6)
    const pool = allLegs(legs).filter((l) => l.askC >= 10 && l.askC <= 90).sort((a, b) => b.edgePp - a.edgePp)
    expect(pool.some((l) => l.edgePp < 0)).toBe(true) // SA and MIA are under their price, still shown
    const combos = teamParlays(pool, 12, 3)
    expect(combos.length).toBeGreaterThan(0)
    for (const c of combos) expect(new Set(c.legs.map((l) => l.gameCode)).size).toBe(c.legs.length)
    expect(combos[0]!.legs.some((l) => l.contract.endsWith('-BOS'))).toBe(true) // the one leg with an edge leads
  })
})
