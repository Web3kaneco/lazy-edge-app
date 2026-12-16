import { describe, expect, it } from 'vitest'
import { edgePriceC, fairChance, linkUsed, makerEstimateC, makerRatio, maxPriceC, MF, priceVerdict, mfRows, pairSense, playerFacts, pricePair, sideMid, worthPricing, type QuoteRecord } from '../src/shared/marketfirst'

// Made up tickers and players, in the feed's shape.
const leg = (ticker: string, rung: number, mid: number, extra: Record<string, unknown> = {}) => ({ ticker, label: ticker, rung, kalshi_mid: mid, kalshi_bid: mid - 0.02, kalshi_ask: mid + 0.02, ...extra })
const row = (type: string, player: string, legs: unknown[], lift = 1.4, n_both = 400) => ({ game_id: 'g1', matchup: 'AAA at BBB', tip: '2099-01-01T00:00:00Z', type, player, team: 'BBB', why: 'w', lift, n_both, legs })

describe('market first pricing', () => {
  it('counts the whole link and never goes above the likelier leg', () => {
    expect(linkUsed(1.4)).toBeCloseTo(1.4, 6)
    expect(linkUsed(0.8)).toBe(1)
    expect(fairChance([0.5, 0.6], 1.4)).toBeCloseTo(0.42, 6)
    expect(fairChance([0.9, 0.95], 3)).toBe(0.9)
  })

  it('calls a quote within 2c of fair a fair price, and under fair less fee and 2 an edge', () => {
    expect(maxPriceC(0.36)).toBeCloseTo(38, 2)
    // 36% fair: 36 - 0.07 x 0.36 x 0.64 x 100 - 2
    expect(edgePriceC(0.36)).toBeCloseTo(36 - 1.6128 - 2, 2)
    expect(priceVerdict(32, 0.36)).toBe('edge')
    expect(priceVerdict(37.5, 0.36)).toBe('fair')
    expect(priceVerdict(38.5, 0.36)).toBe('over')
  })

  it('reads a side mid only from a two sided book', () => {
    expect(sideMid({ ask: 0.52, bid: 0.48 })).toEqual({ mid: 0.5, spreadC: 4 })
    expect(sideMid({ ask: 0.52, bid: null })).toBeNull()
    expect(sideMid(null)).toBeNull()
  })
})

describe('pairs that make sense', () => {
  const rows = mfRows({ combos: [
    row('P_p3', 'Sam Shooter', [leg('KXNBAPTS-99JAN01AAABBB-BBBSSHOOTER1-20', 20, 0.5), leg('KXNBA3PT-99JAN01AAABBB-BBBSSHOOTER1-2', 2, 0.55)]),
    row('P_p3', 'Ben Big', [leg('KXNBAPTS-99JAN01AAABBB-BBBBBIG1-15', 15, 0.5), leg('KXNBA3PT-99JAN01AAABBB-BBBBBIG1-2', 2, 0.2)]),
    row('P_pr', 'Ben Big', [leg('KXNBAPTS-99JAN01AAABBB-BBBBBIG1-15', 15, 0.5), leg('KXNBAREB-99JAN01AAABBB-BBBBBIG1-8', 8, 0.5)]),
    row('G_pw', 'Role Guy', [leg('KXNBAPTS-99JAN01AAABBB-BBBRGUY1-10', 10, 0.5), leg('KXNBAGAME-99JAN01AAABBB-BBB', 0, 0.6)])
  ] })
  const props = [{ players: [
    { player_name: 'Sam Shooter', team: 'BBB', projection: 24 }, { player_name: 'Ben Big', team: 'BBB', projection: 18 }, { player_name: 'Role Guy', team: 'BBB', projection: 9 }
  ] }]
  const facts = playerFacts(rows, props)

  it('reads shooters, bigs and top scorers from the feeds', () => {
    expect(rows).toHaveLength(4)
    expect(pairSense(rows[0]!, facts).ok).toBe(true)
    // Ben's 2+ threes at 20c: not a shooter, but a big at 8+ boards at 50c.
    expect(pairSense(rows[1]!, facts)).toMatchObject({ ok: false })
    expect(pairSense(rows[2]!, facts).ok).toBe(true)
    // Third on his team by projection.
    expect(pairSense(rows[3]!, facts).why).toContain('not one of his team')
  })

  it('reads a NO leg the other way when the feed sends a side', () => {
    const [r] = mfRows({ combos: [row('P_p3', 'X', [leg('KXNBAPTS-A-1', 20, 0.6, { side: 'no' }), leg('KXNBA3PT-A-2', 2, 0.55, { side: 'no' })])] })
    expect(r!.legs[0]).toMatchObject({ side: 'no' })
    expect(r!.legs[0]!.mid).toBeCloseTo(0.4, 6)
  })
})

