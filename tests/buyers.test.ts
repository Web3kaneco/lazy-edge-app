import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buyerRecords, buyerSkip, gradable, gradeNight, HIDDEN_BUYER, isSharp, type AskedParlay, type BuyerNight } from '../src/shared/buyers'
import { MAKER_DEFAULTS, MAKER_SKIP_WORDS, makerLoosened, readMakerSettings } from '../src/shared/maker'

let home = ''
vi.mock('electron', () => ({ app: { getPath: () => home } }))
import { BuyerBook } from '../src/main/combos/buyers'

// Made up buyers and games.
const A = 'buyer-aaaaaaaa', B = 'buyer-bbbbbbbb'
const game = (n: number): string => `KXNFLGAME-99JAN01AA${n}BB${n}-AA${n}`
const ask = (creator: string, market: string, legs: AskedParlay['legs']): AskedParlay => ({ creator, market, legs })
const rules = { skipHidden: true, skipSharps: true, repeatLimit: 3 }
const plain = { blocked: false, allowed: false, sharp: false, asks: 1 }

describe('who is sold to', () => {
  it('skips a hidden buyer, a sharp and a repeat asker, each on its own switch', () => {
    expect(buyerSkip(HIDDEN_BUYER, plain, rules)).toBe('hidden_buyer')
    expect(buyerSkip('', plain, rules)).toBe('hidden_buyer')
    expect(buyerSkip(HIDDEN_BUYER, plain, { ...rules, skipHidden: false })).toBeNull()
    expect(buyerSkip(A, { ...plain, sharp: true }, rules)).toBe('sharp_buyer')
    expect(buyerSkip(A, { ...plain, sharp: true }, { ...rules, skipSharps: false })).toBeNull()
    expect(buyerSkip(A, { ...plain, asks: 3 }, rules)).toBeNull()
    expect(buyerSkip(A, { ...plain, asks: 4 }, rules)).toBe('repeat_buyer')
    expect(buyerSkip(A, { ...plain, asks: 999 }, { ...rules, repeatLimit: 0 })).toBeNull()
  })

  it('puts a choice made by hand over the lists', () => {
    expect(buyerSkip(A, { ...plain, allowed: true, sharp: true, asks: 99 }, rules)).toBeNull()
    expect(buyerSkip(A, { ...plain, blocked: true }, { skipHidden: false, skipSharps: false, repeatLimit: 0 })).toBe('blocked_buyer')
  })

  it('is part of the settings, and turning a rule off is called looser', () => {
    expect(readMakerSettings({ marginC: 1 })).toMatchObject({ skipHidden: true, skipSharps: true, repeatLimit: 25 })
    expect(readMakerSettings({ skipHidden: false, repeatLimit: 0 })).toMatchObject({ skipHidden: false, repeatLimit: 0 })
    expect(makerLoosened(MAKER_DEFAULTS, { ...MAKER_DEFAULTS, skipHidden: false, skipSharps: false, repeatLimit: 0 })).toHaveLength(3)
    expect(makerLoosened(MAKER_DEFAULTS, { ...MAKER_DEFAULTS, repeatLimit: 5 })).toEqual([])
    expect(makerLoosened({ ...MAKER_DEFAULTS, repeatLimit: 0 }, MAKER_DEFAULTS)).toEqual([])
    for (const k of ['hidden_buyer', 'sharp_buyer', 'repeat_buyer', 'blocked_buyer'] as const) expect(MAKER_SKIP_WORDS[k]).toBeTruthy()
  })
})

