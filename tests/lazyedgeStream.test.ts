import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/config', () => ({ API_BASE: 'https://api.lazyedge.net' }))
vi.mock('../src/main/store/vault', () => ({ vault: { get: () => null } }))

describe("Lazy Edge's NBA score stream", () => {
  it('reads each game in a SCORE_UPDATE and nothing else', async () => {
    const { readScores } = await import('../src/main/data/lazyedgeStream')
    const at = 1_000
    expect(readScores({ type: 'EDGE_UPDATE', edges: [] }, at)).toEqual([])
    expect(readScores({ type: 'SCORE_UPDATE', scores: [
      { game_id: '401810123', period: 3, clock: '4:12', home_score: 81, away_score: 77, seen_at: '2026-12-09T01:02:03Z' },
      { period: 1 }
    ] }, at)).toEqual([{ gameId: '401810123', period: 3, clock: '4:12', home: 81, away: 77, seenAt: Date.parse('2026-12-09T01:02:03Z'), at }])
  })
})
