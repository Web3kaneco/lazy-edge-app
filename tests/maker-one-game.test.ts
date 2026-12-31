import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  capsFor, comboKind, isOneGame, legsOverlap, linkSkip, MAKER_DEFAULTS, MAKER_RANGES, makerFeeC, makerLink, makerLoosened, makerProblems, makerQuote, ONE_GAME_TESTED, oneGameQuote, oneGameTime,
  phaseByDate, quoteSkip, readMakerSettings, summarizeFills, type MakerQuote, type MakerSettings, type MakerState, type RfqLeg
} from '../src/shared/maker'

// Made up teams and players on a game far in the future.
const G = '99JAN01AAABBB'
const leg = (series: string, who: string, side: 'yes' | 'no' = 'yes', game = G): RfqLeg => ({ contract: `KXNFL${series}-${game}-${who}`, side })
const four = [leg('GAME', 'AAA'), leg('RECYDS', 'AAAPLAYER1-60'), leg('RSHYDS', 'BBBPLAYER2-50'), leg('TD', 'AAAPLAYER1-1')]
const on: MakerSettings = { ...MAKER_DEFAULTS, oneGame: true }
const none = new Map<string, number>()

describe('one game parlays, the rules', () => {
  it('start off, and a settings file from before them changes nothing', () => {
    // The file a user already has, without any of the new settings.
    const old = { marginC: 0.5, extraPerLegC: 0, testMarginsC: [-0.4, 0.2], maxFillUsd: 20, maxOpenUsd: 100, maxGameUsd: 20, minLegs: 2, differentGames: true, sameGamePairs: true, bigParlays: true, bigMaxLegs: 9, bigMarginPct: 25 }
    const s = readMakerSettings(old)
    expect(s).toMatchObject({ ...old, bigMinLegs: 7, props: false, disagreeC: 2, maxSpreadC: 6, maxQuotes: 6, oneGame: false })
    expect(makerLink(four, 0, none, s)).toHaveProperty('skip')
    expect(readMakerSettings({})).toEqual(MAKER_DEFAULTS)
  })

  it('answers on their own settings, not the other combos ones', () => {
    expect(isOneGame(four)).toBe(true)
    expect(makerLink(four, 0, none, on)).toEqual({ lift: 1, kind: 'one_game' })
    // Props off and five legs at least for the others: neither touches this kind.
    expect(makerLink(four, 0, none, { ...on, props: false, minLegs: 5, differentGames: false, sameGamePairs: false })).toHaveProperty('kind', 'one_game')
    const skip = (l: RfqLeg[], s: Partial<MakerSettings>): string => linkSkip((makerLink(l, 0, none, { ...on, ...s }) as { skip: string }).skip)
    expect(skip(four, { oneGameMinLegs: 5 })).toBe('one_game_legs')
    expect(skip(four, { oneGameMaxLegs: 3 })).toBe('one_game_legs')
    expect(skip(four, { oneGameSports: ['NBA'] })).toBe('type_off')
    expect(skip(four, { oneGameProps: false })).toBe('player_prop')
    // A leg on another game makes it another kind.
    expect(isOneGame([...four, leg('GAME', 'CCC', 'yes', '99JAN01CCCDDD')])).toBe(false)
  })

  it('always turns down legs that contain each other', () => {
    const two = (...l: RfqLeg[]): boolean => legsOverlap(l)
    expect(two(leg('GAME', 'AAA'), leg('SPREAD', 'AAA3'))).toBe(true)
    expect(two(leg('RECYDS', 'AAAPLAYER1-60'), leg('RECYDS', 'AAAPLAYER1-80'))).toBe(true)
    expect(two(leg('TOTAL', '45'), leg('TOTAL', '51'))).toBe(true)
    expect(two(leg('RECYDS', 'AAAPLAYER1-60'), leg('RECYDSPROT', 'AAAPLAYER1-80'))).toBe(true)
    // Different players, stats, or parts of the game are not the same bet.
    expect(two(...four)).toBe(false)
    expect(two(leg('GAME', 'AAA'), leg('1HSPREAD', 'AAA3'), leg('TOTAL', '45'), leg('RECYDS', 'AAAPLAYER1-60'), leg('REC', 'AAAPLAYER1-5'))).toBe(false)
    // One can hold the other: a half total in the game's, a first touchdown in
    // any touchdown, rushing yards in rushing plus receiving, completions in attempts.
    expect(two(leg('TOTAL', '45'), leg('1HTOTAL', '20'))).toBe(true)
    expect(two(leg('TOTAL', '45'), leg('TEAMTOTAL', 'AAA20'))).toBe(true)
    expect(two(leg('TD', 'AAAPLAYER1-1'), leg('FIRSTTD', 'AAAPLAYER1'))).toBe(true)
    expect(two(leg('TD', 'AAAPLAYER1-1'), leg('1HTD', 'AAAPLAYER1-1'))).toBe(true)
    expect(two(leg('FIRSTTD', 'AAAPLAYER1'), leg('TEAMFIRSTTD', 'AAA'))).toBe(true)
    expect(two(leg('RSHYDS', 'BBBPLAYER2-50'), leg('RRYDS', 'BBBPLAYER2-70'))).toBe(true)
    expect(two(leg('PASSCOMP', 'AAAPLAYER3-20'), leg('PASSATT', 'AAAPLAYER3-30'))).toBe(true)
    const nba = (series: string, who: string): RfqLeg => ({ contract: `KXNBA${series}-${G}-${who}`, side: 'yes' })
    expect(two(nba('3PT', 'AAAPLAYER1-4'), nba('PTS', 'AAAPLAYER1-10'))).toBe(true)
    expect(two(nba('PTS', 'AAAPLAYER1-20'), nba('REB', 'AAAPLAYER1-8'), nba('PTS', 'BBBPLAYER2-20'))).toBe(false)
    // A market the app does not know is never assumed safe.
    expect(two(leg('SOMETHINGNEW', 'AAAPLAYER1-1'))).toBe(true)
    expect(linkSkip((makerLink([...four, leg('SPREAD', 'AAA3')], 0, none, on) as { skip: string }).skip)).toBe('overlap')
  })

  it('asks the legs multiplied plus the markup, or the least over if that is more', () => {
    const at = (mids: number[], s = on): MakerQuote => oneGameQuote(mids.map((mid) => ({ mid, spreadC: 2 })), s) as MakerQuote
    // 0.5 x 0.5 x 0.8 x 0.5 = 10c: 15% over is 11.5c.
    const q = at([0.5, 0.5, 0.8, 0.5])
    expect([q.fairC, q.noBidC, q.yesBidC]).toEqual([10, 88.5, 0.1])
    expect(q.feeC).toBeCloseTo(makerFeeC(11.5), 6)
    // 1c: 15% is 0.15c, so half a cent over instead.
    expect(at([0.1, 0.1]).noBidC).toBe(98.5)
    expect(at([0.5, 0.5, 0.8, 0.5], { ...on, oneGameMarkupPct: 50 }).noBidC).toBe(85)
    // Never asked for less than the settings say, whatever the rounding.
    for (let i = 1; i < 60; i++) {
      const m = i / 60, x = oneGameQuote([{ mid: m, spreadC: 2 }], on)
      if (!('skip' in x)) expect(100 - x.noBidC).toBeGreaterThanOrEqual(Math.max(m * 115, m * 100 + 0.5) - 1e-6)
    }
    expect(quoteSkip((oneGameQuote([{ mid: 0.5, spreadC: 9 }], on) as { skip: string }).skip)).toBe('wide_book')
    expect(oneGameQuote([{ mid: 0.5, spreadC: 9 }], { ...on, maxSpreadC: 10 })).not.toHaveProperty('skip')
    expect(oneGameQuote([{ mid: 0.01, spreadC: 1 }, { mid: 0.1, spreadC: 1 }], on)).toHaveProperty('skip')
    expect(oneGameQuote([{ mid: 0.95, spreadC: 1 }], on)).toHaveProperty('skip')
  })

  it('keeps to before or during the game, and never guesses an unknown start', () => {
    expect(oneGameTime('before', 'before')).toBeNull()
    expect(oneGameTime('before', 'during')).toMatch(/started/)
    expect(oneGameTime('during', 'before')).toMatch(/not started/)
    expect(oneGameTime('before', null)).toMatch(/not known/)
    expect(oneGameTime('both', null)).toBeNull()
    // 11 PM ET on Dec 30: the 31st has not started, the 30th says nothing.
    const night = Date.parse('2026-12-31T04:00:00Z')
    expect(phaseByDate('26DEC31AAABBB', night)).toBe('before')
    expect(phaseByDate('26DEC30AAABBB', night)).toBeNull()
    expect(phaseByDate('nonsense', night)).toBeNull()
  })

  it('has limits of its own, and says in words when settings cancel each other', () => {
    expect(capsFor(on, true)).toEqual({ fillUsd: 50, gameUsd: 100, openUsd: 300 })
    expect(capsFor(on, false)).toEqual({ fillUsd: 5, gameUsd: 10, openUsd: 25 })
    expect(makerProblems(MAKER_DEFAULTS)).toEqual([])
    expect(makerProblems(on)).toEqual([])
    expect(makerProblems({ ...on, oneGameMaxGameUsd: 20 })[0]).toMatch(/One game parlays: the most on one game/)
    // The account's own limit and its cash hold over the maker's, so they are said too.
    expect(makerProblems(on, { maxOpenUsd: 100, cashUsd: 80 })).toHaveLength(2)
    expect(makerProblems(on, { maxOpenUsd: 300, cashUsd: null })).toEqual([])
    expect(makerProblems({ ...on, oneGameSports: [] })[0]).toMatch(/no sport/)
    expect(makerProblems({ ...MAKER_DEFAULTS, minLegs: 3 })[0]).toMatch(/Same game pairs/)
    expect(makerProblems({ ...MAKER_DEFAULTS, differentGames: false, sameGamePairs: false })[0]).toMatch(/nothing will be quoted/)
  })

  it('names every change that risks more, and none that risks less', () => {
    expect(makerLoosened(MAKER_DEFAULTS, MAKER_DEFAULTS)).toEqual([])
    expect(makerLoosened(MAKER_DEFAULTS, on)).toEqual(['one game parlays on (NFL, before the game only, 4 to 9 legs, 15% over the legs, at most $50 a fill, $100 a game, $300 open)'])
    expect(makerLoosened(on, { ...on, oneGameMaxFillUsd: 80, oneGameMarkupPct: 10, props: true, disagreeC: 5 })).toHaveLength(4)
    expect(makerLoosened(on, { ...on, oneGameMaxFillUsd: 20, oneGameMarkupPct: 30, maxFillUsd: 2, maxSpreadC: 3 })).toEqual([])
    // While the kind is off its numbers risk nothing.
    expect(makerLoosened(MAKER_DEFAULTS, { ...MAKER_DEFAULTS, oneGameMaxFillUsd: 500 })).toEqual([])
  })

  it('makes the old fixed rules settings that really change what is quoted', () => {
    const books = [{ mid: 0.6, spreadC: 2 }, { mid: 0.5, spreadC: 2 }]
    expect(makerQuote(books, 1, 0.5, 33)).toHaveProperty('skip')
    expect(makerQuote(books, 1, 0.5, 33, null, { ...MAKER_DEFAULTS, disagreeC: 5 })).not.toHaveProperty('skip')
    const far = [leg('GAME', 'AAA'), leg('RECYDS', 'CCCPLAYER3-60', 'yes', '99JAN01CCCDDD')]
    expect(makerLink(far, 0, none, MAKER_DEFAULTS)).toEqual({ skip: 'a leg is a player prop' })
    expect(makerLink(far, 0, none, { ...MAKER_DEFAULTS, props: true })).toEqual({ lift: 1, kind: 'different_games' })
    const five = ['AB', 'CD', 'EF', 'GH', 'IJ'].map((t) => leg('GAME', 'AAA', 'yes', `99JAN01${t}A${t}B`))
    expect(makerLink(five, 0, none, { ...MAKER_DEFAULTS, bigParlays: true })).toHaveProperty('skip')
    expect(makerLink(five, 0, none, { ...MAKER_DEFAULTS, bigParlays: true, bigMinLegs: 5 })).toHaveProperty('kind', 'big_parlay')
  })

  it('holds every number in the range the screen shows', () => {
    for (const [k, [lo, hi]] of Object.entries(MAKER_RANGES)) {
      const d = MAKER_DEFAULTS[k as 'marginC']
      expect(d >= lo && d <= hi, k).toBe(true)
      expect(readMakerSettings({ oneGameMinLegs: 3, bigMinLegs: 5, [k]: lo - 1 })[k as 'marginC'], k).toBe(lo)
      expect(readMakerSettings({ [k]: hi + 1 })[k as 'marginC'], k).toBe(hi)
    }
    expect(readMakerSettings({ oneGameMinLegs: 8, oneGameMaxLegs: 5 })).toMatchObject({ oneGameMinLegs: 8, oneGameMaxLegs: 8 })
    expect(readMakerSettings({ oneGameSports: ['NFL', 'MLB', 'NFL'], oneGameWhen: 'whenever' })).toMatchObject({ oneGameSports: ['NFL'], oneGameWhen: 'before' })
    expect(ONE_GAME_TESTED).not.toHaveProperty('oneGame')
  })

  it('counts its fills apart, with the games beside them', () => {
    const f = { at: 0, title: '', kind: comboKind(four), side: 'no' as const, contracts: 10, priceC: 88.5, costUsd: 8.85, feeUsd: 0.04, pnlUsd: 1.11 }
    expect(summarizeFills([{ ...f, games: [G] }, { ...f, games: [G] }])).toMatchObject([{ kind: 'one game parlay', n: 2, games: 1 }])
  })
})

