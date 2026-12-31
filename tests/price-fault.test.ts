import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const home = mkdtempSync(join(tmpdir(), 'fault-'))
vi.mock('electron', () => ({ app: { getPath: () => home, isPackaged: false }, safeStorage: { isEncryptionAvailable: () => false } }))
const price = vi.fn()
vi.mock('../src/main/data/lazyedge', () => ({ lazyedge: { nflParlayPrice: price } }))
const { HttpError } = await import('../src/main/data/http')
const { priceFault, slipChance } = await import('../src/main/combos/slips')

const leg = (line: number) => ({ player: 'Player One', stat: 'rec_yds', over: true, line, gameId: '2099_01_AAA_BBB', ourP: 0.6 }) as never

describe('why a parlay price call gave no chance', () => {
  it('tells a refusal from an outage', () => {
    expect(priceFault(new HttpError(400, "bad leg: 'american'", 'https://api.example.com/x'))).toBe("the API refused the request (400: bad leg: 'american')")
    expect(priceFault(new HttpError(503, 'down', 'https://api.example.com/x'))).toBe('the API could not answer (503)')
    expect(priceFault(new HttpError(429, 'slow', 'https://api.example.com/x'))).toBe('the API could not answer (429)')
    expect(priceFault(new Error('timed out'))).toBe('no answer from the API (timed out)')
  })

  it('does not use a chance priced without how legs on one game move together', async () => {
    vi.useFakeTimers()
    const off = { our_prob: 0.31, correlation: { status: 'off', why: 'not loaded' } }
    price.mockReset().mockResolvedValueOnce(off).mockResolvedValueOnce({ our_prob: 0.35, correlation: { status: 'applied' } }).mockResolvedValueOnce(off)
    expect(await slipChance([leg(11), leg(12)])).toMatchObject({ p: null, fault: expect.stringContaining('not yet loaded') })
    vi.advanceTimersByTime(16_000)
    expect(await slipChance([leg(11), leg(12)])).toMatchObject({ p: 0.35, fault: null })
    // Legs on different games multiply anyway.
    expect(await slipChance([leg(13), { ...(leg(14) as object), gameId: '2099_01_CCC_DDD' } as never])).toMatchObject({ p: 0.31 })
    price.mockReset()
    vi.useRealTimers()
  })

  it('keeps a refusal ten minutes and asks again a minute after an outage', async () => {
    vi.useFakeTimers()
    price.mockRejectedValueOnce(new HttpError(400, 'bad leg', 'https://api.example.com/x'))
    expect((await slipChance([leg(1)])).fault).toMatch(/refused/)
    vi.advanceTimersByTime(9 * 60_000)
    await slipChance([leg(1)])
    expect(price).toHaveBeenCalledTimes(1)
    price.mockRejectedValueOnce(new Error('timed out')).mockResolvedValueOnce({ our_prob: 0.4 })
    expect((await slipChance([leg(2)])).p).toBeNull()
    vi.advanceTimersByTime(61_000)
    expect(await slipChance([leg(2)])).toMatchObject({ p: 0.4, fault: null })
    vi.useRealTimers()
  })
})
