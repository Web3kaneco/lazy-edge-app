import { describe, expect, it } from 'vitest'
import { DEFAULT_ACCOUNT, defaultBot } from '@shared/ruleset'
import type { AccountSettings, BotSettings } from '@shared/schema'
import type { Signal } from '@shared/signal'
import { breakevenProb, evCents, kalshiFee } from '../src/main/rules/fees'
import { evaluate, type GateContext } from '../src/main/rules/gates'
import { resolveSide } from '../src/main/rules/side'

const NOW = Date.UTC(2026, 9, 24, 1, 0, 0)

function signal(over: Partial<Signal> = {}): Signal {
  return {
    key: 'nfl:g1:total:47.5:under',
    sport: 'NFL',
    lane: 'TOTAL',
    phase: 'pregame',
    gameId: 'g1',
    title: 'KC @ BUF under 47.5',
    signalType: 'BUY_UNDER',
    explicitSide: null,
    ourP: 0.6,
    marketP: 0.5,
    edgePp: 10,
    label: 'PRICE_GAP',
    kelly: null,
    trigger: false,
    measured: false,
    clock: null,
    quotes: [{ venue: 'kalshi', contract: 'KXNFLTOTAL-G1-47', side: 'no', ask: 0.5, askSize: 500, priceAgeS: 20 }],
    why: null,
    receivedAt: NOW,
    startsAt: NOW + 10 * 60_000,
    ...over
  }
}

function bot(over: (b: BotSettings) => void = () => {}): BotSettings {
  const b = defaultBot('b1', 'test')
  b.enabled = true
  b.market.venues = ['kalshi', 'polymarket']
  over(b)
  return b
}

function liveBot(over: (b: BotSettings) => void = () => {}): BotSettings {
  return bot((b) => { b.mode = 'live'; over(b) })
}

function account(over: (a: AccountSettings) => void = () => {}): AccountSettings {
  const a: AccountSettings = structuredClone(DEFAULT_ACCOUNT)
  over(a)
  return a
}

function ctx(over: Partial<GateContext> = {}): GateContext {
  return {
    now: NOW,
    keyed: ['kalshi', 'polymarket'],
    venues: {
      paper: { balanceUsd: 1000, equityUsd: 1000 },
      kalshi: { balanceUsd: 200, equityUsd: 200 },
      polymarket: { balanceUsd: 200, equityUsd: 200 }
    },
    openMarketKeys: new Set(),
    gamePositions: [],
    gameExposureUsd: 0,
    accountOpenExposureUsd: 0,
    botDailyPnlUsd: 0,
    accountDailyPnlUsd: 0,
    botTradesToday: 0,
    ...over
  }
}

describe('fees, ported from the server engine', () => {
  it('taker fee is 0.07 * p * (1 - p), peaking at 50c', () => {
    expect(kalshiFee(0.5)).toBeCloseTo(0.0175, 6)
    expect(kalshiFee(0.83)).toBeCloseTo(0.07 * 0.83 * 0.17, 6)
    expect(kalshiFee(0.83)).toBeLessThan(kalshiFee(0.5))
  })

  it('an 83c contract with a real 7pp edge beats a 50c one with the same edge', () => {
    expect(evCents(0.9, 0.83)).toBeGreaterThan(evCents(0.57, 0.5))
  })

  it('breakeven is the cost plus its fee', () => {
    expect(breakevenProb(0.5)).toBeCloseTo(0.5175, 6)
  })
})

describe('side table, fail closed', () => {
  it('BUY_UNDER is the NO side of the same strike, never YES (the inverted under)', () => {
    expect(resolveSide({ signalType: 'BUY_UNDER', explicitSide: null })).toBe('no')
    expect(resolveSide({ signalType: 'BUY_OVER', explicitSide: null })).toBe('yes')
  })

  it('moneyline sides are YES on their own tickers', () => {
    expect(resolveSide({ signalType: 'BUY_HOME', explicitSide: null })).toBe('yes')
    expect(resolveSide({ signalType: 'BUY_AWAY', explicitSide: null })).toBe('yes')
  })

  it('refuses a signal it does not recognise rather than guessing', () => {
    expect(resolveSide({ signalType: 'BUY_SOMETHING', explicitSide: null })).toBeNull()
    expect(resolveSide({ signalType: '', explicitSide: null })).toBeNull()
  })

  it('refuses when the API side and the table disagree', () => {
    expect(resolveSide({ signalType: 'BUY_UNDER', explicitSide: 'yes' })).toBeNull()
  })
})

