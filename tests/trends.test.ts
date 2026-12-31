import { describe, expect, it } from 'vitest'
import { evaluate, type GateContext } from '../src/main/rules/gates'
import { sameBetAs } from '../src/main/rules/stance'
import { DEFAULT_ACCOUNT, defaultBot } from '../src/shared/ruleset'
import { AccountSettings, BotSettings } from '../src/shared/schema'
import { botSentence } from '../src/shared/sentence'
import type { Signal } from '../src/shared/signal'
import { trendBook, trendKeys, trendOf, trendStat } from '../src/shared/trends'

// Made up trades in the shape of ledger tickets.
const trade = (o: { contract?: string; title?: string; quarter?: string; over?: boolean; pnl: number; n?: number; lane?: string; paper?: boolean; legs?: unknown[] }) => ({
  contract: o.contract ?? 'KXNBAPTS-99JAN01AAABBB-AAAPLAYER1-15', title: o.title ?? 'AAA @ BBB Player One over 14.5 points',
  filledContracts: o.n ?? 5, avgFillC: 60, pnlUsd: o.pnl, venue: o.paper ? 'paper' : 'kalshi', legs: o.legs,
  play: { sport: 'NBA' as const, lane: (o.lane ?? 'PROP') as 'PROP', phase: 'live' as const, quarter: (o.quarter ?? 'Q3') as 'Q3', propOver: o.over ?? true }
})
const facts = (o: { contract?: string; quarter?: string; over?: boolean } = {}) => ({
  sport: 'NBA', lane: 'PROP', phase: 'live' as const, quarter: o.quarter ?? 'Q3', propOver: o.over ?? true,
  contract: o.contract ?? 'KXNBAPTS-99JAN01AAABBB-AAAPLAYER2-20', title: 'AAA @ BBB Player Two over 19.5 points'
})
// n trades of which `won` win $2 (5 at 60c) and the rest lose $3.
const record = (n: number, won: number, o: Partial<Parameters<typeof trade>[0]> = {}) =>
  Array.from({ length: n }, (_, i) => trade({ ...o, pnl: i < won ? 2 : -3 }))

describe('proven trends (2026-12-20)', () => {
  it('reads the stat from the series, the protected series too, and from the title off Kalshi', () => {
    expect(trendStat('KXNBAPTS-99JAN01AAABBB-X-15', '', 'NBA')).toBe('PTS')
    expect(trendStat('KXNBAREBPROT-99JAN01AAABBB-X-8', '', 'NBA')).toBe('REB')
    expect(trendStat('KXNFLRECYDS-99JAN01AAABBB-X-30', '', 'NFL')).toBe('RECYDS')
    expect(trendStat('novig-123', 'AAA @ BBB X under 5.5 assists', 'NBA')).toBe('AST')
    expect(trendKeys(facts())).toEqual(['NBA PTS over Q3', 'NBA PTS over'])
    expect(trendKeys({ ...facts(), lane: 'SPREAD' })).toEqual(['NBA live SPREAD Q3', 'NBA live SPREAD'])
    expect(trendKeys({ ...facts(), lane: 'COMBO' })).toBeNull()
  })

  it('proves a kind with 30 trades that made money by one standard error, paper counted', () => {
    // 24 of 30 won: +$0.20 a contract on average, well clear.
    const book = trendBook([...record(20, 16), ...record(10, 8, { paper: true, pnl: 0 })])
    const v = trendOf(book, facts())!
    expect(v).toMatchObject({ key: 'NBA PTS over Q3', n: 30, proven: true })
    expect(v.perContractC).toBeCloseTo(20, 6)
  })

  it('does not prove a losing kind, a coin flip, or one with too few trades', () => {
    expect(trendOf(trendBook(record(40, 20)), facts())!.proven).toBe(false)
    expect(trendOf(trendBook(record(40, 25)), facts())!.proven).toBe(false) // +$0.025 a contract, 0.3 standard errors
    expect(trendOf(trendBook(record(29, 29)), facts())).toBeNull()
  })

  it('falls back to the stat and side over every quarter when the quarter has too few', () => {
    const book = trendBook([...record(20, 18, { quarter: 'Q2' }), ...record(15, 13, { quarter: 'Q3' })])
    expect(trendOf(book, facts())).toMatchObject({ key: 'NBA PTS over', n: 35, proven: true })
    // Unders are their own kind.
    expect(trendOf(book, facts({ over: false }))).toBeNull()
  })

  it('counts each game once: many trades on few games prove nothing (2026-12-20)', () => {
    // 40 trades, 30 of them winners, all on 4 games: by trade this is proven,
    // by game it has too few games.
    const few = record(40, 30).map((t, i) => ({ ...t, gameId: `g${i % 4}` }))
    expect(trendOf(trendBook(few), facts())).toMatchObject({ n: 40, games: 4, proven: false })
    // Spread over 40 games it is proven.
    const wide = record(40, 30).map((t, i) => ({ ...t, gameId: `g${i}` }))
    expect(trendOf(trendBook(wide), facts())).toMatchObject({ games: 40, proven: true })
    // Games that win or lose as a block: 20 games of 3 winners, 20 of 3 losers
    // (+$2 against -$3) is a loser by game whatever the trade count.
    const blocks = Array.from({ length: 120 }, (_, i) => trade({ pnl: Math.floor(i / 3) % 2 ? -3 : 2 })).map((t, i) => ({ ...t, gameId: `b${Math.floor(i / 3)}` }))
    expect(trendOf(trendBook(blocks), facts())).toMatchObject({ games: 40, proven: false })
  })

  it('leaves out combos and unsettled trades', () => {
    const book = trendBook([...record(30, 30, { legs: [{}] }), { ...trade({ pnl: 2 }), pnlUsd: null }])
    expect(book.size).toBe(0)
  })
})

