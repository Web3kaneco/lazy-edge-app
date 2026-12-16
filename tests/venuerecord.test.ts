import { describe, expect, it } from 'vitest'
import { venueRecord, type VenueTicket } from '../src/shared/venuerecord'

const now = Date.parse('2026-12-11T20:00:00Z')
const t = (over: Partial<VenueTicket>): VenueTicket => ({ id: Math.random().toString(), botName: 'NBA Pregame', title: 'x', venue: 'novig', side: 'yes', filledContracts: 10, avgFillC: 60, feeUsd: 0, pnlUsd: null, status: 'filled', createdAt: now - 3_600_000, ...over })

describe('a venue card record (2026-12-11)', () => {
  it('counts wins, losses, profit and stake per window, only for that venue', () => {
    const r = venueRecord([
      t({ pnlUsd: 4 }), t({ pnlUsd: -6 }), t({}),
      t({ pnlUsd: 2, createdAt: now - 3 * 86_400_000 }),
      t({ pnlUsd: 9, venue: 'kalshi' }),
      t({ pnlUsd: null, filledContracts: 0 })
    ], 'novig', now)
    expect(r.windows[0]).toMatchObject({ label: 'Today', settled: 2, won: 1, lost: 1, pnlUsd: -2, stakedUsd: 12 })
    expect(r.windows[1]).toMatchObject({ settled: 3, won: 2, pnlUsd: 0 })
    expect(r.open).toBe(1)
    expect(r.byBot).toEqual([{ bot: 'NBA Pregame', settled: 3, won: 2, pnlUsd: 0 }])
    expect(r.recent).toHaveLength(4)
  })
})

describe('Kalshi rewards by month (2026-12-11)', () => {
  it('counts a payout for the month it names and sets it against that month of combo volume', async () => {
    const { rewardMonths, creditMonth } = await import('../src/shared/venuerecord')
    const nov = Date.parse('2026-11-20T00:00:00Z'), dec9 = Date.parse('2026-12-09T17:00:00Z')
    expect(creditMonth({ reason: 'Combo Prop Liquidity Nov 2026', at: dec9 })).toBe('2026-11')
    expect(creditMonth({ reason: 'something else', at: dec9 })).toBe('2026-12')
    const rows = rewardMonths(
      [{ id: 'a', type: 'mm', status: 'applied', reason: 'Combo Prop Liquidity Nov 2026', amountUsd: 0.84, at: dec9 }],
      [
        { botId: 'starter-nba-combos', venue: 'kalshi', contract: 'KXMVECROSSCATEGORY-X', filledContracts: 10, avgFillC: 42, createdAt: nov },
        { botId: 'combo-maker', venue: 'kalshi', contract: 'KXMVECROSSCATEGORY-Y', filledContracts: 5, avgFillC: 60, createdAt: dec9 },
        { botId: 'starter-pregame', venue: 'kalshi', contract: 'KXNBAGAME-X', filledContracts: 5, avgFillC: 60, createdAt: nov }
      ])
    expect(rows.find((r) => r.month === '2026-11')).toMatchObject({ rewardsUsd: 0.84, takerUsd: 4.2, makerUsd: 0, per100Usd: 20 })
    expect(rows.find((r) => r.month === '2026-12')).toMatchObject({ rewardsUsd: 0, makerContracts: 5, per100Usd: null })
  })
})

describe('why a trade went to its venue (2026-12-12)', () => {
  it('reads the compared line and says it plainly', async () => {
    const { venueChoice, choiceLine, choiceSummary } = await import('../src/shared/venuerecord')
    const a = ['route novig ask 55c age 0s ev 1.85c', 'compared kalshi 55.0c ev 0.86c; novig 55.0c ev 1.85c']
    expect(choiceLine(venueChoice(a, 'novig'))).toBe('same 55c as Kalshi, lower fee (+1.0c a contract)')
    const b = ['compared kalshi 66.0c ev -8.48c; novig 65.0c ev -7.09c']
    expect(choiceLine(venueChoice(b, 'novig'))).toBe('1c cheaper than Kalshi (Kalshi 66c)')
    const c = ['compared kalshi 85.0c ev 1.16c; novig:cap $25']
    expect(choiceLine(venueChoice(c, 'kalshi'))).toBe('Novig cap reached ($25)')
    const s = choiceSummary([
      { id: '1', botName: 'x', title: 't', venue: 'novig', side: 'yes', filledContracts: 10, avgFillC: 55, feeUsd: 0, pnlUsd: null, status: 'filled', createdAt: 0, audit: a },
      { id: '2', botName: 'x', title: 't', venue: 'novig', side: 'yes', filledContracts: 10, avgFillC: 65, feeUsd: 0, pnlUsd: null, status: 'filled', createdAt: 0, audit: b }
    ], 'novig')
    expect(s).toMatchObject({ trades: 2, compared: 2, cheaper: 1, sameLowerFee: 1, savedUsd: 0.24 })
  })
})