describe('gates', () => {
  it('trades a clean signal and routes the UNDER as NO', () => {
    const d = evaluate(signal(), liveBot(), account(), ctx())
    expect(d.kind).toBe('trade')
    if (d.kind !== 'trade') return
    expect(d.side).toBe('no')
    expect(d.venue).toBe('kalshi')
  })

  it('an unrecognised signal never reaches an order', () => {
    const d = evaluate(signal({ signalType: 'BUY_MYSTERY' }), liveBot(), account(), ctx())
    expect(d).toMatchObject({ kind: 'skip', gate: 'side_unresolved' })
  })

  it('a lane the user did not enable cannot trade', () => {
    const d = evaluate(signal(), liveBot((b) => { b.market.lanes = ['MONEYLINE'] }), account(), ctx())
    expect(d).toMatchObject({ kind: 'skip', gate: 'lane_not_enabled' })
  })

  it('a null edge is no reading, never zero', () => {
    const d = evaluate(signal({ edgePp: null }), liveBot(), account(), ctx())
    expect(d).toMatchObject({ kind: 'skip', gate: 'no_reading' })
  })

  it('labels the API never ranks cannot be enabled into a trade', () => {
    const d = evaluate(signal({ label: 'ILLIQUID' }), liveBot(), account(), ctx())
    expect(d).toMatchObject({ kind: 'skip', gate: 'label_never_traded' })
  })

  it('the kill switch stops live bots and leaves paper running', () => {
    const halted = account((a) => { a.killSwitch = true })
    expect(evaluate(signal(), liveBot(), halted, ctx())).toMatchObject({ kind: 'skip', gate: 'kill_switch' })
    expect(evaluate(signal(), bot(), halted, ctx()).kind).toBe('trade')
  })

  it('locks out the final 90 seconds and overtime, and refuses an unknown clock', () => {
    const late = signal({ phase: 'live', clock: { period: 4, secondsRemaining: 60, overtime: false } })
    expect(evaluate(late, liveBot(), account(), ctx())).toMatchObject({ gate: 'final_seconds' })
    const ot = signal({ phase: 'live', clock: { period: 5, secondsRemaining: 500, overtime: true } })
    expect(evaluate(ot, liveBot(), account(), ctx())).toMatchObject({ gate: 'overtime' })
    expect(evaluate(signal({ phase: 'live', clock: null }), liveBot(), account(), ctx())).toMatchObject({ gate: 'clock_unknown' })
  })

  it('a stale price is refused', () => {
    const s = signal({ quotes: [{ venue: 'kalshi', contract: 'T', side: 'no', ask: 0.5, askSize: 10, priceAgeS: 400 }] })
    expect(evaluate(s, liveBot(), account(), ctx())).toMatchObject({ gate: 'no_venue' })
  })

  it('best price wins after fees, and an unfunded venue is skipped up front', () => {
    const s = signal({
      quotes: [
        { venue: 'kalshi', contract: 'K', side: 'no', ask: 0.5, askSize: 100, priceAgeS: 10 },
        { venue: 'polymarket', contract: 'P', side: 'no', ask: 0.46, askSize: 100, priceAgeS: 10 }
      ]
    })
    const funded = evaluate(s, liveBot(), account(), ctx())
    expect(funded).toMatchObject({ kind: 'trade', venue: 'polymarket' })

    const broke = ctx({ venues: { kalshi: { balanceUsd: 200, equityUsd: 200 }, polymarket: { balanceUsd: 0, equityUsd: 0 } } })
    expect(evaluate(s, liveBot(), account(), broke)).toMatchObject({ kind: 'trade', venue: 'kalshi' })
  })

  it('the size band rounds a tiny Kelly up to the floor so the trade can pay its fee', () => {
    // Kelly here is 0.06 x 0.25 on a $20 balance, about 30 cents, which cannot
    // pay its own fee. The band lifts it to the $1 floor.
    const small = ctx({ venues: { kalshi: { balanceUsd: 20, equityUsd: 20 } } })
    const d = evaluate(signal({ ourP: 0.56, edgePp: 6 }), liveBot(), account(), small)
    expect(d.kind).toBe('trade')
    if (d.kind === 'trade') {
      expect(d.costUsd).toBe(1)
      expect(d.audit.some((line) => line.startsWith('size band'))).toBe(true)
    }
  })

  it('a trade that is positive before the fee and negative after it is refused', () => {
    const d = evaluate(signal({ ourP: 0.53, edgePp: 5.5 }), liveBot((b) => { b.entry.minEvCents = 0 }), account(), ctx())
    expect(d).toMatchObject({ kind: 'skip', gate: 'no_venue' })
  })

  it('the per game cap stops compounding re entries', () => {
    const d = evaluate(signal(), liveBot(), account(), ctx({ gameExposureUsd: 69 }))
    expect(d).toMatchObject({ kind: 'skip', gate: 'game_cap' })
  })

  it('daily drawdown stops the bot, and the account cap stops every bot', () => {
    expect(evaluate(signal(), liveBot(), account(), ctx({ botDailyPnlUsd: -50 }))).toMatchObject({ gate: 'bot_drawdown' })
    expect(evaluate(signal(), liveBot(), account(), ctx({ accountDailyPnlUsd: -50 }))).toMatchObject({ gate: 'account_drawdown' })
  })

  it('one position per market', () => {
    const s = signal()
    expect(evaluate(s, liveBot(), account(), ctx({ openMarketKeys: new Set([s.key]) }))).toMatchObject({ gate: 'position_open' })
  })

  it('negative EV after the haircut is refused at any price', () => {
    const d = evaluate(signal({ ourP: 0.52, edgePp: 6 }), liveBot(), account(), ctx())
    expect(d).toMatchObject({ kind: 'skip', gate: 'no_venue' })
  })
})