describe('grading buyers', () => {
  const two = (m: number, n: number): AskedParlay['legs'] => [[game(1), 'yes', m], [game(2), 'yes', n]]
  it('leaves out what has no real price', () => {
    expect(gradable(ask(A, 'M', two(60, 40)))).toBe(true)
    // A finished game's empty book reads as exactly 50c.
    expect(gradable(ask(A, 'M', two(60, 50)))).toBe(false)
    expect(gradable(ask(A, 'M', two(60, 99)))).toBe(false)
    expect(gradable(ask(A, 'M', [[game(1), 'yes', 60], [game(2), 'yes', null]]))).toBe(false)
    expect(gradable(ask(A, 'M', [[game(1), 'yes', 60], [game(1), 'yes', 40]]))).toBe(false)
    expect(gradable({ ...ask(A, 'M', two(60, 40)), misses: 1 })).toBe(false)
    expect(gradable(ask(HIDDEN_BUYER, 'M', two(60, 40)))).toBe(false)
  })

  it('sets a buyer against the others that night, so a good night for all makes no sharp', () => {
    const rows = [A, B].flatMap((c) => [1, 2, 3, 4, 5].map((i) => ask(c, `M${i}`, two(60, 40))))
    const night = gradeNight(rows, new Map([[game(1), 'yes'], [game(2), 'yes']]))
    expect(night[A]![0]).toBe(5)
    expect(night[A]![1]).toBeCloseTo(0, 6)
    // The same parlay asked twice counts once, and four in a night are too few.
    expect(gradeNight([...rows.slice(0, 4), rows[0]!], new Map([[game(1), 'yes'], [game(2), 'yes']]))).toEqual({})
    // Nothing is graded until every leg has ended.
    expect(gradeNight(rows, new Map([[game(1), 'yes'], [game(2), null]]))).toEqual({})
  })

  it('calls a buyer sharp only after 30 parlays, 3 nights and most of them ahead', () => {
    const night = (n: number, over: number): Record<string, BuyerNight> => ({ [A]: [n, over, n * 2000] })
    const rec = (...x: Record<string, BuyerNight>[]) => buyerRecords(x)[0]!
    expect(isSharp(rec(night(12, 400), night(12, 400), night(12, 400)))).toBe(true)
    expect(isSharp(rec(night(18, 600), night(18, 600)))).toBe(false)
    expect(isSharp(rec(night(9, 400), night(9, 400), night(9, 400)))).toBe(false)
    expect(isSharp(rec(night(12, 1500), night(12, -10), night(12, -10)))).toBe(false)
    expect(isSharp(rec(night(12, 100), night(12, 100), night(12, 100)))).toBe(false)
  })
})

