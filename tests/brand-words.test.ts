import { describe, expect, it } from 'vitest'
import { laneName, outcomeWords, phaseName, words } from '../src/shared/gatewords'

// The brand guide (2026-12-15): no code-style labels on a screen.
describe('plain words for engine codes', () => {
  it('says a skip with its gate in words', () => {
    expect(outcomeWords('skip:kill_switch')).toBe('Skipped: The kill switch is on')
    expect(outcomeWords('skip:some_new_gate')).toBe('Skipped: Some new gate')
    expect(outcomeWords('skip')).toBe('Skipped')
  })
  it('names known outcomes and falls back to words', () => {
    expect(outcomeWords('combo_skipped')).toBe('Combo skipped')
    expect(outcomeWords('exit_retry')).toBe('Sell retried')
    expect(outcomeWords('brand_new_thing')).toBe('Brand new thing')
  })
  it('names lanes and phases without capitals or underscores', () => {
    expect(laneName('TEAM_TOTAL')).toBe('Team total')
    expect(laneName('PROP')).toBe('Player prop')
    expect(phaseName('live')).toBe('in game')
    expect(words('settled')).toBe('Settled')
  })
})
