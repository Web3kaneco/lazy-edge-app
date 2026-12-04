import { beforeEach, describe, expect, it, vi } from 'vitest'

// The requests the client sends, answered from `reply`.
const calls: { url: string; method: string; headers: Record<string, string> }[] = []
let reply: (url: string) => unknown = () => ({})
vi.mock('../src/main/data/http', () => ({
  HttpError: class HttpError extends Error {
    constructor(readonly status: number, readonly body: string, readonly url: string) { super(`HTTP ${status}`) }
  },
  requestJson: async (url: string, opts: { method?: string; headers?: Record<string, string> } = {}) => {
    calls.push({ url, method: opts.method ?? 'GET', headers: opts.headers ?? {} })
    return reply(url)
  }
}))
const secrets: Record<string, string> = {}
vi.mock('../src/main/store/vault', () => ({ vault: { get: (k: string) => secrets[k] ?? null } }))

const { NovigClient, novigProblem } = await import('../src/main/venues/novig')
const { HttpError } = await import('../src/main/data/http')

// Novig's published test key, labelled TEST KEY, NOT FOR PRODUCTION USE.
const TEST_PEM = '-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIJvNzamVA44euwrCHa4ZdHbACbiOx+HIYd07z4WUnIL3\n-----END PRIVATE KEY-----\n' // gitleaks:allow (Novig's published TEST KEY)

describe('the Novig connection', () => {
  beforeEach(() => { calls.length = 0; for (const k of Object.keys(secrets)) delete secrets[k] })

  it('says which key is missing before calling Novig', async () => {
    expect(await new NovigClient().test()).toEqual({ ok: false, detail: 'The key ID is not saved yet.' })
    secrets['novig.keyId'] = 'k-1'
    expect((await new NovigClient().test()).detail).toMatch(/private key is not saved/)
    expect(calls).toHaveLength(0)
  })

  it('reads the balance from paper by default, signed, and says it is read only', async () => {
    secrets['novig.keyId'] = '11111111-2222-3333-4444-555555555555'; secrets['novig.privateKeyPem'] = TEST_PEM
    reply = () => ({ keyId: secrets['novig.keyId'], balance: '1234.50000' })
    const r = await new NovigClient().test()
    expect(r).toEqual({ ok: true, detail: 'Connected to Novig paper (play money) with a trading key. Balance $1234.50. Novig is read only in this version: no bot trades there yet.' })
    expect(calls[0]!.url).toBe('https://api.paper.novig.com/v3/account/subaccounts/11111111-2222-3333-4444-555555555555/balance')
    expect(calls[0]!.headers).toMatchObject({ 'Novig-Key-Id': secrets['novig.keyId'] })
    expect(calls[0]!.headers['Novig-Signature']).toMatch(/^[A-Za-z0-9+/]+=*$/)
  })

  it('uses production only when production is chosen', async () => {
    secrets['novig.keyId'] = 'k'; secrets['novig.privateKeyPem'] = TEST_PEM; secrets['novig.environment'] = 'production'
    reply = () => ({ balance: '5.00000' })
    expect((await new NovigClient().test()).detail).toMatch(/^Connected to Novig \(real money\)/)
    expect(calls[0]!.url.startsWith('https://api.novig.com/')).toBe(true)
  })

  // 2026-12-02: the key Novig's website makes is the management key, which
  // Novig refuses as a subaccount address. It lists the subaccounts instead.
  it('reads a management key through its subaccounts', async () => {
    secrets['novig.keyId'] = 'mgmt-17e6'; secrets['novig.privateKeyPem'] = TEST_PEM; secrets['novig.environment'] = 'production'
    reply = (url) => {
      if (url.includes('/balance')) throw new HttpError(400, '{"code":"NOT_A_SUBACCOUNT_KEY","message":"That key does not reach a subaccount"}', url)
      return [{ keyId: 'sub-1', label: 'bots', balance: '120.25000' }, { keyId: 'sub-2', label: null, balance: '30.00000' }]
    }
    const c = new NovigClient()
    expect(await c.account()).toEqual({ kind: 'management', balanceUsd: 150.25, subaccounts: [
      { keyId: 'sub-1', label: 'bots', balanceUsd: 120.25 }, { keyId: 'sub-2', label: null, balanceUsd: 30 }
    ] })
    expect(calls.map((x) => x.url)).toEqual([
      'https://api.novig.com/v3/account/subaccounts/mgmt-17e6/balance',
      'https://api.novig.com/v3/account/subaccounts'
    ])
    const t = await c.test()
    expect(t.ok).toBe(true)
    expect(t.detail).toMatch(/management key\. It reaches 2 subaccounts holding \$150\.25 in all/)
  })

  it('passes other refusals through untouched', async () => {
    secrets['novig.keyId'] = 'k'; secrets['novig.privateKeyPem'] = TEST_PEM
    reply = (url) => { throw new HttpError(401, '{}', url) }
    expect((await new NovigClient().test()).detail).toMatch(/Novig refused the key/)
    expect(calls).toHaveLength(1)
  })

  it('says each refusal in plain words', () => {
    expect(novigProblem(new HttpError(400, '{"code":"NOT_A_SUBACCOUNT_KEY"}', 'u'), 'production')).toMatch(/management key/)
    expect(novigProblem(new HttpError(401, '{}', 'u'), 'paper')).toMatch(/made in Novig's paper environment/)
    expect(novigProblem(new HttpError(403, '<html>blocked</html>', 'u'), 'production')).toMatch(/VPN/)
    expect(novigProblem(new HttpError(404, '{}', 'u'), 'paper')).toMatch(/no subaccount/)
    expect(novigProblem(new Error('error:1E08010C:DECODER routines::unsupported'), 'paper')).toMatch(/whole PEM file/)
  })
})
