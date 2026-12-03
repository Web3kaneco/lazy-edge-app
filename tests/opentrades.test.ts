import { describe, expect, it } from 'vitest'
import { kalshiPositions, openTrades, type OpenTradeTicket } from '../src/shared/opentrades'

const t = (o: Partial<OpenTradeTicket>): OpenTradeTicket => ({
  venue: 'kalshi', contract: 'C', side: 'yes', botName: 'Bot', title: 'Play', createdAt: 1, status: 'filled', filledContracts: 1, costUsd: 1, pnlUsd: null, ...o
})

describe('open trades on Home', () => {
  // The three positions Kalshi held on 2 December 2026, as the API sent them.
  it('reads Kalshi positions, signed counts and dollar strings', () => {
    expect(kalshiPositions([
      { ticker: 'KXMVE-A', position_fp: '26.00', market_exposure_dollars: '9.100000' },
      { ticker: 'KXMVE-B', position_fp: '-2.00', market_exposure_dollars: '0.293000' },
      { ticker: 'KXMVE-C', position_fp: '0.00', market_exposure_dollars: '0' },
      { ticker: 'OLD', position: 3, market_exposure: 150 }
    ])).toEqual([
      { venue: 'kalshi', contract: 'KXMVE-A', side: 'yes', contracts: 26, costUsd: 9.1 },
      { venue: 'kalshi', contract: 'KXMVE-B', side: 'no', contracts: 2, costUsd: 0.293 },
      { venue: 'kalshi', contract: 'OLD', side: 'yes', contracts: 3, costUsd: 1.5 }
    ])
  })

  it('names a position from the ledger, and keeps one the ledger does not know', () => {
    const out = openTrades(
      [
        { venue: 'kalshi', contract: 'A', side: 'yes', contracts: 26, costUsd: 9.1, valueUsd: 8.32 },
        { venue: 'kalshi', contract: 'Z', side: 'yes', contracts: 1, costUsd: 0.32, title: 'Kalshi title' }
      ],
      [
        t({ contract: 'A', botName: 'NBA two leg combos', title: 'NY to win + ORL to win', createdAt: 50 }),
        t({ contract: 'A', status: 'cancelled', botName: 'Cancelled bot', createdAt: 60 }),
        t({ contract: 'A', side: 'no', botName: 'Other side', createdAt: 70 })
      ]
    )
    expect(out[0]).toMatchObject({ contract: 'A', title: 'NY to win + ORL to win', bots: ['NBA two leg combos'], placedAt: 50, valueUsd: 8.32 })
    expect(out[1]).toMatchObject({ contract: 'Z', title: 'Kalshi title', bots: [], placedAt: null, valueUsd: null })
  })

  it('adds open paper trades after real money, and leaves settled ones out', () => {
    const out = openTrades(
      [{ venue: 'kalshi', contract: 'A', side: 'yes', contracts: 1, costUsd: 0.5 }],
      [
        t({ venue: 'paper', contract: 'P1', createdAt: 900, filledContracts: 4, costUsd: 2 }),
        t({ venue: 'paper', contract: 'P2', pnlUsd: 1.2 }),
        t({ venue: 'paper', contract: 'P3', status: 'resting', filledContracts: 0 })
      ]
    )
    expect(out.map((x) => `${x.venue}:${x.contract}`)).toEqual(['kalshi:A', 'paper:P1'])
    expect(out[1]).toMatchObject({ contracts: 4, costUsd: 2, valueUsd: null })
  })
})
