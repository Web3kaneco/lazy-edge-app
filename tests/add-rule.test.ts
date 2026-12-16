import { describe, expect, it } from 'vitest'
import { evaluate, preGates, type GateContext } from '../src/main/rules/gates'
import { levelFor, moneyChanges } from '../src/shared/levels'
import { DEFAULT_ACCOUNT, defaultBot } from '../src/shared/ruleset'
import { BotSettings } from '../src/shared/schema'
import { botSentence } from '../src/shared/sentence'
import type { Signal } from '../src/shared/signal'

// Made up: an in game moneyline on our pick, ATL style. The bot bought the same
// contract before the game and still holds it.
const NOW = 1_000_000
const CONTRACT = 'KXNBAGAME-99JAN01AAABBB-BBB'
const held = { contract: CONTRACT, side: 'yes' as const }
const ctx = (over: Partial<GateContext> = {}): GateContext => ({
  now: NOW, venues: { kalshi: { balanceUsd: 200, equityUsd: 200 } }, keyed: ['kalshi'],
  openMarketKeys: new Set([CONTRACT, 'nba:g1:MONEYLINE:home']), gamePositions: [held], gameExposureUsd: 4.9, accountOpenExposureUsd: 4.9,
  botDailyPnlUsd: 0, accountDailyPnlUsd: 0, botTradesToday: 1, gameEntriesToday: 1, ...over
})
const live = (ourP: number, askC: number, period = 2, contract = CONTRACT): Signal => ({
  key: 'nba:g1:MONEYLINE:home', sport: 'NBA', lane: 'MONEYLINE', phase: 'live', gameId: 'g1', title: 'AAA @ BBB BBB to win',
  signalType: 'BUY', explicitSide: 'yes', ourP, marketP: askC / 100, edgePp: ourP * 100 - askC, label: 'PRICE_GAP', kelly: null, trigger: false, measured: false,
  clock: { period, secondsRemaining: 400, overtime: false }, startsAt: null, team: { lead: 4, winP: ourP },
  quotes: [{ venue: 'kalshi', contract, side: 'yes', ask: askC / 100, askSize: 100, bid: (askC - 1) / 100, priceAgeS: 1 }],
  why: null, receivedAt: 0
})
// The confident picks bot as it is set, with or without the add rule.
const bot = (add = true): BotSettings => {
  const b = defaultBot('k', 'Confident Picks'); b.enabled = true; b.mode = 'live'; b.market.sports = ['NBA']; b.market.lanes = ['MONEYLINE']; b.market.phase = 'both'
  b.market.quarters = ['Q2', 'Q3', 'Q4']; b.entry.basis = 'pick'; b.entry.pickGapPp = 3; b.entry.maxEdgePp = 15; b.entry.priceBandC = [25, 92]
  b.entry.minChancePct = { pregame: 60, Q1: 60, Q2: 60, Q3: 60, Q4: 60 }; b.size.sizing = 'flat'; b.size.maxTradeUsd = 5
  b.guards.onePositionPerMarket = true; b.guards.oneEntryPerGame = true
  b.guards.add = add ? { maxPriceC: 59, minEdgePp: 5, quarters: ['Q2', 'Q3'], maxUsd: 3 } : null
  return b
}

describe('one add to a team the bot holds (2026-12-13)', () => {
  it('without the rule, a held team is refused as before', () => {
    expect(evaluate(live(0.61, 55), bot(false), DEFAULT_ACCOUNT, ctx())).toMatchObject({ kind: 'skip', gate: 'position_open' })
  })
  it('adds the ATL case: Q2, 55c, 6 points under our number, at most $3', () => {
    const d = evaluate(live(0.61, 55), bot(), DEFAULT_ACCOUNT, ctx())
    expect(d).toMatchObject({ kind: 'trade', limitPriceC: 55, contracts: 5, add: true })
    expect(d.kind === 'trade' && d.audit.some((l) => l.startsWith('add to the YES'))).toBe(true)
  })
  it('refuses an add priced above the cap, the 60 to 80c bucket that lost', () => {
    expect(evaluate(live(0.72, 66), bot(), DEFAULT_ACCOUNT, ctx())).toMatchObject({ kind: 'skip', gate: 'add_price' })
  })
  it('refuses an add with too little room under our number', () => {
    expect(evaluate(live(0.6, 56), bot(), DEFAULT_ACCOUNT, ctx())).toMatchObject({ kind: 'skip', gate: 'add_edge' })
  })
  it('adds only in its quarters', () => {
    expect(preGates(live(0.61, 55, 4), bot(), DEFAULT_ACCOUNT, ctx())).toMatchObject({ gate: 'add_quarter' })
  })
  it('adds once a game, counting an add still resting', () => {
    expect(preGates(live(0.61, 55), bot(), DEFAULT_ACCOUNT, ctx({ addsToday: 1, gameEntriesToday: 2 }))).toMatchObject({ gate: 'add_done' })
  })
  it('leaves every other play on the game to the guards', () => {
    // Another contract on the game: a new entry, so one entry a game holds.
    const other = { ...live(0.61, 55, 2, 'KXNBAGAME-99JAN01AAABBB-AAA'), key: 'nba:g1:MONEYLINE:away' }
    expect(preGates(other, bot(), DEFAULT_ACCOUNT, ctx())).toMatchObject({ gate: 'game_entered' })
    // A pregame play on the held contract is not an add either.
    const pre = { ...live(0.61, 55), phase: 'pregame' as const, clock: null, startsAt: NOW + 60_000 }
    expect(preGates(pre, bot(), DEFAULT_ACCOUNT, ctx())).toMatchObject({ gate: 'position_open' })
  })
  it('the other side of a held contract is never an add', () => {
    const no = live(0.61, 55); no.quotes = [{ ...no.quotes[0]!, side: 'no' }]; no.explicitSide = 'no'
    expect(preGates(no, bot(), DEFAULT_ACCOUNT, ctx())?.gate).not.toMatch(/^add_/)
  })
  it('older settings files read as no adds', () => {
    const b = bot(false) as Record<string, unknown> & BotSettings
    const { add: _drop, ...guards } = b.guards
    expect(BotSettings.parse({ ...b, guards }).guards.add).toBeNull()
  })
  it('switching adds on is money, so the AI never does it, and loosens a live bot', () => {
    expect(moneyChanges(bot(false), bot()).map((c) => c.field)).toEqual(['guards.add'])
    expect(levelFor(bot(false), bot()).level).toBe(3)
    expect(levelFor(bot(), bot(false)).level).toBe(2)
  })
  it('says so in the bot sentence', () => {
    expect(botSentence(bot())).toContain('Adds once a game to a team it holds, in Q2 and Q3, at 59c or less')
  })
})
