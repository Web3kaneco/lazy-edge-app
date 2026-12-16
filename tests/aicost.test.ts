import { describe, expect, it } from 'vitest'
import { AI_USES_DEFAULT, aiCostUsd, aiRecap, deskPrint, readUses, WATCH, watchDecision } from '../src/shared/aicost'

describe('what the AI costs', () => {
  it('prices Claude by model, Ollama free, others unknown', () => {
    expect(aiCostUsd('claude-sonnet-5-5', 10_000, 2_000)).toBeCloseTo(0.04, 6)
    expect(aiCostUsd('claude-opus-5-5', 27_000, 4_000)).toBeCloseTo(0.188, 6)
    expect(aiCostUsd('claude-haiku-5-5', 1_000_000, 0)).toBeCloseTo(0.1, 6)
    expect(aiCostUsd('ollama:llama3', 50_000, 5_000)).toBe(0)
    expect(aiCostUsd('gpt-5', 1000, 1000)).toBeNull()
  })
})

describe('what the trader lets the AI do', () => {
  it('starts with questions on and watching and recaps off', () => {
    expect(AI_USES_DEFAULT).toMatchObject({ questions: true, watch: false, recap: false, capUsd: 1 })
    expect(readUses(undefined)).toEqual(AI_USES_DEFAULT)
    expect(readUses({ watch: true })).toMatchObject({ watch: true, questions: true, recap: false })
  })

  it('keeps the daily limit between 10 cents and $20', () => {
    expect(readUses({ capUsd: 0 }).capUsd).toBe(0.1)
    expect(readUses({ capUsd: 500 }).capUsd).toBe(20)
    expect(readUses({ capUsd: Number.NaN }).capUsd).toBe(1)
  })
})

describe('when the desk reads on its own', () => {
  const on = readUses({ watch: true })
  const base = { uses: on, liveGames: 3, now: 10 * WATCH.everyMs, lastAiAt: null, lastPrint: null, print: deskPrint({ tradesToday: 4, settledToday: 1, open: 3 }), readsToday: 0, spentToday: 0 }

  it('reads when watching, a game is live and nothing stops it', () => {
    expect(watchDecision(base)).toEqual({ read: true })
  })

  it('never reads with Watch off or no live game, however many positions are open', () => {
    expect(watchDecision({ ...base, uses: readUses({}) })).toEqual({ read: false, why: 'off' })
    expect(watchDecision({ ...base, liveGames: 0 })).toEqual({ read: false, why: 'no live games' })
  })

  it('stops at the daily limit and at 15 reads', () => {
    expect(watchDecision({ ...base, spentToday: 1 })).toEqual({ read: false, why: 'limit' })
    expect(watchDecision({ ...base, readsToday: WATCH.maxReads })).toEqual({ read: false, why: 'reads' })
  })

  it('waits 20 minutes, and reads again only when something changed', () => {
    expect(watchDecision({ ...base, lastAiAt: base.now - WATCH.everyMs + 1 })).toEqual({ read: false, why: 'too soon' })
    expect(watchDecision({ ...base, lastAiAt: base.now - WATCH.everyMs, lastPrint: base.print })).toEqual({ read: false, why: 'nothing changed' })
    expect(watchDecision({ ...base, lastAiAt: base.now - WATCH.everyMs, lastPrint: deskPrint({ tradesToday: 3, settledToday: 1, open: 3 }) })).toEqual({ read: true })
  })

  it('writes the recap with the AI only when switched on and under the limit', () => {
    expect(aiRecap(readUses({}), 0)).toBe(false)
    expect(aiRecap(readUses({ recap: true }), 0.5)).toBe(true)
    expect(aiRecap(readUses({ recap: true }), 1)).toBe(false)
  })
})
