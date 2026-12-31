import { describe, expect, it } from 'vitest'
import { evaluate, type GateContext } from '../src/main/rules/gates'
import { addEvenRungs, evenEvents, playerLadder } from '../src/main/data/nbakalshi'
import { chanceOver, curveFrom, evenRung, evenSignal, freshNumbers, normCdf, normInv, type LadderRung } from '../src/shared/proprungs'
import { defaultBot, DEFAULT_ACCOUNT } from '../src/shared/ruleset'
import { botSentence } from '../src/shared/sentence'
import type { Signal } from '../src/shared/signal'

// Made up players and tickers, in Kalshi's shape.
const P = 'KXNBAPTS-99JAN01AAABBB-BBBPLAYER1-'
const rung = (floor: number, yesAsk: number | null, noAsk: number | null): LadderRung => ({ ticker: `${P}${floor + 0.5}`, floor, yesAsk, noAsk })
// A slow starter: 11 so far in Q2, projected 21, the feed 30% over 24.5.
const ladder = [rung(14.5, 0.86, 0.16), rung(17.5, 0.7, 0.32), rung(19.5, 0.52, 0.5), rung(21.5, 0.41, 0.61), rung(24.5, 0.22, 0.8), rung(29.5, 0.08, 0.94)]
const anchor = { line: 24.5, pOver: 0.3, mean: 21, soFar: 11 }

describe('the curve through the feed\'s one line', () => {
  it('inverts the normal both ways', () => {
    for (const p of [0.01, 0.2, 0.5, 0.7, 0.99]) expect(normCdf(normInv(p))).toBeCloseTo(p, 4)
  })

  it('gives back the feed\'s own chance at its line', () => {
    const c = curveFrom(24.5, 0.3, 21, 11)
    expect(c.ok).toBe(true)
    if (c.ok) expect(chanceOver(24.5, c.curve)).toBeCloseTo(0.3, 3)
  })

  it('refuses a projection that disagrees with the chance, or a chance near 50%', () => {
    expect(curveFrom(24.5, 0.7, 21, 11)).toMatchObject({ ok: false, why: expect.stringContaining('disagree') })
    expect(curveFrom(24.5, 0.51, 21, 11)).toMatchObject({ ok: false, why: expect.stringContaining('near 50%') })
    expect(curveFrom(24.5, 0.3, null, 11)).toMatchObject({ ok: false })
    expect(curveFrom(24.5, 0.3, 11.1, 11)).toMatchObject({ ok: false, why: expect.stringContaining('too little left') })
  })
})

describe('the rung nearest even', () => {
  it('picks a 40 to 60c rung within two of the feed\'s line with the best edge', () => {
    const r = evenRung(anchor, ladder)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect([19.5, 21.5]).toContain(r.pick.floor)
    expect(r.pick.mid).toBeGreaterThanOrEqual(0.4)
    expect(r.pick.mid).toBeLessThanOrEqual(0.6)
    expect(r.pick.edgePp).toBeGreaterThan(0)
  })

  it('skips rungs the count has passed, wide books, and says why when none fits', () => {
    expect(evenRung({ ...anchor, soFar: 20 }, ladder)).toMatchObject({ ok: false })
    const wide = ladder.map((r) => r.floor === 24.5 ? r : { ...r, noAsk: r.noAsk === null ? null : r.noAsk + 0.1 })
    expect(evenRung(anchor, wide)).toMatchObject({ ok: false, why: expect.stringContaining('tight book') })
    expect(evenRung(anchor, ladder.filter((r) => r.floor !== 24.5))).toMatchObject({ ok: false, why: expect.stringContaining('no open rung') })
  })
})

const feedProp = (askC: number | null): Signal => ({
  key: `nba:g1:PROP:${P}25`, sport: 'NBA', lane: 'PROP', phase: 'live', gameId: 'g1', title: 'AAA at BBB Player One under 24.5 points', matchup: 'AAA at BBB',
  signalType: 'BUY_UNDER', explicitSide: 'no', ourP: 0.7, marketP: askC === null ? null : askC / 100, edgePp: askC === null ? null : 70 - askC, label: 'PRICE_GAP', kelly: null, trigger: false, measured: false,
  clock: { period: 2, secondsRemaining: 1500, overtime: false }, quotes: [{ venue: 'kalshi', contract: `${P}25`, side: 'no', ask: askC === null ? null : askC / 100, askSize: 100, priceAgeS: 2 }],
  prop: { line: 24.5, soFar: 11, over: false, teamLead: null, rank: 3, player: 'Player One', stat: 'pts', mean: 21, liveModel: 'c2', pricedAt: -10_000 },
  why: null, receivedAt: 0
})
const markets = ladder.map((r) => ({ ticker: r.ticker, floor_strike: r.floor, status: 'active', yes_ask_dollars: String(r.yesAsk), no_ask_dollars: String(r.noAsk) }))

