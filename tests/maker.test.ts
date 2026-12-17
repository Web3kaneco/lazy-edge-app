import { describe, expect, it } from 'vitest'
import { pickBaseMargin, readTestMargins, summarizeByMargin, booksMoved, checkQuote, comboKind, summarizeFills, systemChanceC, type MakerQuote, linkSkip, summarizeChecks, MAKER_DEFAULTS, makerFeeC, makerLink, makerQuote, makerRisk, marginFor, pairKey, quoteSkip, readMakerSettings } from '../src/shared/maker'

const A = { contract: 'KXNFLSPREAD-99JAN01AAABBB-AAA3', side: 'no' as const }
const B = { contract: 'KXNFLTOTAL-99JAN01AAABBB-45', side: 'no' as const }
const C = { contract: 'KXNBAGAME-99JAN02CCCDDD-CCC', side: 'yes' as const }

describe('the combo maker', () => {
  it('answers different game combos at lift 1 and same game pairs only where the feed measured the link', () => {
    const links = new Map([[pairKey([A, B]), 1.3]])
    expect(makerLink([A, C], 0, links, MAKER_DEFAULTS)).toEqual({ lift: 1, kind: 'different_games' })
    expect(makerLink([A, B], 0, links, MAKER_DEFAULTS)).toEqual({ lift: 1.3, kind: 'same_game' })
    expect(makerLink([A, { ...B, side: 'yes' }], 0, links, MAKER_DEFAULTS)).toHaveProperty('skip')
    expect(makerLink([A, C], 1, links, MAKER_DEFAULTS)).toHaveProperty('skip')
    expect(makerLink([A, { contract: 'KXBTC-99JAN01-X', side: 'yes' }], 0, links, MAKER_DEFAULTS)).toHaveProperty('skip')
    // Season long series carry no game code and are never read as independent.
    expect(makerLink([A, { contract: 'KXNFLMVP-26-JALLEN', side: 'yes' }], 0, links, MAKER_DEFAULTS)).toHaveProperty('skip')
    expect(makerLink([{ contract: 'KXNBACHAMP-26-BOS', side: 'yes' }, C], 0, links, MAKER_DEFAULTS)).toHaveProperty('skip')
    expect(makerLink([A, C], 0, links, { ...MAKER_DEFAULTS, differentGames: false })).toHaveProperty('skip')
  })

  it('turns down any combo with a player prop leg, and any request where our own chance and Kalshi disagree (2026-12-17)', () => {
    const prop = { contract: 'KXNBAREB-99JAN02CCCDDD-CGUY1-8', side: 'yes' as const }
    expect(makerLink([A, prop], 0, new Map(), MAKER_DEFAULTS)).toEqual({ skip: 'a leg is a player prop' })
    expect(linkSkip('a leg is a player prop')).toBe('player_prop')
    const books = [{ mid: 0.6, spreadC: 2 }, { mid: 0.5, spreadC: 2 }]
    // Fair 30c: ours at 31.9c is quoted, at 32c it is turned down, either way.
    expect(makerQuote(books, 1, 0.5, 31.9)).not.toHaveProperty('skip')
    const off = makerQuote(books, 1, 0.5, 32) as { skip: string }
    expect(off.skip).toMatch(/own chance/)
    expect(quoteSkip(off.skip)).toBe('ours_disagrees')
    expect(makerQuote(books, 1, 0.5, 28)).toHaveProperty('skip')
  })

  it('quotes only three legs and up when the fewest legs is 3 (2026-12-10)', () => {
    const links = new Map([[pairKey([A, B]), 1.3]])
    const three = { ...MAKER_DEFAULTS, minLegs: 3 }
    const D = { contract: 'KXNBATOTAL-99JAN03EEEFFF-220', side: 'yes' as const }
    expect(makerLink([A, C], 0, links, three)).toEqual({ skip: '2 legs, under the 3 leg minimum' })
    expect(makerLink([A, B], 0, links, three)).toHaveProperty('skip')
    expect(makerLink([A, C, D], 0, links, three)).toEqual({ lift: 1, kind: 'different_games' })
    expect(readMakerSettings({ minLegs: 3 }).minLegs).toBe(3)
    expect(readMakerSettings({}).minLegs).toBe(2)
  })

  it('bids the fee and the margin under fair on both sides, on the 0.1c step', () => {
    const q = makerQuote([{ mid: 0.72, spreadC: 2 }, { mid: 0.645, spreadC: 2 }], 1.07, 3)
    if ('skip' in q) throw new Error(q.skip)
    expect(q.fairC).toBeCloseTo(72 * 0.645 * 1.07, 1)
    expect(q.feeC).toBeCloseTo(makerFeeC(q.fairC), 6)
    expect(q.yesBidC).toBeCloseTo(Math.floor((q.fairC - q.feeC - 3) * 10) / 10, 6)
    expect(q.noBidC).toBeCloseTo(Math.floor((100 - q.fairC - q.feeC - 3) * 10) / 10, 6)
    // A buyer of YES pays 100 less our NO bid: fair plus the fee and margin.
    expect(100 - q.noBidC - q.fairC).toBeGreaterThanOrEqual(3 + q.feeC)
    expect(q.yesBid).toBe((q.yesBidC / 100).toFixed(4))
    expect(makerQuote([{ mid: 0.5, spreadC: 8 }, { mid: 0.5, spreadC: 2 }], 1, 3)).toHaveProperty('skip')
    expect(makerQuote([{ mid: 0.03, spreadC: 2 }, { mid: 0.5, spreadC: 2 }], 1, 3)).toHaveProperty('skip')
  })

  it('counts what a taken quote could risk, either way', () => {
    expect(makerRisk({ yesBidC: 47, noBidC: 47 }, 10, null)).toEqual({ contracts: 10, worstUsd: 4.7 })
    // $25 request: at most 25 / 0.53 contracts, each risking 47c.
    const r = makerRisk({ yesBidC: 47, noBidC: 47 }, null, 25)!
    expect(r.contracts).toBeCloseTo(25 / 0.53, 6)
    expect(r.worstUsd).toBeCloseTo((25 / 0.53) * 0.47, 1)
    expect(makerRisk({ yesBidC: 47, noBidC: 47 }, null, null)).toBeNull()
  })

  it('says what became of a quote nobody took, from the combo market trades', () => {
    // Our quote: YES bid 30c, NO bid 64c, so a YES buyer pays 36c, a NO buyer 70c.
    const q = { rfqAt: 10_000, quotedAt: 13_000, yesBidC: 30, noBidC: 64 }
    expect(checkQuote(q, [], false).outcome).toBe('no_trade')
    expect(checkQuote(q, [{ yesC: 35, at: 12_000, takerSide: 'yes' }], false).outcome).toBe('lost_speed')
    const price = checkQuote(q, [{ yesC: 34, at: 14_000, takerSide: 'yes' }], false)
    expect(price).toMatchObject({ outcome: 'lost_price', tradeC: 34, oursC: 36 })
    expect(checkQuote(q, [{ yesC: 32, at: 14_000, takerSide: 'no' }], false)).toMatchObject({ outcome: 'lost_price', tradeC: 68, oursC: 70 })
    expect(checkQuote(q, [{ yesC: 36, at: 14_000, takerSide: 'yes' }], false).outcome).toBe('lost_other')
    expect(checkQuote(q, [], true).outcome).toBe('taken')
    const s = summarizeChecks([{ ...price, delayS: 3 }, { ...checkQuote(q, [], false), delayS: 1 }])
    expect(s).toMatchObject({ n: 2, lostPrice: 1, noTrade: 1, medianGapC: 2, medianDelayS: 3 })
  })

  it('widens the margin by leg count, counts the maker fee, and names why a request was passed over', () => {
    const s = { ...MAKER_DEFAULTS, marginC: 0.5, extraPerLegC: 1 }
    expect([2, 3, 4].map((n) => marginFor(s, n))).toEqual([0.5, 1.5, 2.5])
    // The rate Kalshi charged on the first fills: 12.38 at 61.3c paid $0.1029.
    expect(makerFeeC(61.3) * 12.38 / 100).toBeCloseTo(0.1029, 3)
    expect(makerFeeC(50)).toBeCloseTo(0.88, 2)
    expect(readMakerSettings({}).extraPerLegC).toBe(0)
    expect(linkSkip('a same game combo of more than two legs')).toBe('same_game_3plus')
    expect(linkSkip('5 legs')).toBe('leg_count')
    expect(linkSkip("a leg is not one NFL or NBA game's market")).toBe('not_sports')
    expect(linkSkip('a same game pair the feed has not measured')).toBe('same_game_unmeasured')
    expect(linkSkip('it lets a leg miss')).toBe('leg_may_miss')
    expect(linkSkip('same game pairs are off')).toBe('type_off')
    expect(quoteSkip("a leg's book is over 6c wide")).toBe('wide_book')
    expect(quoteSkip('fair 0.4c is too long a shot to quote')).toBe('long_shot')
  })

  it("lets Lazy Edge's own chance only make a quote more careful, and groups fills by kind", () => {
    const books = [{ mid: 0.6, spreadC: 2 }, { mid: 0.5, spreadC: 2 }]
    expect(systemChanceC(books, [null, null], 1)).toBeNull()
    const sys = systemChanceC(books, [0.7, null], 1)!
    expect(sys).toEqual({ systemC: 35, checked: 1 })
    const plain = makerQuote(books, 1, 0.5) as MakerQuote
    // Within the 2c the two may differ by: fair 30c, ours 31.5c.
    const ours = makerQuote(books, 1, 0.5, 31.5) as MakerQuote
    // Lazy Edge thinks YES likelier than Kalshi: holding NO is worth less, so the NO bid drops; YES stays.
    expect(ours.noBidC).toBeLessThan(plain.noBidC)
    expect(ours.yesBidC).toBe(plain.yesBidC)
    const lower = makerQuote(books, 1, 0.5, 28.5) as MakerQuote
    expect(lower.yesBidC).toBeLessThan(plain.yesBidC)
    expect(lower.noBidC).toBe(plain.noBidC)
    expect(comboKind([{ contract: 'KXNBAPTSPROT-99JAN08BOSATL-X' }, { contract: 'KXNBASPREAD-99JAN08SASMEM-SAS9' }])).toBe('player prop + spread')
    expect(comboKind([{ contract: 'KXNBA1QTOTAL-99JAN08BOSATL-66' }, { contract: 'KXNBAGAME-99JAN08SASMEM-SAS' }])).toBe('total + winner')
    const g = summarizeFills([
      { at: 1, title: 'a', kind: 'total', side: 'no', contracts: 1, priceC: 23, costUsd: 0.23, feeUsd: 0.01, pnlUsd: 0.77 },
      { at: 2, title: 'b', kind: 'total', side: 'no', contracts: 1, priceC: 23, costUsd: 0.23, feeUsd: 0.01, pnlUsd: null }
    ])
    expect(g).toEqual([{ kind: 'total', n: 2, costUsd: 0.46, feeUsd: 0.02, settled: 1, won: 1, pnlUsd: 0.77 }])
  })

  it('quotes big parlays only on separate games, at a share of fair, when switched on', () => {
    const leg = (i: number) => ({ contract: `KXNBAGAME-99JAN0${i}AAA${'BCDEFGHIJ'[i]}BB-AAA`, side: 'no' as const })
    const six = [1, 2, 3, 4, 5, 6].map(leg)
    const seven = [...six, leg(7)]
    expect(makerLink(seven, 0, new Map(), MAKER_DEFAULTS)).toEqual({ skip: '7 legs' })
    const on = { ...MAKER_DEFAULTS, bigParlays: true }
    // Five and six legs lost the makers about 10c (2026-12-17): big parlays start at 7.
    expect(makerLink(six, 0, new Map(), on)).toEqual({ skip: '6 legs' })
    expect(makerLink(seven, 0, new Map(), on)).toEqual({ lift: 1, kind: 'big_parlay' })
    expect(makerLink([...six, { ...six[0]!, contract: six[0]!.contract.replace('-AAA', '-BBB') }], 0, new Map(), on)).toEqual({ skip: 'a big parlay with legs sharing a game' })
    expect(linkSkip('a big parlay with legs sharing a game')).toBe('big_shared_game')
    expect(makerLink([...six, leg(7), leg(8), leg(9), { contract: 'KXNBAGAME-99JAN09AAAZZBB-AAA', side: 'no' }], 0, new Map(), on)).toEqual({ skip: '10 legs' })
    expect(readMakerSettings({ bigMaxLegs: 5 }).bigMaxLegs).toBe(7)
    // Six legs at 60c: fair 4.67c, 25% of fair under it.
    const q = makerQuote(six.map(() => ({ mid: 0.6, spreadC: 2 })), 1, 0.2, null, 25) as MakerQuote
    expect(q.fairC).toBeCloseTo(4.67, 2)
    expect(100 - q.noBidC).toBeCloseTo(q.fairC + q.feeC + q.fairC * 0.25, 0)
    expect(q.yesBidC).toBeGreaterThanOrEqual(0.1)
  })

  it('runs a price test across margins and reads it by margin', () => {
    expect(readTestMargins('0.2, -0.4,, 0, -5, 0.2, x')).toEqual([-1, -0.4, 0, 0.2])
    expect(readMakerSettings({}).testMarginsC).toEqual([])
    const s = { ...MAKER_DEFAULTS, marginC: 0.5, testMarginsC: [-0.4, 0, 0.2] }
    expect(pickBaseMargin(s, 0)).toBe(-0.4)
    expect(pickBaseMargin(s, 0.99)).toBe(0.2)
    expect(pickBaseMargin({ ...s, testMarginsC: [] }, 0.5)).toBe(0.5)
    const rows = summarizeByMargin([
      { baseC: -0.4, outcome: 'taken', oursC: null, tradeC: null },
      { baseC: -0.4, outcome: 'lost_price', oursC: 51, tradeC: 50.8 },
      { baseC: -0.4, outcome: 'no_trade', oursC: null, tradeC: null },
      { baseC: 0.2, outcome: 'lost_price', oursC: 52, tradeC: 50.8 },
      { outcome: 'taken', oursC: null, tradeC: null }
    ])
    expect(rows).toEqual([
      { marginC: -0.4, quotes: 3, traded: 2, taken: 1, lostPrice: 1, medianGapC: 0.2, winPct: 50 },
      { marginC: 0.2, quotes: 1, traded: 1, taken: 0, lostPrice: 1, medianGapC: 1.2, winPct: 0 }
    ])
  })

  it('pulls a quote when a leg moves more than 2c, and keeps settings in bounds', () => {
    expect(booksMoved([{ mid: 0.5, spreadC: 2 }], [{ mid: 0.515, spreadC: 2 }])).toBe(false)
    expect(booksMoved([{ mid: 0.5, spreadC: 2 }], [{ mid: 0.53, spreadC: 2 }])).toBe(true)
    expect(booksMoved([{ mid: 0.5, spreadC: 2 }], [null])).toBe(true)
    expect(readMakerSettings({ marginC: -5, maxFillUsd: 'x' })).toMatchObject({ marginC: -1, maxFillUsd: MAKER_DEFAULTS.maxFillUsd })
  })
})
