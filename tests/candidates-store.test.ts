import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { Signal } from '../src/shared/signal'

const home = mkdtempSync(join(tmpdir(), 'cands-'))
vi.mock('electron', () => ({ app: { getPath: () => home } }))
const { candidates } = await import('../src/main/store/candidates')
const { tradingDay } = await import('../src/shared/day')

// Made up game and player, the shape the candidate test uses.
const contract = 'KXNBAREB-99JAN01AAABBB-AAAPLAYER1-8'
const signal: Signal = {
  key: `nba:401909331:PROP:${contract}`, sport: 'NBA', lane: 'PROP', phase: 'live', gameId: '401909331', title: 'AAA @ BBB Player One under 7.5 rebounds',
  signalType: 'BUY_UNDER', explicitSide: 'no', ourP: 0.7, rawP: 0.74, marketP: 0.62, edgePp: 8, label: 'PRICE_GAP', kelly: null, trigger: false, measured: false,
  clock: { period: 3, secondsRemaining: 972, overtime: false }, quotes: [{ venue: 'kalshi', contract, side: 'no', ask: 0.64, bid: 0.6, askSize: 40, priceAgeS: 0 }],
  prop: { line: 7.5, soFar: 4, over: false, teamLead: 3, player: 'Player One', stat: 'reb', liveModel: 'c2', pricedAt: 0, statsAt: 0 },
  why: null, receivedAt: 0
}

describe('candidate log row cap (2026-12-21)', () => {
  it('stops at the cap and leaves one marker line saying when', async () => {
    candidates.setCapForTest(3)
    const t0 = Date.parse('2099-01-01T01:00:00Z')
    for (let i = 0; i < 6; i++) candidates.note({ name: 'NBA Props', mode: 'live' }, signal, `try ${i}`, null, undefined, false, t0 + i * 1000)
    await candidates.flushNow()
    const lines = readFileSync(join(home, 'candidates', `${tradingDay(t0)}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(lines.filter(Array.isArray)).toHaveLength(3)
    const marks = lines.filter((l) => !Array.isArray(l))
    expect(marks).toEqual([{ capped_at_utc: '2099-01-01T01:00:03.000Z', max_rows: 3 }])
  })
})
