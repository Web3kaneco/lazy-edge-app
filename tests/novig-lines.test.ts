import { describe, expect, it } from 'vitest'
import { attachNovigGameQuotes, kalshiLine } from '../src/main/data/novigLines'
import { evaluate, type GateContext } from '../src/main/rules/gates'
import { kalshiTwin, opposedBy } from '../src/main/rules/stance'
import { heldContract } from '../src/main/store/ledger'
import { DEFAULT_ACCOUNT, defaultBot } from '../src/shared/ruleset'
import type { Signal } from '../src/shared/signal'

// Made up, in the shape of a real /v1/nba/novig row from 2 December 2026.
const side = (ask: number, id: string) => ({ bid: Math.round((ask - 0.01) * 1000) / 1000, ask, ask_size: 500, outcome_id: id })
const game = (o: Record<string, unknown> = {}) => ({
  game_id: 'g1', novig_age_s: 2,
  moneyline: { home: side(0.6, 'ml-home'), away: side(0.42, 'ml-away') },
  spreads: [
    { home_line: -5.5, home: side(0.5, 'sp-home-m5.5'), away: side(0.52, 'sp-away-p5.5') },
    { home_line: 5.5, home: side(0.8, 'sp-home-p5.5'), away: side(0.22, 'sp-away-m5.5') }
  ],
  totals: [{ line: 219.5, over: side(0.5, 'tot-over'), under: side(0.52, 'tot-under') }],
  ...o
})

const sig = (lane: Signal['lane'], ticker: string, s: 'yes' | 'no', title: string, sport: Signal['sport'] = 'NBA', askC = 70, ourP = 0.8): Signal => ({
  key: `k:${ticker}:${s}`, sport, lane, phase: 'live', gameId: 'g1', title,
  signalType: 'x', explicitSide: s, ourP, marketP: askC / 100, edgePp: ourP * 100 - askC, label: 'PRICE_GAP', kelly: null, trigger: true, measured: false,
  clock: { period: 3, secondsRemaining: 1000, overtime: false },
  quotes: [{ venue: 'kalshi', contract: ticker, side: s, ask: askC / 100, askSize: 100, priceAgeS: 2 }],
  why: null, receivedAt: 0
})

describe('Kalshi game line tickers', () => {
  it('reads team, home or away and the line, N − 0.5 as Kalshi strikes it', () => {
    expect(kalshiLine('KXNBAGAME-99JAN27MIANYK-NYK')).toEqual({ kind: 'MONEYLINE', home: true })
    expect(kalshiLine('KXNBAGAME-99JAN27MIANYK-MIA')).toEqual({ kind: 'MONEYLINE', home: false })
    expect(kalshiLine('KXNBASPREAD-99JAN27MIANYK-MIA6')).toEqual({ kind: 'SPREAD', home: false, line: 5.5 })
    expect(kalshiLine('KXNFLSPREAD-99JAN29BALHOU-HOU7')).toEqual({ kind: 'SPREAD', home: true, line: 6.5 })
    expect(kalshiLine('KXNFLTOTAL-99JAN29ATLMIN-42')).toEqual({ kind: 'TOTAL', line: 41.5 })
    // Codes that share letters still place the team when only one reading fits.
    expect(kalshiLine('KXNFLSPREAD-99JAN29LALAC-LA3')).toEqual({ kind: 'SPREAD', home: false, line: 2.5 })
    expect(kalshiLine('KXNFLSPREAD-99JAN29LALAC-LAC3')).toEqual({ kind: 'SPREAD', home: true, line: 2.5 })
    // LAC away at LA: "LA" could open or close the codes, so it is refused.
    expect(kalshiLine('KXNFLSPREAD-99JAN29LACLA-LA3')).toBeNull()
  })

  it('refuses anything else, and a team it cannot place', () => {
    expect(kalshiLine('KXNBAPTS-99JAN27MIANYK-JBUTLER-20')).toBeNull()
    expect(kalshiLine('KXMVECROSSCATEGORY-S2026ABC-DEF')).toBeNull()
    expect(kalshiLine('KXNBAGAME-99JAN27MIANYK-BOS')).toBeNull()
  })
})

