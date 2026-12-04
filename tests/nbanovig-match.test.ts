import { describe, expect, it } from 'vitest'
import { attachNovigQuotes } from '../src/main/data/nbanovig'

// Made up players and outcome ids.
const signal = (player: string): any => ({
  sport: 'NBA', lane: 'PROP', gameId: 'g1',
  prop: { player, stat: 'pts', line: 19.5, over: true },
  quotes: [{ venue: 'kalshi', contract: 'KXNBAPTS-99JAN01AWYHOM-X-20', side: 'yes', ask: 0.5, askSize: null, priceAgeS: null }]
})
const row = (player: string, id: string, line = 19.5): any => ({ game_id: 'g1', player, stat: 'pts', line, over: { ask: 0.48, ask_size: 10, outcome_id: id }, under: { ask: 0.54, outcome_id: `${id}-u` } })

describe('Novig prop matching', () => {
  it('attaches the one player at the same line', () => {
    const s = signal('Alex Sample')
    expect(attachNovigQuotes([s], [row('Alex Sample', 'o1'), row('Alex Sample', 'o2', 20.5)])).toBe(1)
    expect(s.quotes[1].contract).toBe('o1')
  })

  it('leaves the prop alone when an initial and surname match two players', () => {
    const s = signal('J. Sample')
    expect(attachNovigQuotes([s], [row('Jay Sample', 'o1'), row('Jon Sample', 'o2')])).toBe(0)
    expect(s.quotes).toHaveLength(1)
  })

  it('leaves the prop alone when two rows sit at the line', () => {
    const s = signal('Alex Sample')
    expect(attachNovigQuotes([s], [row('Alex Sample', 'o1'), row('Alex Sample', 'o2')])).toBe(0)
  })
})
