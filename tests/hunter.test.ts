import { describe, expect, it } from 'vitest'
import { comboKey, HUNTER_DEFAULTS, hunterCandidates, hunterVerdict, readHunterSettings, takerFeeC, usableLeg, type HunterLeg } from '../src/shared/hunter'

const NOW = Date.UTC(2026, 11, 18, 20)
let n = 0
const leg = (ourP: number, midC: number, o: Partial<HunterLeg> = {}): HunterLeg => {
  n++
  const code = o.gameCode ?? `G${n}`
  return { contract: `KXNBAGAME-${code}-T${n}`, side: 'yes', sport: 'NBA', gameId: `g${n}`, gameCode: code, title: `Team ${n} wins`, startsAt: NOW + 3_600_000, ourP, midC, bidC: midC - 1, spreadC: 2, ...o }
}
const opts = (o: Partial<Parameters<typeof hunterCandidates>[2]> = {}) => ({ now: NOW, asked: {}, legUse: {}, bought: new Set<string>(), limit: 5, ...o })

describe('combo hunter (2026-12-18)', () => {
  it('reads settings within bounds, defaults small', () => {
    expect(readHunterSettings({})).toEqual(HUNTER_DEFAULTS)
    expect(HUNTER_DEFAULTS.maxComboUsd).toBe(3)
    const s = readHunterSettings({ minGapC: -4, maxComboUsd: 999, maxLegs: 9, perRun: 'x' })
    expect(s.minGapC).toBe(0.5)
    expect(s.maxComboUsd).toBe(50)
    expect(s.maxLegs).toBe(4)
    expect(s.perRun).toBe(HUNTER_DEFAULTS.perRun)
  })

  it('keeps only pregame legs inside the price band where ours is over the mid by a believable gap', () => {
    expect(usableLeg(leg(0.6, 52), NOW)).toBe(true)
    expect(usableLeg(leg(0.5, 52), NOW)).toBe(false) // ours under the mid
    expect(usableLeg(leg(0.95, 52), NOW)).toBe(false) // a 43 point gap is model error
    expect(usableLeg(leg(0.62, 52), NOW)).toBe(true) // 10 points, the cap
    expect(usableLeg(leg(0.65, 52), NOW)).toBe(false) // 13 points, past the cap (12-18 TEN and NYG)
    expect(usableLeg(leg(0.6, 52, { flagged: true }), NOW)).toBe(false) // API flags the game RATING_Q
    expect(usableLeg(leg(0.97, 90), NOW)).toBe(false) // near certain
    expect(usableLeg(leg(0.6, 52, { spreadC: 10 }), NOW)).toBe(false) // wide book
    expect(usableLeg(leg(0.6, 52, { startsAt: NOW - 1 }), NOW)).toBe(false) // started
  })

  it('builds combos on different games only, best gap first, each leg once a look', () => {
    const a = leg(0.66, 57), b = leg(0.64, 57), c = leg(0.62, 57), d = leg(0.6, 57, { gameCode: a.gameCode })
    const out = hunterCandidates([a, b, c, d], { ...HUNTER_DEFAULTS, maxLegs: 2 }, opts())
    expect(out.length).toBeGreaterThan(0)
    for (const x of out) expect(new Set(x.legs.map((l) => l.gameCode)).size).toBe(x.legs.length)
    const seen = out.flatMap((x) => x.legs.map((l) => l.contract))
    expect(new Set(seen).size).toBe(seen.length)
    expect(out[0]!.legs.map((l) => l.contract).sort()).toEqual([a.contract, b.contract].sort())
    expect(out[0]!.ourC).toBeCloseTo(66 * 0.64, 1)
    expect(out[0]!.fairC).toBeCloseTo(32.49, 1)
  })

  it('needs the gap over fair to clear the fee before it asks', () => {
    const a = leg(0.56, 55), b = leg(0.56, 55)
    expect(hunterCandidates([a, b], HUNTER_DEFAULTS, opts())).toEqual([]) // about 1c over fair
  })

  it('never asks for the same combo twice within the repeat window, nor one already held', () => {
    const a = leg(0.65, 56), b = leg(0.65, 56)
    const key = comboKey([a, b])
    expect(hunterCandidates([a, b], HUNTER_DEFAULTS, opts()).map((x) => x.key)).toEqual([key])
    expect(hunterCandidates([a, b], HUNTER_DEFAULTS, opts({ asked: { [key]: NOW - 3_600_000 } }))).toEqual([])
    expect(hunterCandidates([a, b], HUNTER_DEFAULTS, opts({ asked: { [key]: NOW - 25 * 3_600_000 } })).length).toBe(1)
    expect(hunterCandidates([a, b], HUNTER_DEFAULTS, opts({ bought: new Set([key]) }))).toEqual([])
  })

  it('leaves out a leg already in as many of the day\'s combos as allowed', () => {
    const a = leg(0.64, 55), b = leg(0.62, 55), c = leg(0.6, 55)
    const out = hunterCandidates([a, b, c], { ...HUNTER_DEFAULTS, maxLegs: 2 }, opts({ legUse: { [a.gameCode]: 2 } }))
    expect(out.flatMap((x) => x.legs).some((l) => l.contract === a.contract)).toBe(false)
  })

  it('ranks by cents over fair a contract, so pairs come first and three legs once the pairs are asked', () => {
    const [a, b, c] = [leg(0.6, 50), leg(0.6, 50), leg(0.6, 50)]
    expect(hunterCandidates([a!, b!, c!], HUNTER_DEFAULTS, opts({ limit: 1 }))[0]!.legs.length).toBe(2)
    const asked = Object.fromEntries([[a, b], [a, c], [b, c]].map((p) => [comboKey(p as HunterLeg[]), NOW - 60_000]))
    const out = hunterCandidates([a!, b!, c!], HUNTER_DEFAULTS, opts({ limit: 1, asked }))
    expect(out[0]!.legs.length).toBe(3)
    expect(hunterCandidates([a!, b!, c!], { ...HUNTER_DEFAULTS, maxLegs: 2 }, opts({ limit: 1, asked }))).toEqual([])
  })

  it('counts the day limit by game, so two rungs of one spread are one game (12-18: five buys all on TEN)', () => {
    const ten2 = leg(0.6, 52, { gameCode: '99JAN01AAABBB' }), ten3 = leg(0.6, 52, { gameCode: '99JAN01AAABBB' }), b = leg(0.6, 52), c = leg(0.6, 52)
    const out = hunterCandidates([ten2, ten3, b, c], { ...HUNTER_DEFAULTS, maxLegs: 2 }, opts())
    expect(out.flatMap((x) => x.legs).filter((l) => l.gameCode === '99JAN01AAABBB').length).toBe(1) // one look, one TEN leg
    const later = hunterCandidates([ten2, ten3, b, c], { ...HUNTER_DEFAULTS, maxLegs: 2 }, opts({ legUse: { '99JAN01AAABBB': 2 } }))
    expect(later.flatMap((x) => x.legs).some((l) => l.gameCode === '99JAN01AAABBB')).toBe(false)
  })
  it('buys only when our chance beats the price by the gap after the taker fee', () => {
    expect(takerFeeC(50)).toBeCloseTo(1.75, 2)
    expect(hunterVerdict(40, 36, 2).buy).toBe(true) // 40 - 36 - 1.61 = 2.39
    expect(hunterVerdict(40, 37, 2).buy).toBe(false) // 1.36 left
    expect(hunterVerdict(40, 41, 2).buy).toBe(false)
    expect(hunterVerdict(40, 36, 2).why).toMatch(/over the 2c gap/)
  })
})