describe('settings audit, 2026-11-10', () => {
  it('a negative edge never passes the minimum edge', () => {
    const d = evaluate(signal({ ourP: 0.4, edgePp: -10 }), bot(), account(), ctx())
    expect(d.kind === 'skip' && d.gate).toBe('min_edge')
  })

  it('the minimum edge holds on the venue that would be traded', () => {
    const s = signal({ quotes: [
      { venue: 'kalshi', contract: 'KXNFLTOTAL-G1-47', side: 'no', ask: 0.5, askSize: 500, priceAgeS: 20 },
      { venue: 'polymarket', contract: 'pm-g1-47', side: 'no', ask: 0.58, askSize: 500, priceAgeS: 20 }
    ] })
    const d = evaluate(s, bot((b) => { b.market.venues = ['polymarket'] }), account(), ctx())
    expect(d.kind === 'skip' && d.gate).toBe('no_venue')
    expect(d.kind === 'skip' && d.detail).toMatch(/polymarket:edge 2.0pp/)
  })

})

// 2026-11-20: two live bots sent nothing all night because their venues
// still said paper. A bot's mode is the one live switch; venues follow keys.
describe('the mode is the live switch, venues follow the keys', () => {
  it('a live bot left on paper in its venues trades on the venue with a key', () => {
    const d = evaluate(signal(), liveBot((b) => { b.market.venues = ['paper'] }), account(), ctx({ keyed: ['kalshi'] }))
    expect(d).toMatchObject({ kind: 'trade', venue: 'kalshi' })
  })

  it('a venue without a key is never used, whatever the bot names', () => {
    const s = signal({ quotes: [
      { venue: 'kalshi', contract: 'K', side: 'no', ask: 0.5, askSize: 100, priceAgeS: 10 },
      { venue: 'polymarket', contract: 'P', side: 'no', ask: 0.46, askSize: 100, priceAgeS: 10 }
    ] })
    const d = evaluate(s, liveBot((b) => { b.market.venues = ['polymarket'] }), account(), ctx({ keyed: ['kalshi'] }))
    expect(d).toMatchObject({ kind: 'trade', venue: 'kalshi' })
  })

  it('a live bot with no key saved has nowhere to send and says so', () => {
    const d = evaluate(signal(), liveBot(), account(), ctx({ keyed: [] }))
    expect(d).toMatchObject({ kind: 'skip', gate: 'no_venue' })
    expect(d.kind === 'skip' && d.detail).toMatch(/Keys screen/)
  })

  it('a paper bot with no key still prices off the public book', () => {
    expect(evaluate(signal(), bot(), account(), ctx({ keyed: [] }))).toMatchObject({ kind: 'trade', venue: 'paper' })
  })
})

describe('loss and pace stops hold live money only', () => {
  it('the account stop pauses live bots and leaves paper bots alone', () => {
    const down = ctx({ accountDailyPnlUsd: -60 })
    const live = evaluate(signal(), liveBot(), account(), down)
    expect(live.kind === 'skip' && live.gate).toBe('account_drawdown')
    expect(evaluate(signal(), bot(), account(), down).kind).toBe('trade')
  })

  it('a paper test never stops at the daily trade count or its loss stop', () => {
    const busy = ctx({ botTradesToday: 40, botDailyPnlUsd: -80 })
    expect(evaluate(signal(), bot(), account(), busy).kind).toBe('trade')
    expect(evaluate(signal(), liveBot(), account(), ctx({ botTradesToday: 40 }))).toMatchObject({ gate: 'max_trades_today' })
  })
})

