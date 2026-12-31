import { describe, expect, it } from 'vitest'
import { grade, missedContract, nightlyReport, propQuarterSection, seenPlays, smallWinsSection, tally, uniquePlays, type NightMissed, type NightTicket } from '../src/main/report/nightly'

// Made up, in the shape of the app's ledger and missed files.
const at = (h: number, day = 2): number => new Date(2099, 1, day, h).getTime()
const ticket = (o: Partial<NightTicket> = {}): NightTicket => ({
  id: Math.random().toString(36).slice(2), botId: 'b1', botName: 'Bot One', title: 'AWY @ HOM HOM to win', contract: 'KXNBAGAME-99FEB02AWYHOM-HOM',
  side: 'yes', venue: 'kalshi', status: 'settled', filledContracts: 10, avgFillC: 60, limitPriceC: 60, costUsd: 6, feeUsd: 0.17,
  pnlUsd: 3.83, evCents: 2, createdAt: at(20), error: null, gameId: 'g1', signalKey: 'nba:g1:MONEYLINE:home',
  play: { sport: 'NBA', lane: 'MONEYLINE', phase: 'live', label: 'PRICE_GAP', hot: false, measured: false, edgePp: 6, ourP: 0.66, quarter: 'Q2' },
  ...o
})
const missed = (o: Partial<NightMissed> & { marketP?: number; ourP?: number; propOver?: boolean } = {}): NightMissed => ({
  at: at(21), botId: 'b1', gate: 'min_edge', detail: '', signalKey: 'nba:g1:PROP:KXNBAPTS-99FEB02AWYHOM-HOMX1-20', title: 'X over 19.5 points',
  play: { sport: 'NBA', lane: 'PROP', phase: 'live', label: 'PRICE_GAP', hot: false, measured: false, edgePp: 1, ourP: o.ourP ?? 0.55, marketP: o.marketP ?? 0.5, quarter: 'Q2', propOver: o.propOver ?? true },
  ...o
})

describe('what a passed over play was', () => {
  it('reads the contract and side from the key, the title or over and under', () => {
    expect(missedContract(missed())).toEqual({ contract: 'KXNBAPTS-99FEB02AWYHOM-HOMX1-20', side: 'yes' })
    expect(missedContract(missed({ propOver: false }))).toEqual({ contract: 'KXNBAPTS-99FEB02AWYHOM-HOMX1-20', side: 'no' })
    expect(missedContract(missed({ signalKey: 'nfl:2026_13_A_B:MONEYLINE:KXNFLGAME-99FEB07AB-B:no' }))!.side).toBe('no')
  })

  it('finds an NBA moneyline through the game lines, and nothing without them', () => {
    const m = missed({ signalKey: 'nba:g1:MONEYLINE:away', title: 'AWY @ HOM AWY to win' })
    expect(missedContract(m)).toBeNull()
    expect(missedContract(m, { g1: { away: 'KXNBAGAME-99FEB02AWYHOM-AWY', home: 'KXNBAGAME-99FEB02AWYHOM-HOM' } })).toEqual({ contract: 'KXNBAGAME-99FEB02AWYHOM-AWY', side: 'yes' })
  })

  it('grades at the market price after the fee and skips what has not settled', () => {
    const rows = [missed(), missed({ signalKey: 'nba:g1:PROP:KXNBAPTS-99FEB02AWYHOM-HOMX2-25' })]
    const g = grade(rows, { 'KXNBAPTS-99FEB02AWYHOM-HOMX1-20': 'yes' })
    expect(g.n).toBe(1)
    // won 1 - 0.50 - 0.07 x 0.5 x 0.5
    expect(g.pnlPerContractC).toBeCloseTo(48.25, 2)
    expect(g.flatUsd).toBeCloseTo(10 * 0.4825, 3)
  })

  it('counts a play once per gate however many bots passed on it', () => {
    expect(uniquePlays([missed(), missed({ botId: 'b2' }), missed({ gate: 'min_chance' })])).toHaveLength(2)
  })

  it('keeps one look per play and quarter for the market comparison', () => {
    const r = { 'KXNBAPTS-99FEB02AWYHOM-HOMX1-20': 'no' as const }
    const s = seenPlays([missed(), missed({ gate: 'min_chance' }), missed({ play: { ...missed().play, quarter: 'Q3' } })], r)
    expect(s).toHaveLength(2)
    expect(s[0]).toMatchObject({ won: 0, p: 0.5, ours: 0.55 })
  })
})

