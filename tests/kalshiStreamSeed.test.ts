import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/data/kalshiWorker?nodeWorker', () => ({ default: () => { throw new Error('no worker in tests') } }))
const { KalshiStream } = await import('../src/main/data/kalshiStream')

// The engine stall of 2026-12-16: quiet markets were read over the web every
// cycle because Kalshi only sends a market when it changes.
describe('seeding the price stream from a web read', () => {
  const open = () => {
    const s = new KalshiStream(() => { throw new Error('unused') })
    ;(s as any).on({ t: 'open' })
    return s
  }

  it('keeps a read top until Kalshi sends a change, and never over a newer one', () => {
    const s = open()
    s.seed('KXNBASPREAD-26DEC16PHXDET-DET5', { bidC: 40, askC: 42, askSize: 10 }, 1000)
    expect(s.top('KXNBASPREAD-26DEC16PHXDET-DET5')).toMatchObject({ bidC: 40, askC: 42, askSize: 10 })
    ;(s as any).on({ t: 'tops', at: 2000, rows: [['KXNBASPREAD-26DEC16PHXDET-DET5', 43, 45, 5, 2000]] })
    // A read that began before Kalshi's change does not replace it.
    s.seed('KXNBASPREAD-26DEC16PHXDET-DET5', { bidC: 40, askC: 42, askSize: 10 }, 1500)
    expect(s.top('KXNBASPREAD-26DEC16PHXDET-DET5')).toMatchObject({ bidC: 43, askC: 45 })
  })

  it('seeds nothing while disconnected, nothing outside NFL and NBA, and forgets seeds on a drop', () => {
    const s = new KalshiStream(() => { throw new Error('unused') })
    s.seed('KXNBAGAME-26DEC16PHXDET-DET', { bidC: 40, askC: 42, askSize: 10 }, 1000)
    ;(s as any).on({ t: 'open' })
    expect(s.top('KXNBAGAME-26DEC16PHXDET-DET')).toBeNull()
    s.seed('KXMVECROSSCATEGORY-X', { bidC: 40, askC: 42, askSize: 10 }, 1000)
    expect(s.top('KXMVECROSSCATEGORY-X')).toBeNull()
    s.seed('KXNBAGAME-26DEC16PHXDET-DET', { bidC: 40, askC: 42, askSize: 10 }, 1000)
    ;(s as any).on({ t: 'dropped', channel: 'ticker', text: 'x' })
    expect(s.top('KXNBAGAME-26DEC16PHXDET-DET')).toBeNull()
  })
})