// From the 2026-11-14 audit of a tester's ledger: YES on both moneylines of
// one game, both sides of one spread rung, and both teams "not by over 1.5".
describe('never bets against itself, 2026-11-14', () => {
  const held = (contract: string, side: 'yes' | 'no') => ctx({ gamePositions: [{ contract, side }] })
  const on = (contract: string, side: 'yes' | 'no') => signal({ signalType: side === 'yes' ? 'BUY_OVER' : 'BUY_UNDER', explicitSide: side, quotes: [{ venue: 'kalshi', contract, side, ask: 0.5, askSize: 500, priceAgeS: 20 }] })

  it('refuses the other moneyline, the other side of a rung, and a contradicting rung', () => {
    const cases: [string, 'yes' | 'no', string, 'yes' | 'no'][] = [
      ['KXNBAGAME-99JAN01UTADAL-DAL', 'yes', 'KXNBAGAME-99JAN01UTADAL-UTA', 'yes'],
      ['KXNBASPREAD-99JAN01DENIND-DEN11', 'no', 'KXNBASPREAD-99JAN01DENIND-DEN11', 'yes'],
      ['KXNBASPREAD-99JAN01BKNATL-ATL2', 'no', 'KXNBASPREAD-99JAN01BKNATL-BKN2', 'no'],
      ['KXNBASPREAD-99JAN01DENIND-DEN10', 'yes', 'KXNBASPREAD-99JAN01DENIND-DEN15', 'no'],
      ['KXNFLTOTAL-99JAN01LARWAS-49', 'yes', 'KXNFLTOTAL-99JAN01LARWAS-46', 'no'],
      ['KXNFLTEAMTOTAL-99JAN01DALIND-IND24', 'yes', 'KXNFLTEAMTOTAL-99JAN01DALIND-IND21', 'no']
    ]
    for (const [hc, hs, c, s] of cases) {
      const d = evaluate(on(c, s), bot(), account(), held(hc, hs))
      expect(d.kind === 'skip' && d.gate, `${hs} ${hc} then ${s} ${c}`).toBe('opposes_position')
    }
  })

  it('lets through bets that agree, and other teams totals', () => {
    const cases: [string, 'yes' | 'no', string, 'yes' | 'no'][] = [
      ['KXNFLGAME-99JAN01DALIND-IND', 'yes', 'KXNFLSPREAD-99JAN01DALIND-DAL6', 'no'],
      ['KXNBASPREAD-99JAN01WASOKC-OKC17', 'yes', 'KXNBASPREAD-99JAN01WASOKC-OKC22', 'yes'],
      ['KXNFLTOTAL-99JAN01LARWAS-49', 'yes', 'KXNFLTOTAL-99JAN01LARWAS-48', 'yes'],
      ['KXNFLTEAMTOTAL-99JAN01DALIND-IND24', 'yes', 'KXNFLTEAMTOTAL-99JAN01DALIND-DAL29', 'no'],
      ['KXNFLTOTAL-99JAN01LARWAS-49', 'yes', 'KXNFLSPREAD-99JAN01LARWAS-LAR5', 'no']
    ]
    for (const [hc, hs, c, s] of cases) {
      expect(evaluate(on(c, s), bot(), account(), held(hc, hs)).kind, `${hs} ${hc} then ${s} ${c}`).toBe('trade')
    }
  })

  it('can be switched off', () => {
    const d = evaluate(on('KXNBAGAME-99JAN01UTADAL-UTA', 'yes'), bot((b) => { b.guards.noOpposingBets = false }), account(), held('KXNBAGAME-99JAN01UTADAL-DAL', 'yes'))
    expect(d.kind).toBe('trade')
  })

  it('one position per market means the contract, whichever row priced it', () => {
    const d = evaluate(signal({ key: 'nfl:g1:live:TOTAL:47.5:::UNDER' }), bot(), account(), ctx({ openMarketKeys: new Set(['KXNFLTOTAL-G1-47']) }))
    expect(d.kind === 'skip' && d.gate).toBe('position_open')
  })

  it('a bot saved before the setting existed reads it as on', async () => {
    const { BotSettings } = await import('@shared/schema')
    const old = structuredClone(defaultBot('old', 'old')) as any
    delete old.guards.noOpposingBets
    expect(BotSettings.parse(old).guards.noOpposingBets).toBe(true)
  })
})