// The maker itself, against a made up Kalshi: nothing here reaches a venue.
const home = mkdtempSync(join(tmpdir(), 'maker-'))
vi.mock('electron', () => ({ app: { getPath: () => home, isPackaged: false, getVersion: () => '0' } }))
const { ComboMaker } = await import('../src/main/combos/maker')
const { terms } = await import('../src/main/store/terms')

interface Fakes { maker: InstanceType<typeof ComboMaker>; ask: (o?: { legs?: RfqLeg[]; usd?: number }) => Promise<void>; take: (id: string) => Promise<void>; quotes: { rfq: string; yes: string; no: string }[]; confirmed: string[]; deleted: string[]; prices: Map<string, number>; cash: { usd: number | null }; onRead: { fn: () => void }; board: unknown[]; state: () => MakerState }
const stops: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const s of stops.splice(0)) await s() })

async function live(settings: Partial<MakerSettings>): Promise<Fakes> {
  if (!terms.status().accepted) { const { ACKNOWLEDGEMENTS } = await import('../src/shared/terms'); terms.accept(terms.status().version, ACKNOWLEDGEMENTS.length) }
  const quotes: Fakes['quotes'] = [], confirmed: string[] = [], deleted: string[] = []
  const prices = new Map(four.map((l, i) => [l.contract, [50, 50, 80, 50][i]!]))
  const cash: Fakes['cash'] = { usd: 1000 }
  const onRead: Fakes['onRead'] = { fn: () => {} }
  const top = (c: string): { bidC: number; askC: number } | null => { const p = prices.get(c); return p === undefined ? null : { bidC: p - 1, askC: p + 1 } }
  let rfq: (r: unknown) => void = () => {}, take: (a: unknown) => void = () => {}, n = 0
  const kalshi = {
    configured: () => true, commsId: async () => 'me', openRfqs: async () => [], myQuotes: async () => [], fillsSince: async () => [], tradesSince: async () => [],
    tops: async (ts: string[]) => new Map(ts.flatMap((t) => { const x = top(t); return x ? [[t, x] as const] : [] })),
    quote: async (c: string, side: string) => { onRead.fn(); const x = top(c); return x ? { ask: (side === 'yes' ? x.askC : 100 - x.bidC) / 100, bid: (side === 'yes' ? x.bidC : 100 - x.askC) / 100, askSize: 100 } : null },
    createQuote: async (id: string, yes: string, no: string) => { quotes.push({ rfq: id, yes, no }); return `q${quotes.length}` },
    deleteQuote: async (_r: string, id: string) => { deleted.push(id) }, confirmQuote: async (_r: string, id: string) => { confirmed.push(id) }
  }
  const board: unknown[] = []
  const supervisor = { venues: { kalshi, novig: {} }, state: { get board() { return [...board] }, venues: { kalshi: { get balanceUsd() { return cash.usd } } } }, accountBlock: () => null, log: () => {}, emit: () => {} }
  const stream = { start: () => {}, connected: () => false, top: () => null, rfqsLive: () => true, onRfq: (f: typeof rfq) => { rfq = f; return () => {} }, onAccept: (f: typeof take) => { take = f; return () => {} } }
  const maker = new ComboMaker(supervisor as never, { linkMap: async () => new Map(), gameStarts: new Map() } as never, stream as never, () => {})
  await maker.saveSettings(settings)
  await maker.start()
  stops.push(() => maker.stop())
  const settle = (): Promise<void> => new Promise((r) => { setTimeout(r, 25) })
  return {
    maker, quotes, confirmed, deleted, prices, cash, onRead, board, state: () => maker.state(),
    ask: async (o = {}) => { rfq({ id: `r${++n}`, creatorId: 'them', market: `KXMVE-${n}`, legs: o.legs ?? four, allowedMisses: 0, contracts: null, targetUsd: o.usd ?? 5, createdAt: Date.now() }); await settle() },
    take: async (id) => { take({ quoteId: id, side: 'no' }); await settle() }
  }
}
const why = (f: Fakes): string[] => f.state().skips.map((x) => x.reason)

