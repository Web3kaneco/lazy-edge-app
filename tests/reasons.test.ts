import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GATES } from '../src/shared/gatewords'
import { detailWords, skipWords, takeWords } from '../src/shared/reasons'

describe('why a bot passed on a play', () => {
  it('says the figures that decided it', () => {
    expect(skipWords('min_edge', '-0.80pp < 0pp')).toBe('The price is 0.8 points higher than our number')
    expect(skipWords('min_edge', '2.14pp < 5pp')).toBe('Our number is only 2.1 points above the price; this bot needs ours to be 5 points above')
    expect(skipWords('min_chance', '55.8% < 60%')).toBe('Our chance is 55.8%; this bot needs 60%')
    expect(skipWords('max_edge', 'our 67.5% is 16.5 points above 51c, over 15')).toMatch(/^Our 67.5% is 16.5 points above the 51c price/)
    expect(skipWords('final_seconds', '180s left')).toBe('Only 3 minutes left in the game, too late for this bot')
    expect(skipWords('final_seconds', 'unknowns left')).toBe('The time left in the game is not known')
    expect(skipWords('stale_numbers', 'box score 47s old, over 45s')).toBe("The player's box score was 47 seconds old; the limit is 45")
    expect(skipWords('game_cap', '$100.00 + $5.00 > $102.00')).toBe('This bot has $100.00 on this game; $5.00 more would pass its $102.00 limit')
    expect(skipWords('bot_drawdown', '-20.00')).toBe('This bot is down $20.00 today and hit its daily stop')
    expect(skipWords('held_by_other_bot', 'NBA Props already holds this bet with real money (YES KXNBAAST-99JAN01AAABBB-X-6)')).toBe('NBA Props already holds this bet with real money')
    expect(skipWords('ast_under_room', '3 more assists and the under still wins; skipped at 2 to 3')).toMatch(/could add 3 more assists/)
  })

  it('leaves out a venue that was never in play', () => {
    expect(skipWords('no_venue', 'kalshi:ev -0.27c, novig:paper prices off Kalshi')).toBe("At Kalshi's price this loses about 0.3c a contract after the fee")
    expect(skipWords('no_venue', 'novig:unfunded, kalshi:band 88c')).toBe("Kalshi's price of 88c is outside this bot's price range")
    expect(skipWords('no_venue', 'novig:no key, kalshi:unfunded')).toBe('No Novig key is in use for this bot. Not enough cash on Kalshi')
    expect(skipWords('no_venue', 'no quotes')).toBe(`${GATES.no_venue}: no quotes`)
  })

  it('shows a detail it does not know as it is, and never an empty reason', () => {
    expect(skipWords('min_edge', 'something new')).toBe(`${GATES.min_edge}: something new`)
    expect(skipWords('clock_unknown', '')).toBe(GATES.clock_unknown)
    expect(skipWords('made_up_gate', '')).toBe('Made up gate')
    expect(detailWords('skip:min_chance', '55.8% < 60%')).toMatch(/needs 60%/)
    expect(detailWords('filled', 'YES 3 @ 70c on kalshi')).toBe('YES 3 @ 70c on kalshi')
  })

  it('has words for every check the rules can fail', () => {
    const src = readFileSync('src/main/rules/gates.ts', 'utf8')
    const gates = [...new Set([...src.matchAll(/skip\('([a-z0-9_]+)'/g)].map((m) => m[1]!))]
    expect(gates.length).toBeGreaterThan(40)
    expect(gates.filter((g) => !GATES[g])).toEqual([])
  })
})

describe('why a bot took a play', () => {
  const rules = { minEdgePp: 3, minEvCents: 0.5, edgeHaircut: 1, priceBandC: [20, 85] as [number, number], maxTradeUsd: 2, maxContracts: 100, basis: 'edge' as const }
  const t = { limitPriceC: 70, avgFillC: 70, filledContracts: 2, evCents: 2.63, play: { ourP: 0.741 }, rules }

  it('gives our chance, the price, the rule and the stake', () => {
    expect(takeWords(t)).toEqual([
      'We gave it 74.1% to win and it cost 70c, 4.1 points under our number. This bot needs 3 points.',
      'After the fee we expected about 2.6c a contract.',
      '2 contracts: $1.40 to win $0.60, before the fee.'
    ])
  })

  it('reads a pick, an unfilled order, a combo and an old ticket', () => {
    expect(takeWords({ ...t, rules: { ...rules, basis: 'pick' } })[0]).toBe('This is our pick. We gave it 74.1% to win and it cost 70c, 4.1 points under our number.')
    expect(takeWords({ ...t, avgFillC: null, filledContracts: 0 })).toHaveLength(2)
    expect(takeWords({ ...t, legs: [{}, {}] })).toEqual([])
    expect(takeWords({ ...t, play: undefined })).toEqual([])
  })
})