describe('quarters and the chance to hit, 2026-11-16', () => {
  const live = (period: number, ourP = 0.74): Signal => signal({
    phase: 'live', sport: 'NBA', ourP, edgePp: 10,
    clock: { period, secondsRemaining: (4 - Math.min(period, 4)) * 720 + 300, overtime: period > 4 }
  })

  it('trades in game plays only in the quarters ticked', () => {
    const b = bot((x) => { x.market.quarters = ['Q2', 'Q3', 'Q4'] })
    expect(evaluate(live(1), b, account(), ctx())).toMatchObject({ kind: 'skip', gate: 'quarter_not_enabled', detail: 'Q1' })
    expect(evaluate(live(2), b, account(), ctx()).kind).toBe('trade')
  })

  it('refuses a live play whose quarter cannot be read, and leaves overtime to its own guard', () => {
    const b = bot((x) => { x.guards.noOvertime = false; x.guards.noEntryFinalS = 0; x.market.quarters = ['Q4'] })
    expect(evaluate(signal({ phase: 'live', clock: { period: null, secondsRemaining: 300, overtime: false } }), b, account(), ctx())).toMatchObject({ gate: 'quarter_unknown' })
    expect(evaluate(live(5), b, account(), ctx()).kind).toBe('trade')
  })

  it('holds each quarter to its own minimum chance, overtime to the fourth', () => {
    const b = bot((x) => { x.guards.noOvertime = false; x.guards.noEntryFinalS = 0; x.entry.minChancePct = { pregame: 70, Q1: 70, Q2: 72, Q3: 75, Q4: 80 } })
    expect(evaluate(live(2), b, account(), ctx()).kind).toBe('trade')
    expect(evaluate(live(4), b, account(), ctx())).toMatchObject({ gate: 'min_chance', detail: '74.0% < 80%' })
    expect(evaluate(live(5), b, account(), ctx())).toMatchObject({ gate: 'min_chance' })
    expect(evaluate(signal({ ourP: 0.6 }), b, account(), ctx())).toMatchObject({ gate: 'min_chance', detail: '60.0% < 70%' })
  })

  it('reads bots saved before 0.6.0 as every quarter, no minimum and hold', async () => {
    const { BotSettings } = await import('@shared/schema')
    const old: Record<string, any> = structuredClone(defaultBot('old', 'old'))
    delete old.market.quarters; delete old.entry.minChancePct; delete old.exit
    const b = BotSettings.parse(old)
    expect(b.market.quarters).toEqual(['Q1', 'Q2', 'Q3', 'Q4'])
    expect(b.entry.minChancePct).toEqual({ pregame: 0, Q1: 0, Q2: 0, Q3: 0, Q4: 0 })
    expect(b.exit).toEqual({ mode: 'hold', targetC: 10, afterMin: 15, atQuarterEnd: false, runWithin: 3, runStop: 5 })
  })

  it('gives a second entry on the same play its own order id', () => {
    const b = bot()
    const first = evaluate(signal(), b, account(), ctx())
    const again = evaluate(signal(), b, account(), ctx({ entriesToday: 1 }))
    expect(first.kind === 'trade' && again.kind === 'trade' && first.idempotencyKey !== again.idempotencyKey).toBe(true)
  })

  it('a retry after an order Kalshi cancelled unfilled gets a new id; a lost answer keeps its own', () => {
    const b = bot()
    const key = (c: Partial<GateContext>): string | null => { const d = evaluate(signal(), b, account(), ctx(c)); return d.kind === 'trade' ? d.idempotencyKey : null }
    expect(key({ cancelledToday: 1 })).not.toBe(key({}))
    expect(key({ cancelledToday: 2 })).not.toBe(key({ cancelledToday: 1 }))
    expect(key({ cancelledToday: 0 })).toBe(key({}))
  })

  it('a venue holding new orders after a low balance refusal is passed over, with the reason', () => {
    const held = ctx({ venues: { kalshi: { balanceUsd: 200, equityUsd: 200, hold: 'Kalshi refused an order for low balance at 1:37 PM; new orders wait 4 more min' } } })
    const d = evaluate(signal(), liveBot((x) => { x.market.venues = ['kalshi'] }), account(), held)
    expect(d).toMatchObject({ gate: 'no_venue' })
    expect(d.kind === 'skip' && d.detail).toMatch(/low balance/)
  })
})
