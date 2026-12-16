import { describe, expect, it } from 'vitest'
import { botVenues, isNovigLocationError, NOVIG_PAUSE_MS, usableVenues } from '../src/shared/venues'

const NOW = Date.parse('2099-01-01T12:00:00Z')
const bot = { market: { venues: ['kalshi', 'novig'] } } as Parameters<typeof botVenues>[0]

describe('Novig location pause', () => {
  it('knows a location refusal from other refusals', () => {
    expect(isNovigLocationError('GEOLOCATION_EXPIRED: Novig answered 451: A placement needs a device geolocation')).toBe(true)
    expect(isNovigLocationError('451')).toBe(true)
    expect(isNovigLocationError('INSUFFICIENT_BALANCE: not enough cash')).toBe(false)
    expect(isNovigLocationError('size_too_small: under one Novig contract 4510')).toBe(false)
    expect(isNovigLocationError(null)).toBe(false)
  })

  it('sends a live bot to Kalshi while Novig is paused, and back after', () => {
    const keyed = ['kalshi', 'novig'] as const
    expect(botVenues(bot, usableVenues(keyed, 'live', NOW + NOVIG_PAUSE_MS, NOW))).toEqual(['kalshi'])
    expect(botVenues(bot, usableVenues(keyed, 'live', NOW - 1, NOW))).toEqual(['kalshi', 'novig'])
    expect(botVenues(bot, usableVenues(keyed, 'live', null, NOW))).toEqual(['kalshi', 'novig'])
  })

  it('leaves paper bots pricing off Novig', () => {
    expect(usableVenues(['kalshi', 'novig'], 'paper', NOW + NOVIG_PAUSE_MS, NOW)).toEqual(['kalshi', 'novig'])
  })
})