describe('the supervisor\'s near even plays', () => {
  it('reads the ladder for an off even prop and adds a Kalshi play on the picked rung', () => {
    const n = { signals: [feedProp(78)], refused: [] }
    expect(evenEvents(n)).toEqual(['KXNBAPTS-99JAN01AAABBB'])
    expect(playerLadder(markets, P)).toHaveLength(6)
    const r = addEvenRungs(n, new Map([['KXNBAPTS-99JAN01AAABBB', markets]]))
    expect(r.added).toBe(1)
    const s = n.signals[1]!
    expect(s.prop).toMatchObject({ estFrom: 24.5 })
    expect(s.quotes).toEqual([expect.objectContaining({ venue: 'kalshi', contract: expect.stringMatching(/-(20|22)$/) })])
    expect(s.key).toBe(`nba:g1:PROP:${s.quotes[0]!.contract}`)
    expect(s.why).toContain("estimated from the feed's 30% over 24.5")
  })

  it('reads another rung only from a fresh live sim tick', () => {
    const at = (prop: Partial<NonNullable<Signal['prop']>>) => { const s = feedProp(78); s.prop = { ...s.prop!, ...prop }; return s }
    const book = new Map([['KXNBAPTS-99JAN01AAABBB', markets]])
    expect(addEvenRungs({ signals: [at({ pricedAt: -90_000 })], refused: [] }, book)).toMatchObject({ added: 0, why: { 'tick #s old': 1 } })
    expect(addEvenRungs({ signals: [at({ liveModel: 'q' })], refused: [] }, book)).toMatchObject({ added: 0, why: { 'not priced by the live sim': 1 } })
  })

  it("uses the feed's exact ladder when it sends one, and estimates nothing", () => {
    // The feed says the 21.5 rung is 40% over: the under at 61c mid is no buy, the over at 40c is.
    const exact = [{ line: 19.5, pOver: 0.5 }, { line: 21.5, pOver: 0.48 }, { line: 24.5, pOver: 0.3 }]
    const r = evenRung({ ...anchor, mean: null, exact }, ladder)
    expect(r).toMatchObject({ ok: true, pick: { floor: 21.5, side: 'yes', exact: true } })
    const n = { signals: [(() => { const s = feedProp(78); s.prop = { ...s.prop!, mean: null, rungs: exact }; return s })()], refused: [] }
    expect(addEvenRungs(n, new Map([['KXNBAPTS-99JAN01AAABBB', markets]])).added).toBe(1)
    expect(n.signals[1]!.prop).toMatchObject({ estFrom: 24.5, exactRung: true })
    expect(n.signals[1]!.why).toContain("the feed's exact chance")
  })

  it('leaves a prop already near even alone', () => {
    const n = { signals: [feedProp(52)], refused: [] }
    expect(evenEvents(n)).toEqual([])
    expect(addEvenRungs(n, new Map()).added).toBe(0)
  })
})

describe('fresh numbers only, in game NBA props', () => {
  const g = (_?: unknown): GateContext => ({ now: 100_000, venues: { paper: { balanceUsd: 1000, equityUsd: 1000 } }, keyed: ['kalshi'], openMarketKeys: new Set(), gamePositions: [], gameExposureUsd: 0, accountOpenExposureUsd: 0, botDailyPnlUsd: 0, accountDailyPnlUsd: 0, botTradesToday: 0 })
  const bot = () => { const b = defaultBot('b', 'Props'); b.enabled = true; b.market.sports = ['NBA']; b.market.lanes = ['PROP']; return b }
  const at = (prop: Partial<NonNullable<Signal['prop']>>): Signal => { const s = feedProp(52); s.prop = { ...s.prop!, ...prop }; return s }

  it('trades a live sim chance up to 75s old on a box score under 45s old', () => {
    expect(freshNumbers({ liveModel: 'c2', pricedAt: 50_000, statsAt: 80_000 }, 100_000)).toEqual({ ok: true })
    // 61 to 74s passes since 2026-12-23: the API refreshes about every 61s in stoppages
    expect(freshNumbers({ liveModel: 'c2', pricedAt: 38_000, statsAt: 80_000 }, 100_000)).toEqual({ ok: true })
    expect(freshNumbers({ liveModel: 'c2', pricedAt: 26_000, statsAt: 80_000 }, 100_000)).toEqual({ ok: true })
    expect(freshNumbers({ liveModel: 'c2', pricedAt: 24_000, statsAt: 80_000 }, 100_000)).toMatchObject({ ok: false, why: expect.stringContaining('76s ago, over 75s') })
    expect(evaluate(at({ pricedAt: 50_000, statsAt: 80_000 }), bot(), DEFAULT_ACCOUNT, g({}))).not.toMatchObject({ gate: 'stale_numbers' })
  })

  it('refuses the fallback formula, an old chance, an old box score, or a time not given', () => {
    expect(freshNumbers({ liveModel: 'formula', pricedAt: 99_000, statsAt: 99_000 }, 100_000)).toMatchObject({ ok: false, why: expect.stringContaining('fallback') })
    expect(freshNumbers({ liveModel: 'c2', pricedAt: 20_000, statsAt: 99_000 }, 100_000)).toMatchObject({ ok: false, why: expect.stringContaining('80s ago') })
    expect(freshNumbers({ liveModel: 'c2', pricedAt: 99_000, statsAt: 50_000 }, 100_000)).toMatchObject({ ok: false, why: expect.stringContaining('box score 50s old, over 45s') })
    // 40s passes since 2026-12-12 (the limit went from 30s to 45s)
    expect(freshNumbers({ liveModel: 'c2', pricedAt: 99_000, statsAt: 60_000 }, 100_000)).toEqual({ ok: true })
    expect(freshNumbers({ liveModel: 'c2', pricedAt: 99_000, statsAt: null }, 100_000)).toMatchObject({ ok: false })
    expect(evaluate(at({ pricedAt: 99_000, statsAt: 10_000 }), bot(), DEFAULT_ACCOUNT, g({}))).toMatchObject({ kind: 'skip', gate: 'stale_numbers' })
  })
})