describe('one bet under two names (2026-12-20)', () => {
  it('YES on one team to win is NO on the other, and nothing else is', () => {
    const held = [{ contract: 'KXNFLGAME-99JAN01AAABBB-AAA', side: 'yes' as const }]
    expect(sameBetAs({ contract: 'KXNFLGAME-99JAN01AAABBB-BBB', side: 'no' }, held)).toEqual(held[0])
    expect(sameBetAs({ contract: 'KXNFLGAME-99JAN01AAABBB-AAA', side: 'yes' }, held)).toEqual(held[0])
    // The other way round is a bet against it, not the same bet.
    expect(sameBetAs({ contract: 'KXNFLGAME-99JAN01AAABBB-BBB', side: 'yes' }, held)).toBeNull()
    // Another game, and spread rungs, are their own bets.
    expect(sameBetAs({ contract: 'KXNFLGAME-99JAN01CCCDDD-DDD', side: 'no' }, held)).toBeNull()
    expect(sameBetAs({ contract: 'KXNBASPREAD-99JAN01AAABBB-BBB6', side: 'no' }, [{ contract: 'KXNBASPREAD-99JAN01AAABBB-AAA3', side: 'yes' }])).toBeNull()
  })
})

describe('a flat bot that doubles on proven trends', () => {
  const ctx = (trend: GateContext['trend']): GateContext => ({ now: 0, venues: { kalshi: { balanceUsd: 200, equityUsd: 200 } }, keyed: ['kalshi'], openMarketKeys: new Set(), gamePositions: [], gameExposureUsd: 0, accountOpenExposureUsd: 0, botDailyPnlUsd: 0, accountDailyPnlUsd: 0, botTradesToday: 0, trend })
  const contract = 'KXNBAPTS-99JAN01AAABBB-AAAPLAYER1-15'
  const play: Signal = {
    key: `nba:g1:PROP:${contract}`, sport: 'NBA', lane: 'PROP', phase: 'live', gameId: 'g1', title: 'AAA @ BBB Player One over 14.5 points',
    signalType: 'BUY_OVER', explicitSide: 'yes', ourP: 0.66, marketP: 0.5, edgePp: 16, label: 'PRICE_GAP', kelly: null, trigger: false, measured: false,
    clock: { period: 3, secondsRemaining: 1500, overtime: false }, quotes: [{ venue: 'kalshi', contract, side: 'yes', ask: 0.5, askSize: 100, priceAgeS: 2 }],
    prop: { line: 14.5, soFar: 8, over: true, teamLead: null, rank: 3, liveModel: 'c2', pricedAt: 0, statsAt: 0 }, why: null, receivedAt: 0
  }
  const bot = (on: boolean) => {
    const b = defaultBot('b', 'Props'); b.enabled = true; b.mode = 'live'; b.market.sports = ['NBA']; b.market.lanes = ['PROP']; b.market.venues = ['kalshi']
    b.entry.priceBandC = [40, 92]; b.entry.minEdgePp = 3; b.entry.maxEdgePp = null
    b.size.sizing = 'flat'; b.size.maxTradeUsd = 5; b.size.doubleOnTrends = on
    return b
  }
  const proven = { key: 'NBA PTS over Q3', n: 66, games: 39, perContractC: 8, z: 1.9, proven: true }

  it('doubles one play a game, flat on the rest of that game', () => {
    const first = evaluate(play, bot(true), DEFAULT_ACCOUNT, ctx(proven))
    expect(first).toMatchObject({ kind: 'trade', contracts: 20, doubled: true })
    const second = evaluate(play, bot(true), DEFAULT_ACCOUNT, { ...ctx(proven), trendDoubledOnGame: true })
    expect(second).toMatchObject({ kind: 'trade', contracts: 10 })
    expect((second as { doubled?: true }).doubled).toBeUndefined()
    expect((second as { audit: string[] }).audit.join(' ')).toContain('already has its doubled play')
  })

  it('is off by default, so every bot loads unchanged', () => {
    expect(defaultBot('x', 'X').size.doubleOnTrends).toBe(false)
    const old = defaultBot('old', 'Old') as Record<string, any>
    delete old.size.doubleOnTrends
    expect(BotSettings.parse(old).size.doubleOnTrends).toBe(false)
  })

  it('stakes twice the flat amount on a proven trend, the flat amount otherwise', () => {
    expect(evaluate(play, bot(true), DEFAULT_ACCOUNT, ctx(proven))).toMatchObject({ kind: 'trade', contracts: 20, costUsd: 10 })
    expect(evaluate(play, bot(true), DEFAULT_ACCOUNT, ctx({ ...proven, z: 0.4, proven: false }))).toMatchObject({ kind: 'trade', contracts: 10, costUsd: 5 })
    expect(evaluate(play, bot(true), DEFAULT_ACCOUNT, ctx(null))).toMatchObject({ kind: 'trade', contracts: 10 })
    expect(evaluate(play, bot(false), DEFAULT_ACCOUNT, ctx(proven))).toMatchObject({ kind: 'trade', contracts: 10 })
  })

  it('holds one game across every live bot to the account share (2026-12-20)', () => {
    const acct = { ...DEFAULT_ACCOUNT, accountMaxOpenExposureUsd: 500 }
    // $200 account, 10%: $20 on the game. $12 held by other bots + $5 fits,
    // $16 + $5 does not; a paper bot is never held to it; 0 switches it off.
    expect(evaluate(play, bot(false), acct, { ...ctx(null), accountGameExposureUsd: 12 })).toMatchObject({ kind: 'trade' })
    expect(evaluate(play, bot(false), acct, { ...ctx(null), accountGameExposureUsd: 16 })).toMatchObject({ kind: 'skip', gate: 'account_game_cap' })
    const paper = bot(false); paper.mode = 'paper'
    expect(evaluate(play, paper, acct, { ...ctx(null), accountGameExposureUsd: 16 }).kind).toBe('trade')
    expect(evaluate(play, bot(false), { ...acct, accountMaxGamePct: 0 }, { ...ctx(null), accountGameExposureUsd: 16 }).kind).toBe('trade')
    // Old account files load with 10%.
    const old = { ...DEFAULT_ACCOUNT } as Record<string, unknown>; delete old.accountMaxGamePct
    expect(AccountSettings.parse(old).accountMaxGamePct).toBe(0.1)
  })

  it('never buys a bet another live bot holds, under any name (2026-12-20)', () => {
    const acct = { ...DEFAULT_ACCOUNT, accountMaxOpenExposureUsd: 500 }
    const held = [{ contract, side: 'yes' as const, botName: 'Other' }]
    expect(evaluate(play, bot(false), acct, { ...ctx(null), othersLivePositions: held })).toMatchObject({ kind: 'skip', gate: 'held_by_other_bot' })
    // Another bot on the other side is not this bet, so this check lets it by.
    const other = evaluate(play, bot(false), acct, { ...ctx(null), othersLivePositions: [{ ...held[0]!, side: 'no' }] })
    expect((other as { gate?: string }).gate).not.toBe('held_by_other_bot')
  })

  it('still answers to the game cap, and the sentence says it', () => {
    expect(evaluate(play, bot(true), DEFAULT_ACCOUNT, { ...ctx(proven), gameExposureUsd: 64 })).toMatchObject({ kind: 'skip', gate: 'game_cap' })
    expect(botSentence(bot(true))).toContain('$5 a trade, $10 on a proven trend')
  })
})
