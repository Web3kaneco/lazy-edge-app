import { describe, expect, it } from 'vitest'
import { readNovigRfqMessage } from '../src/main/data/novigRfq'
import { makerQuote, novigCollateral, novigPot, novigQuote, novigTickUp } from '../src/shared/maker'

// Novig's combo requests (docs.novig.com/api/rfq/socket, read 2026-12-21).
// The messages below are the docs' own examples.
describe("Novig's combo request socket", () => {
  it('reads a request, a taken quote, a fill and our own acks', () => {
    expect(readNovigRfqMessage({ ts: 1762790400123, type: 'rfq_created', rfqId: 'r1', outcomeIds: ['o1', 'o2'], expiresTs: 1762790403123, minWager: '15' })).toEqual({ t: 'rfq', rfq: { id: 'r1', outcomeIds: ['o1', 'o2'], expiresTs: 1762790403123, minWager: 15, at: 1762790400123 } })
    expect(readNovigRfqMessage({ ts: 1, type: 'quote_accepted', rfqId: 'r1', quoteId: 'q1', wager: '50', price: '0.45', clientId: 'c' })).toEqual({ t: 'accepted', rfqId: 'r1', quoteId: 'q1', wager: 50, price: 0.45 })
    expect(readNovigRfqMessage({ type: 'quote_executed', rfqId: 'r1', quoteId: 'q1', wager: '50', price: '0.45', executedTs: 9 })).toMatchObject({ t: 'executed', wager: 50, price: 0.45, at: 9 })
    expect(readNovigRfqMessage({ type: 'quote_unfilled', rfqId: 'r1', reason: 'taker_insolvent' })).toEqual({ t: 'unfilled', rfqId: 'r1', reason: 'taker_insolvent' })
    expect(readNovigRfqMessage({ nonce: 1, subscribed: ['quotes', 'rfq'] })).toEqual({ t: 'reply', nonce: 1, ok: true, text: 'subscribed' })
    expect(readNovigRfqMessage({ nonce: 6, superseded: { rfqId: 'r1' } })).toMatchObject({ ok: false, text: 'superseded' })
    expect(readNovigRfqMessage({ nonce: 7, error: { code: 'MAKER_LOCKED' } })).toEqual({ t: 'reply', nonce: 7, ok: false, text: 'MAKER_LOCKED' })
    // A request with no legs is not one.
    expect(readNovigRfqMessage({ type: 'rfq_created', rfqId: 'r2', outcomeIds: [] })).toBeNull()
  })
})

describe('a Novig quote', () => {
  it("rounds up to Novig's price grid", () => {
    expect(novigTickUp(0.4501)).toBe(0.455)
    expect(novigTickUp(0.45)).toBe(0.45)
    expect(novigTickUp(0.0312)).toBe(0.032)
    expect(novigTickUp(0.052)).toBe(0.055)
    expect(novigTickUp(0.9461)).toBe(0.95)
    expect(novigTickUp(0.9512)).toBe(0.952)
    expect(novigTickUp(1)).toBeNull()
  })

  it('keeps the margin without a fee and sizes the stake to the risk allowed', () => {
    // Two legs at 50c on different games: fair 25c; holding NO worth 75c, 0.5c
    // margin kept, so the requester pays at least 25.5c, on the grid 0.255.
    const q = makerQuote([{ mid: 0.5, spreadC: 2 }, { mid: 0.5, spreadC: 2 }], 1, 0.5)
    if ('skip' in q) throw new Error(q.skip)
    expect(q.noKeepC).toBe(74.5)
    const n = novigQuote(q, 20)!
    expect(n.price).toBe(0.255)
    // $20 at risk at 0.255 covers a $6.84 stake: a $26.82 pot.
    expect(n.maxWager).toBe(6.84)
    expect(n.worstUsd).toBeLessThanOrEqual(20)
    // Novig's $10 smallest stake at 0.255 would risk $29.22.
    expect(novigCollateral(10, 0.255)).toBe(29.22)
    expect(novigPot(42, 0.42)).toBe(100)
  })
})