describe('the Prop line setting', () => {
  const ctx = (held: string[] = []): GateContext => ({ now: 0, venues: { paper: { balanceUsd: 1000, equityUsd: 1000 }, kalshi: { balanceUsd: 200, equityUsd: 200 } }, keyed: ['kalshi'], openMarketKeys: new Set(held), gamePositions: held.map((contract) => ({ contract, side: 'no' as const })), gameExposureUsd: 0, accountOpenExposureUsd: 0, botDailyPnlUsd: 0, accountDailyPnlUsd: 0, botTradesToday: 0 })
  const bot = (line: 'api' | 'even') => { const b = defaultBot('b', 'Props'); b.enabled = true; b.market.sports = ['NBA']; b.market.lanes = ['PROP']; b.market.propLine = line; return b }
  const r = evenRung(anchor, ladder)
  const est = r.ok ? evenSignal(feedProp(78), r.pick, 0.3) : null

  it("keeps a bot on the feed's line off estimated rungs", () => {
    expect(evaluate(est!, bot('api'), DEFAULT_ACCOUNT, ctx())).toMatchObject({ kind: 'skip', gate: 'prop_line' })
  })

  it('keeps a near even bot off a 78c line and on a 52c one', () => {
    expect(evaluate(feedProp(78), bot('even'), DEFAULT_ACCOUNT, ctx())).toMatchObject({ kind: 'skip', gate: 'prop_line', detail: expect.stringContaining('78c') })
    expect(evaluate(feedProp(52), bot('even'), DEFAULT_ACCOUNT, ctx())).not.toMatchObject({ gate: 'prop_line' })
    expect(evaluate(est!, bot('even'), DEFAULT_ACCOUNT, ctx())).not.toMatchObject({ gate: 'prop_line' })
  })

  it('buys one rung per player and stat', () => {
    expect(evaluate(est!, bot('even'), DEFAULT_ACCOUNT, ctx([`${P}25`]))).toMatchObject({ kind: 'skip', gate: 'prop_line', detail: expect.stringContaining('holds') })
  })

  it('says it in the bot sentence', () => {
    expect(botSentence(bot('even'))).toContain('near even')
    expect(botSentence(bot('api'))).not.toContain('near even')
  })
})

describe('in game prop ages for the cycle log (2026-12-11)', () => {
  it('counts the live NBA props, how many are fresh, and their ages', async () => {
    const { propAges } = await import('../src/shared/proprungs')
    const now = 1_000_000
    const live = (box: number, priced: number) => ({ lane: 'PROP', sport: 'NBA', phase: 'live', prop: { liveModel: 'c2', statsAt: now - box * 1000, pricedAt: now - priced * 1000 } })
    const a = propAges([live(10, 20), live(70, 80), live(40, 50), { lane: 'PROP', sport: 'NBA', phase: 'pre', prop: { liveModel: 'c2' } }], now)
    // 10s and 40s old pass under the 45s limit (2026-12-12); 70s does not
    expect(a).toMatchObject({ live: 3, fresh: 2, boxP50: 40 })
    expect(propAges([], now)).toBeNull()
  })
})

describe('the newest box score per live game (2026-12-12)', () => {
  it('takes the latest updated_at of each live game and skips pregame and final games', async () => {
    const { newestBoxAt } = await import('../src/shared/proprungs')
    const m = newestBoxAt([
      { game_id: 1, is_pregame: false, is_final: false, players: [{ updated_at: '2026-12-12T01:00:05Z' }, { updated_at: '2026-12-12T01:00:35Z' }] },
      { game_id: 2, is_pregame: true, players: [{ updated_at: '2026-12-12T01:00:40Z' }] },
      { game_id: 3, is_pregame: false, is_final: true, players: [{ updated_at: '2026-12-12T01:00:40Z' }] }
    ])
    expect([...m.entries()]).toEqual([['1', Date.parse('2026-12-12T01:00:35Z')]])
  })
})