describe('one game parlays, the maker live on a made up Kalshi', () => {
  it('sells one at the price set and confirms it when taken', async () => {
    const f = await live({ oneGame: true })
    await f.ask()
    // 10c by the legs, 11.5c asked: NO bid 88.5c. $5 of parlay risks about $38.
    expect(f.quotes).toEqual([{ rfq: 'r1', yes: '0.0010', no: '0.8850' }])
    await f.take('q1')
    expect(f.confirmed).toEqual(['q1'])
    expect(f.state().openUsd).toBeCloseTo((5 / 0.115) * 0.885, 1)
  })

  it('quotes nothing of the kind while it is switched off', async () => {
    const f = await live({})
    await f.ask()
    expect(f.quotes).toEqual([])
  })

  it('counts its own limits, apart from the other combos limits', async () => {
    const f = await live({ oneGame: true, maxFillUsd: 1, maxGameUsd: 1, maxOpenUsd: 1 })
    await f.ask(); await f.ask()
    expect(f.quotes).toHaveLength(2)
    // About $38 each: a third would pass $100 on the game.
    await f.ask()
    expect(f.quotes).toHaveLength(2)
    expect(why(f)).toContain('game_cap')
    await f.ask({ usd: 50 })
    expect(why(f)).toContain('fill_cap')
  })

  it('stops at the cash in the account', async () => {
    const f = await live({ oneGame: true })
    f.cash.usd = 60
    await f.ask(); await f.ask()
    expect(f.quotes).toHaveLength(1)
    expect(why(f)).toContain('cash')
  })

  it('turns one down once the game has started, at the quote and at the confirm', async () => {
    const f = await live({ oneGame: true })
    await f.ask()
    f.board.push({ sport: 'NFL', phase: 'live', startsAt: null, ourP: null, quotes: [{ venue: 'kalshi', contract: four[0]!.contract, side: 'yes' }] })
    await f.take('q1')
    expect(f.confirmed).toEqual([])
    await f.ask()
    expect(f.quotes).toHaveLength(1)
    expect(why(f)).toContain('one_game_time')
  })

  it('does not confirm when a leg moved', async () => {
    const f = await live({ oneGame: true })
    await f.ask()
    f.prices.set(four[0]!.contract, 56)
    await f.take('q1')
    expect(f.confirmed).toEqual([])
  })

  it('counts a switch thrown while the prices are being read', async () => {
    const f = await live({ oneGame: true })
    await f.ask()
    f.onRead.fn = () => { void f.maker.saveSettings({ oneGame: false }) }
    await f.take('q1')
    expect(f.confirmed).toEqual([])
  })

  it('takes new settings while on: old quotes are pulled and never confirmed', async () => {
    const f = await live({ oneGame: true })
    await f.ask()
    await f.maker.saveSettings({ oneGame: true, oneGameMarkupPct: 50 })
    expect(f.deleted).toContain('q1')
    await f.take('q1')
    expect(f.confirmed).toEqual([])
    await f.ask()
    expect(f.quotes[1]!.no).toBe('0.8500')
  })
})
