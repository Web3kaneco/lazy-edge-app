import { describe, expect, it, vi } from 'vitest'

// 2026-12-18: the engine read about 60 Novig books one by one each cycle,
// both outcomes of a market apart, on 15s timeouts with two retries. One read
// now serves both outcomes for two seconds, and gives up after three seconds.
const calls: { url: string; opts: { timeoutMs?: number; retries?: number } }[] = []
let fail = false
vi.mock('../src/main/data/http', () => ({
  HttpError: class HttpError extends Error {},
  requestJson: async (url: string, opts: { timeoutMs?: number; retries?: number } = {}) => {
    calls.push({ url, opts })
    if (url.includes('/catalog/markets?')) {
      return url.includes('league=NBA&marketType=POINTS') ? { items: [{ marketId: 'm1', outcomes: [{ outcomeId: 'over' }, { outcomeId: 'under' }] }] } : { items: [] }
    }
    if (fail) throw new Error('timed out')
    return { orders: { over: [{ price: 0.55, qty: 100 }], under: [{ price: 0.4, qty: 100 }] } }
  }
}))
vi.mock('../src/main/store/vault', () => ({ vault: { get: () => null } }))

const { NovigVenue, NOVIG_BOOK_TIMEOUT_MS } = await import('../src/main/venues/novigVenue')
const books = (): typeof calls => calls.filter((c) => c.url.includes('/book'))

describe('Novig book reads', () => {
  it('reads a market once for both outcomes, quickly given up', async () => {
    const v = new NovigVenue({} as never)
    const [a, b] = await Promise.all([v.quote('over', 'yes'), v.quote('under', 'yes')])
    expect(a?.ask).not.toBeNull()
    expect(b?.ask).not.toBeNull()
    expect(books()).toHaveLength(1)
    expect(books()[0]!.opts).toEqual({ timeoutMs: NOVIG_BOOK_TIMEOUT_MS, retries: 0 })
  })

  it('reads again after two seconds, and after a failed read', async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] })
    try {
      calls.length = 0
      const v = new NovigVenue({} as never)
      await v.quote('over', 'yes')
      vi.setSystemTime(Date.now() + 2_100)
      await v.quote('over', 'yes')
      expect(books()).toHaveLength(2)
      fail = true
      vi.setSystemTime(Date.now() + 2_100)
      await expect(v.quote('over', 'yes')).rejects.toThrow()
      fail = false
      await v.quote('over', 'yes')
      expect(books()).toHaveLength(4)
    } finally {
      vi.useRealTimers()
    }
  })
})
