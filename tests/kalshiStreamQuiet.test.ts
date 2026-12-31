import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/data/kalshiWorker?nodeWorker', () => ({ default: () => { throw new Error('no worker in tests') } }))
const { KalshiStream, QUIET_RECONNECT_MS } = await import('../src/main/data/kalshiStream')
const { KalshiWire } = await import('../src/main/data/kalshiWire')

// 2026-12-21: Kalshi's prices stopped at 8:19 AM and nothing reconnected, so
// every price that night was read over the web and cycles ran 18 to 29s.
describe('a price stream that goes quiet', () => {
  afterEach(() => vi.useRealTimers())

  const opened = () => {
    const closes: number[] = []
    const opens: string[] = []
    const s = new KalshiStream(() => ({ wsConnection: () => ({ urls: ['wss://example.invalid'], headers: {} }) }) as any)
    ;(s as any).transport = { open: (u: string) => opens.push(u), close: () => closes.push(1) }
    ;(s as any).wanted = true
    ;(s as any).on({ t: 'open' })
    return { s, closes, opens }
  }

  it('drops and reopens a socket with no message for a minute, and leaves a live one alone', () => {
    vi.useFakeTimers()
    const { s, closes, opens } = opened()
    const t0 = Date.now()
    ;(s as any).on({ t: 'tops', at: t0, rows: [['KXNBAGAME-99JAN01AAABBB-AAA', 40, 42, 5, t0]] })
    expect(s.checkQuiet(t0 + QUIET_RECONNECT_MS - 1000)).toBe(false)
    expect(s.top('KXNBAGAME-99JAN01AAABBB-AAA')).not.toBeNull()
    expect(s.checkQuiet(t0 + QUIET_RECONNECT_MS + 1000)).toBe(true)
    expect(closes).toHaveLength(1)
    expect(s.connected()).toBe(false)
    expect(s.top('KXNBAGAME-99JAN01AAABBB-AAA')).toBeNull()
    expect(s.problem).toMatch(/^No prices from Kalshi for 61s/)
    vi.advanceTimersByTime(2000)
    expect(opens).toHaveLength(1)
  })

  it('backs off on a socket that opens but never sends prices, and resets once prices come', () => {
    const { s } = opened()
    ;(s as any).on({ t: 'close', code: 1006, reason: '' })
    ;(s as any).on({ t: 'open' })
    ;(s as any).on({ t: 'close', code: 1006, reason: '' })
    expect((s as any).retryMs).toBe(8000)
    ;(s as any).on({ t: 'open' })
    ;(s as any).on({ t: 'tops', at: Date.now(), rows: [] })
    expect((s as any).retryMs).toBe(2000)
    s.stop()
  })

  it('drops the whole socket when Kalshi keeps dropping the price channel', () => {
    vi.useFakeTimers()
    const out: { t: string }[] = []
    const w = new KalshiWire((e) => out.push(e))
    let terminated = 0
    ;(w as any).ws = { terminate: () => { terminated++ }, send: () => {} }
    for (let i = 0; i < 6; i++) {
      ;(w as any).resubscribing.clear()
      ;(w as any).resubscribe('ticker', 'Subscription buffer overflow (code 25)')
    }
    expect(terminated).toBe(1)
    expect(out.at(-1)).toMatchObject({ t: 'error' })
  })
})