describe('a pair at its books', () => {
  const book = (mid: number, spreadC = 4) => ({ mid, spreadC, askC: Math.round((mid * 100 + spreadC / 2) * 100) / 100 })

  it('keeps legs near the line with tight books and a 25% fair chance', () => {
    const v = pricePair({ lift: 1.4, nBoth: 400 }, [book(0.5), book(0.55)], null)
    expect(v.ok).toBe(true)
    if (v.ok) {
      expect(v.priced.fair).toBeCloseTo(0.385, 6)
      // No quotes yet: makers taken to charge the whole link and a little.
      expect(v.priced.makerFrom).toBe('prior')
      expect(v.priced.makerC).toBeCloseTo(v.priced.legsC * 1.4 * MF.priorMargin, 2)
      expect(worthPricing(v.priced)).toBe(false)
    }
  })

  it("classes 6 Dec's receiver pair as priced out before any quote, and a cross game combo at the legs' price", () => {
    // Ekeler, 6 Dec: legs 60c and 55c asks, mids 59.5 and 54.5, lift 1.41; makers asked 50.1c.
    const v = pricePair({ lift: 1.41, nBoth: null }, [{ mid: 0.595, spreadC: 1, askC: 60 }, { mid: 0.545, spreadC: 1, askC: 55 }], null)
    expect(v.ok && v.priced.makerC).toBeGreaterThan(45)
    expect(v.ok && worthPricing(v.priced)).toBe(false)
    expect(makerEstimateC(26.5, 1, null).c).toBeCloseTo(26.5 * MF.priorMargin, 2)
    expect(makerEstimateC(33, 1.41, 1.5)).toEqual({ c: 49.5, from: 'record' })
  })

  it('leaves out long shots, wide books, the floor and nested pairs, each with why', () => {
    expect(pricePair({ lift: 1.4, nBoth: 400 }, [book(0.17), book(0.55)], null)).toMatchObject({ ok: false, why: expect.stringContaining('away from the player') })
    expect(pricePair({ lift: 1.4, nBoth: 400 }, [book(0.5, 10), book(0.55)], null)).toMatchObject({ ok: false, why: expect.stringContaining('wide') })
    expect(pricePair({ lift: 1.1, nBoth: 400 }, [book(0.4), book(0.45)], null)).toMatchObject({ ok: false, why: expect.stringContaining('floor') })
    expect(pricePair({ lift: 1.9, nBoth: 400 }, [book(0.5), book(0.6)], null)).toMatchObject({ ok: false, why: expect.stringContaining('nested') })
    expect(pricePair({ lift: 1.4, nBoth: 20 }, [book(0.5), book(0.55)], null)).toMatchObject({ ok: false, why: expect.stringContaining('simulation runs') })
    expect(pricePair({ lift: 1.4, nBoth: 400 }, [null, book(0.55)], null)).toMatchObject({ ok: false })
  })

  it("keeps to the feed's main line, one rung either side, where it says", () => {
    const [r] = mfRows({ combos: [{ ...row('P_p3', 'X', [leg('KXNBAPTS-A-1', 20, 0.5), leg('KXNBA3PT-A-2', 2, 0.55)]), rung_offset_a: 2, rung_offset_b: null }] })
    expect(r!.legs.map((l) => l.offset)).toEqual([2, null])
    expect(pricePair(r!, [book(0.5), book(0.55)], null)).toMatchObject({ ok: false, why: expect.stringContaining('2 rungs from') })
    expect(pricePair({ ...r!, legs: [{ offset: -1 }, { offset: null }] }, [book(0.5), book(0.55)], null).ok).toBe(true)
  })

  it("reads makers' usual ask from the trader's own quotes, three or more of a kind", () => {
    const q = (ratio: number, kind = 'P_p3'): QuoteRecord => ({ at: Date.now(), kind, legsC: 20, lift: 1.4, fairC: 30, quoteC: 20 * ratio })
    expect(makerRatio([q(1.3), q(1.5)], 'P_p3')).toBeNull()
    expect(makerRatio([q(1.3), q(1.5), q(1.4), q(2, 'P_pr')], 'P_p3')).toEqual({ ratio: 1.4, n: 3 })
    const v = pricePair({ lift: 1.4, nBoth: 400 }, [book(0.5), book(0.55)], 1.4)
    expect(v.ok && v.priced.makerC).toBeCloseTo(v.ok ? v.priced.legsC * 1.4 : 0, 2)
    expect(MF.minQuotes).toBe(3)
  })
})
