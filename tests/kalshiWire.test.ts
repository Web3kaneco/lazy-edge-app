import { afterEach, describe, expect, it, vi } from 'vitest'
import { KalshiWire, type WireEvent } from '../src/main/data/kalshiWire'

const feed = (w: KalshiWire, m: unknown): void => (w as unknown as { read(b: Buffer): void }).read(Buffer.from(JSON.stringify(m)))

describe('the Kalshi socket reader', () => {
  afterEach(() => vi.useRealTimers())

  it('keeps NFL and NBA prices, passes over the rest unparsed, and sends combo requests on', () => {
    vi.useFakeTimers()
    const out: WireEvent[] = []
    const w = new KalshiWire((e) => out.push(e))
    feed(w, { type: 'ticker', sid: 1, msg: { market_ticker: 'KXBTC15M-99JAN08-15', yes_bid_dollars: '0.5' } })
    feed(w, { type: 'ticker', sid: 1, msg: { market_ticker: 'KXNBAPTS-99JAN08BOSATL-X-20', yes_bid_dollars: '0.61', yes_ask_dollars: '0.63', yes_ask_size_fp: '40', yes_bid_size_fp: '25', ts_ms: 5 } })
    ;(w as unknown as { flush(): void }).flush()
    expect(out).toEqual([{ t: 'tops', at: expect.any(Number), rows: [['KXNBAPTS-99JAN08BOSATL-X-20', 61, 63, 40, 5, 25]] }])
    feed(w, { type: 'rfq_created', sid: 2, msg: { id: 'r1', creator_id: 'c', market_ticker: 'KXMVE-X', contracts_fp: '10', mve_selected_legs: [{ market_ticker: 'KXNBAGAME-99JAN08BOSATL-BOS', side: 'yes' }] } })
    expect(out.at(-1)).toMatchObject({ t: 'rfq', rfq: { id: 'r1', contracts: 10, legs: [{ contract: 'KXNBAGAME-99JAN08BOSATL-BOS', side: 'yes' }] } })
  })

  it("picks a channel up again when Kalshi drops it for a full buffer, and says so once it is back", () => {
    vi.useFakeTimers()
    const out: WireEvent[] = []
    const w = new KalshiWire((e) => out.push(e))
    feed(w, { id: 2, type: 'subscribed', msg: { channel: 'communications', sid: 7 } })
    feed(w, { type: 'error', sid: 7, msg: { code: 25, msg: 'Subscription buffer overflow' } })
    expect(out.at(-1)).toEqual({ t: 'dropped', channel: 'communications', text: 'Subscription buffer overflow (code 25)' })
    feed(w, { type: 'unsubscribed', sid: 7 })
    expect(out.filter((e) => e.t === 'dropped')).toHaveLength(1)
    feed(w, { id: 3, type: 'subscribed', msg: { channel: 'communications', sid: 9 } })
    expect(out.at(-1)).toEqual({ t: 'resubscribed', channel: 'communications' })
    // A command error with no channel is a plain error.
    feed(w, { id: 99, type: 'error', msg: { code: 9, msg: 'Authentication required' } })
    expect(out.at(-1)).toEqual({ t: 'error', text: 'Kalshi: Authentication required (code 9)' })
  })
})