describe('the night', () => {
  it('counts only filled orders as trades and adds up the EV the bots expected', () => {
    const x = tally([ticket(), ticket({ status: 'cancelled', filledContracts: 0, pnlUsd: null }), ticket({ pnlUsd: -6.17 })])
    expect(x).toMatchObject({ placed: 3, filled: 2, settled: 2, won: 1, stakedUsd: 12 })
    expect(x.pnlUsd).toBeCloseTo(-2.34, 2)
    expect(x.expectedUsd).toBeCloseTo(0.4, 2)
  })

  it('writes every section, paper and live apart, and keeps out of other nights', () => {
    const md = nightlyReport({
      day: '2099-02-02',
      tickets: [ticket(), ticket({ venue: 'paper', botName: 'Paper One' }), ticket({ createdAt: at(20, 1), pnlUsd: -6.17 }), ticket({ createdAt: at(2, 3), pnlUsd: 100 })],
      skips: [{ at: at(21), botId: 'b1', gate: 'no_venue', detail: 'kalshi:ev 0.2c, novig:stale' }, { at: at(21), botId: 'b2', gate: 'no_venue', detail: 'no contract on this signal' }],
      notes: [{ at: at(19), botId: 'b1', text: 'Bot One: market.venues kalshi -> kalshi/novig' }],
      missed: { '2099-02-02': [missed()] },
      arbs: [],
      results: { 'KXNBAPTS-99FEB02AWYHOM-HOMX1-20': 'yes' }
    })
    for (const h of ['## Night over night', '## Each bot tonight', '## Every bot, all nights', '## Trends and blips', '## Our chance against what happened', '## Errors and problems tonight', '## What the bots passed over', '## Novig', '## Arb scanner', '## In game moneylines']) expect(md).toContain(h)
    // 2 AM on the 3rd is still the night of the 2nd: two live trades tonight.
    expect(md).toContain('Live settled 2 trades for +$103.83')
    expect(md).toContain('| novig:stale | 1 |')
    expect(md).toContain('Plays that reached a bot with no contract (an error to fix): 1, b2 1.')
    expect(md).toContain('* Bot One: market.venues kalshi -> kalshi/novig')
  })
})

describe('small wins and partial fills', () => {
  const day = (t: { createdAt: number }): string => new Date(t.createdAt).getDate() === 2 ? '2099-02-02' : '2099-02-01'
  it('bands by what a win pays, counts wins to cover a miss, and lists tonight misses', () => {
    const md = smallWinsSection([
      // 5 at 88c pays $0.60 to win; three wins and a miss of $4.40.
      ticket({ filledContracts: 5, avgFillC: 88, pnlUsd: 0.6 }), ticket({ filledContracts: 5, avgFillC: 88, pnlUsd: 0.6 }),
      ticket({ filledContracts: 5, avgFillC: 88, pnlUsd: 0.6, createdAt: at(20, 1) }),
      ticket({ filledContracts: 5, avgFillC: 88, pnlUsd: -4.4, title: 'X under 14.5 points' }),
      // Asked for 8, got 1: a partial fill.
      ticket({ filledContracts: 1, avgFillC: 61, contracts: 8, pnlUsd: -0.61, title: 'Y under 9.5 rebounds' }),
      ticket()
    ], '2099-02-02', day).join('\n')
    expect(md).toContain('| $0.50 to $1 | 4 | 3-1 | 75% | 88c | $18 | +$1.80 | -$4.40 | -$2.60 | $0.60 | $4.40 | 7.3 | 2-1 -$3.20 |')
    expect(md).toContain('Partial fills, the book giving under half of what the bot asked: 1 tonight for -$0.61 on $0.61 staked; 1 on record for -$0.61.')
    expect(md).toContain('| Bot One | X under 14.5 points | 5 at 88c | $0.60 | -$4.40 |')
    expect(md).toContain('| Bot One | Y under 9.5 rebounds | 1 at 61c (asked 8) | $0.39 | -$0.61 |')
  })
})

describe('NBA props by stat, side and quarter', () => {
  const prop = (contract: string, side: 'yes' | 'no', quarter: 'Q2' | 'Q3', pnlUsd: number, liveModel: string | null, h = 20): NightTicket => ticket({
    contract, side, pnlUsd, createdAt: at(h), signalKey: `nba:g1:PROP:${contract}`, filledContracts: 10, avgFillC: 50,
    play: { sport: 'NBA', lane: 'PROP', phase: 'live', label: 'PRICE_GAP', hot: false, measured: false, edgePp: 5, ourP: 0.6, quarter, ...(liveModel ? { trail: { liveModel } as never } : {}) }
  })

  it('splits trades by stat, side and quarter, on the newest model and on every model', () => {
    const md = propQuarterSection([
      prop('KXNBAPTS-99FEB02AWYHOM-HOMX1-20', 'no', 'Q3', 2, 'c2'),
      prop('KXNBAPTS-99FEB02AWYHOM-HOMX1-20', 'no', 'Q3', -5, null, 18),
      prop('KXNBAREB-99FEB02AWYHOM-HOMX1-8', 'yes', 'Q2', -5, 'c2')
    ], [], {}).join('\n')
    expect(md).toContain('### Trades on the current live model (c2, from 2099-02-02)')
    // On c2: $2 on $5 staked, one trade.
    expect(md).toMatch(/\| Points under \|  \|  \|  \| 40% of 1 \(\+\$2\.00\) \|/)
    expect(md).toContain('| Rebounds over |  |  | -100% of 1 (-$5.00) |')
    // Every model: the older Q3 under too, -$3 on $10.
    expect(md).toContain('-30% of 2 (-$3.00)')
  })

  it('grades passed over 3+ edge plays once per contract, side and quarter', () => {
    const big = (q: 'Q2' | 'Q3', gate = 'min_edge'): NightMissed => missed({ gate, play: { ...missed().play, edgePp: 4, marketP: 0.5, quarter: q } })
    const md = propQuarterSection([prop('KXNBAAST-99FEB02AWYHOM-HOMX1-4', 'yes', 'Q2', 1, null)], [big('Q2'), big('Q2', 'min_chance'), big('Q3'), missed()], { 'KXNBAPTS-99FEB02AWYHOM-HOMX1-20': 'yes' }).join('\n')
    expect(md).toContain('| Points over |  |  | 48.3c of 1 at 50c | 48.3c of 1 at 50c |  |')
  })

  it('writes nothing without prop trades', () => {
    expect(propQuarterSection([ticket()], [], {})).toEqual([])
  })
})