describe('Novig on game lines', () => {
  it('matches the exact outcome for each contract and side', () => {
    const cases: [Signal, string][] = [
      [sig('MONEYLINE', 'KXNBAGAME-99JAN27AWYHOM-HOM', 'yes', 'AWY @ HOM HOM to win'), 'ml-home'],
      [sig('MONEYLINE', 'KXNBAGAME-99JAN27AWYHOM-HOM', 'no', 'NO: HOM wins'), 'ml-away'],
      [sig('MONEYLINE', 'KXNBAGAME-99JAN27AWYHOM-AWY', 'yes', 'AWY to win'), 'ml-away'],
      // Home by over 5.5: home at −5.5; not by over 5.5: away at +5.5.
      [sig('SPREAD', 'KXNBASPREAD-99JAN27AWYHOM-HOM6', 'yes', 'HOM by over 5.5'), 'sp-home-m5.5'],
      [sig('SPREAD', 'KXNBASPREAD-99JAN27AWYHOM-HOM6', 'no', 'HOM not by over 5.5'), 'sp-away-p5.5'],
      // Away by over 5.5: away at −5.5, the row whose home line is +5.5.
      [sig('SPREAD', 'KXNBASPREAD-99JAN27AWYHOM-AWY6', 'yes', 'AWY by over 5.5'), 'sp-away-m5.5'],
      [sig('SPREAD', 'KXNBASPREAD-99JAN27AWYHOM-AWY6', 'no', 'AWY not by over 5.5'), 'sp-home-p5.5'],
      [sig('TOTAL', 'KXNBATOTAL-99JAN27AWYHOM-220', 'yes', 'Over 219.5'), 'tot-over'],
      [sig('TOTAL', 'KXNBATOTAL-99JAN27AWYHOM-220', 'no', 'Under 219.5'), 'tot-under']
    ]
    for (const [s, id] of cases) {
      expect(attachNovigGameQuotes([s], [game()], 'NBA')).toBe(1)
      expect(s.quotes[1]).toMatchObject({ venue: 'novig', contract: id, side: s.quotes[0]!.side, priceAgeS: 2 })
    }
  })

  it('adds nothing without the same line, game or sport, and never twice', () => {
    expect(attachNovigGameQuotes([sig('TOTAL', 'KXNBATOTAL-99JAN27AWYHOM-221', 'yes', 'Over 220.5')], [game()], 'NBA')).toBe(0)
    expect(attachNovigGameQuotes([sig('SPREAD', 'KXNBASPREAD-99JAN27AWYHOM-HOM4', 'yes', 'HOM by over 3.5')], [game()], 'NBA')).toBe(0)
    expect(attachNovigGameQuotes([sig('TOTAL', 'KXNBATOTAL-99JAN27AWYHOM-220', 'yes', 'Over 219.5')], [game({ game_id: 'other' })], 'NBA')).toBe(0)
    expect(attachNovigGameQuotes([sig('TOTAL', 'KXNBATOTAL-99JAN27AWYHOM-220', 'yes', 'Over 219.5')], [game()], 'NFL')).toBe(0)
    const s = sig('TOTAL', 'KXNBATOTAL-99JAN27AWYHOM-220', 'yes', 'Over 219.5')
    attachNovigGameQuotes([s], [game()], 'NBA')
    expect(attachNovigGameQuotes([s], [game()], 'NBA')).toBe(0)
  })

  it('refuses a title that names a different line than the ticker', () => {
    expect(attachNovigGameQuotes([sig('TOTAL', 'KXNBATOTAL-99JAN27AWYHOM-220', 'yes', 'Over 221.5')], [game()], 'NBA')).toBe(0)
  })

  it('never matches an NFL moneyline no, which a tie would settle differently', () => {
    expect(attachNovigGameQuotes([sig('MONEYLINE', 'KXNFLGAME-99JAN27AWYHOM-HOM', 'no', 'NO: HOM wins', 'NFL')], [game()], 'NFL')).toBe(0)
    expect(attachNovigGameQuotes([sig('MONEYLINE', 'KXNFLGAME-99JAN27AWYHOM-HOM', 'yes', 'HOM to win', 'NFL')], [game()], 'NFL')).toBe(1)
  })

  it('a Novig trade counts as its Kalshi twin, so the bot never holds both sides', () => {
    const s = sig('SPREAD', 'KXNBASPREAD-99JAN27AWYHOM-AWY6', 'yes', 'AWY by over 5.5')
    attachNovigGameQuotes([s], [game()], 'NBA')
    const twin = kalshiTwin(s, { venue: 'novig', priceSource: 'novig', side: 'yes' })
    expect(twin).toBe('KXNBASPREAD-99JAN27AWYHOM-AWY6')
    expect(kalshiTwin(s, { venue: 'kalshi', priceSource: 'kalshi', side: 'yes' })).toBeNull()
    // The ticket keeps the Novig outcome to settle; the guards read the twin.
    expect(heldContract({ contract: 'sp-away-m5.5', market: twin! })).toBe(twin)
    expect(heldContract({ contract: 'KXNBAGAME-99JAN27AWYHOM-HOM' })).toBe('KXNBAGAME-99JAN27AWYHOM-HOM')
    // Held: AWY by over 5.5 (bought on Novig). The other side of that market,
    // and HOM to win, both bet against it.
    const held = [{ contract: heldContract({ contract: 'sp-away-m5.5', market: twin! }), side: 'yes' as const }]
    expect(opposedBy({ contract: 'KXNBASPREAD-99JAN27AWYHOM-AWY6', side: 'no' }, held)).not.toBeNull()
    expect(opposedBy({ contract: 'KXNBAGAME-99JAN27AWYHOM-HOM', side: 'yes' }, held)).not.toBeNull()
    expect(opposedBy({ contract: 'KXNBAGAME-99JAN27AWYHOM-AWY', side: 'yes' }, held)).toBeNull()
  })

  it('a live bot buys where it is cheaper after fees; a paper bot prices off Kalshi only', () => {
    const ctx: GateContext = {
      now: 0, venues: { paper: { balanceUsd: 1000, equityUsd: 1000 }, kalshi: { balanceUsd: 200, equityUsd: 200 }, novig: { balanceUsd: 50, equityUsd: 50 } },
      keyed: ['kalshi', 'novig'], openMarketKeys: new Set(), gamePositions: [], gameExposureUsd: 0, accountOpenExposureUsd: 0, novigOpenUsd: 0, botDailyPnlUsd: 0, accountDailyPnlUsd: 0, botTradesToday: 0
    }
    const bot = (mode: 'live' | 'paper') => {
      const b = defaultBot('b', 'Lines'); b.enabled = true; b.mode = mode; b.market.sports = ['NBA']; b.market.lanes = ['TOTAL']; b.market.venues = ['kalshi', 'novig']
      b.entry.priceBandC = [10, 92]; b.entry.minEdgePp = 3; b.size.sizing = 'flat'; b.size.maxTradeUsd = 10; b.size.minTradeUsd = 1
      return b
    }
    const live = sig('TOTAL', 'KXNBATOTAL-99JAN27AWYHOM-220', 'yes', 'Over 219.5', 'NBA', 60, 0.7)
    attachNovigGameQuotes([live], [game()], 'NBA')
    const d = evaluate(live, bot('live'), DEFAULT_ACCOUNT, ctx)
    expect(d).toMatchObject({ kind: 'trade', venue: 'novig', contract: 'tot-over', limitPriceC: 50 })
    // The ticket shows both prices it weighed, not only the winner.
    const compared = (d as { audit: string[] }).audit.find((a) => a.startsWith('compared '))
    expect(compared).toMatch(/kalshi 60\.0c ev .*novig 50\.0c ev /)
    const paper = sig('TOTAL', 'KXNBATOTAL-99JAN27AWYHOM-220', 'yes', 'Over 219.5', 'NBA', 60, 0.7)
    attachNovigGameQuotes([paper], [game()], 'NBA')
    expect(evaluate(paper, bot('paper'), DEFAULT_ACCOUNT, ctx)).toMatchObject({ kind: 'trade', priceSource: 'kalshi' })
  })
})