describe('the buyer list', () => {
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'buyers-')) })
  const kalshi = (r: Record<string, 'yes' | 'no' | null>, fail = false) => ({ settlements: vi.fn(async (t: string[]) => { if (fail) throw new Error('down'); return new Map(t.map((x) => [x, r[x] ?? null] as [string, 'yes' | 'no' | null])) }) })
  const legs = [{ contract: game(1), side: 'yes' as const }, { contract: game(2), side: 'no' as const }]

  it('counts one buyer asking for one parlay, afresh each day', () => {
    const b = new BuyerBook(() => kalshi({}))
    const at = Date.parse('2099-01-01T18:00:00Z')
    for (let i = 0; i < 4; i++) b.saw({ creatorId: A, market: 'M', legs }, at + i)
    b.saw({ creatorId: HIDDEN_BUYER, market: 'M', legs }, at)
    expect(b.skip(A, 'M', rules)).toBe('repeat_buyer')
    expect(b.skip(A, 'N', rules)).toBeNull()
    expect(b.skip(B, 'M', rules)).toBeNull()
    b.saw({ creatorId: A, market: 'M', legs }, at + 5)
    expect(b.view(rules)).toMatchObject({ asked: 6, hidden: 1, overLimit: 1, repeats: [{ id: A, asks: 5, legs: `${game(1)} + NO ${game(2)}` }] })
    b.saw({ creatorId: A, market: 'M', legs }, at + 86_400_000)
    expect(b.skip(A, 'M', rules)).toBeNull()
  })

  it('stays quick and keeps the busy askers when the list fills', () => {
    const b = new BuyerBook(() => kalshi({}))
    const at = Date.parse('2099-01-01T18:00:00Z')
    for (let i = 0; i < 6; i++) b.saw({ creatorId: A, market: 'M', legs }, at)
    const t = Date.now()
    for (let i = 0; i < 400_000; i++) b.saw({ creatorId: `buyer-${i}`, market: 'M', legs }, at + i)
    expect(Date.now() - t).toBeLessThan(5000)
    expect(b.skip(A, 'M', rules)).toBe('repeat_buyer')
  })

  it('keeps blocks and allows after a restart, and will not take the hidden ID', () => {
    const b = new BuyerBook(() => kalshi({}))
    b.mark(A, 'block'); b.mark(B, 'allow')
    expect(() => b.mark(HIDDEN_BUYER, 'block')).toThrow()
    const c = new BuyerBook(() => kalshi({}))
    expect(c.skip(A, 'M', rules)).toBe('blocked_buyer')
    c.mark(A, 'rules')
    expect(new BuyerBook(() => kalshi({})).skip(A, 'M', rules)).toBeNull()
  })

  it('grades past days from the request log, never today, and finds the sharp', async () => {
    const now = Date.parse('2099-01-10T18:00:00Z')
    mkdirSync(join(home, 'requests'))
    const results: Record<string, 'yes' | 'no'> = {}
    for (let i = 1; i <= 24; i++) results[game(i)] = i <= 12 ? 'yes' : 'no'
    // One buyer asks for winners, twenty others for losers, at the same prices.
    const lines = [...Array.from({ length: 12 }, (_, i) => i ? ask(A, `W${i}`, [[game(i), 'yes', 60], [game(i + 1 > 12 ? 1 : i + 1), 'yes', 61]]) : ask(A, 'W0', [[game(12), 'yes', 60], [game(2), 'yes', 61]])),
      ...Array.from({ length: 20 }, (_, p) => [13, 14, 15, 16, 17].map((i) => ask(`buyer-loser${p}`, `L${i}`, [[game(i), 'yes', 60], [game(i + 1), 'yes', 61]]))).flat()]
    const text = lines.map((x) => JSON.stringify(x)).join('\n') + '\n{"torn'
    writeFileSync(join(home, 'requests', '2099-01-07.jsonl.gz'), gzipSync(text))
    for (const d of ['08', '09', '10']) writeFileSync(join(home, 'requests', `2099-01-${d}.jsonl`), text)
    vi.useFakeTimers({ now, toFake: ['Date'] })
    try {
      const k = kalshi(results)
      const b = new BuyerBook(() => k, 0)
      expect([await b.gradeNext(now), await b.gradeNext(now), await b.gradeNext(now), await b.gradeNext(now)]).toEqual(['2099-01-09', '2099-01-08', '2099-01-07', null])
      expect(b.view(rules).sharps.map((s) => s.id)).toEqual([A])
      expect(b.skip(A, 'W1', rules)).toBe('sharp_buyer')
      b.mark(A, 'allow')
      expect(b.skip(A, 'W1', rules)).toBeNull()
      // Read back after a restart, and a day is graded again once, five days on.
      expect(new BuyerBook(() => k, 0).view(rules)).toMatchObject({ days: 3, sharps: [{ id: A, allowed: true }] })
      expect(JSON.parse(readFileSync(join(home, 'buyers', '2099-01-07.json'), 'utf8')).final).toBe(false)
      vi.setSystemTime(now + 2 * 86_400_000)
      expect(await b.gradeNext()).toBe('2099-01-10')
      expect(await b.gradeNext()).toBe('2099-01-07')
      expect(await b.gradeNext()).toBeNull()
    } finally { vi.useRealTimers() }
  })

  it('says when a grade failed and writes nothing', async () => {
    const now = Date.parse('2099-01-10T18:00:00Z')
    mkdirSync(join(home, 'requests'))
    writeFileSync(join(home, 'requests', '2099-01-09.jsonl'), [1, 2, 3, 4, 5].map((i) => JSON.stringify(ask(A, `M${i}`, [[game(1), 'yes', 60], [game(2), 'yes', 40]]))).join('\n'))
    const b = new BuyerBook(() => kalshi({}, true), 0)
    expect(await b.gradeNext(now)).toBeNull()
    expect(b.view(rules).problem).toContain('down')
    expect(existsSync(join(home, 'buyers', '2099-01-09.json'))).toBe(false)
  })
})
