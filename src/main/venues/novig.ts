// The Novig connection (internal/novig-plan.md, phase 1). Read only for now:
// it proves the saved key works by reading the subaccount's balance. It is
// not yet a venue the engine trades on, so no bot can reach Novig until the
// later phases are built and switched on.
//
// Environments (docs.novig.com/api/environments): production is real money
// with identity and location checks; paper is play money. A key works only
// in the environment where it was made, so the environment is saved with it.
import { HttpError, requestJson } from '../data/http'
import { vault } from '../store/vault'
import { canonicalQuery, novigHeaders, novigKey } from './novigSign'

export type NovigEnvironment = 'paper' | 'production'
const HOSTS: Record<NovigEnvironment, string> = { production: 'https://api.novig.com', paper: 'https://api.paper.novig.com' }

export const novigHost = (): string => HOSTS[novigEnvironment()]

export const novigEnvironment =(): NovigEnvironment => (vault.get('novig.environment') === 'production' ? 'production' : 'paper')

export class NovigClient {
  configured(): boolean {
    return Boolean(vault.get('novig.keyId') && vault.get('novig.privateKeyPem'))
  }

  // A signed request. The body is signed exactly as it is sent. The key
  // pasted on Keys signs by default; orders are signed with the trading key
  // the app made for the bots' subaccount.
  async authed<T>(method: string, path: string, query: Record<string, string | number | undefined> = {}, body?: unknown, as: 'pasted' | 'trading' = 'pasted'): Promise<T> {
    const keyId = vault.get(as === 'trading' ? 'novig.tradingKeyId' : 'novig.keyId')
    const pem = vault.get(as === 'trading' ? 'novig.tradingKeyPem' : 'novig.privateKeyPem')
    if (!keyId || !pem) throw new Error(as === 'trading' ? 'No Novig trading key is saved; make one on Settings, Keys.' : 'Novig keys are not saved')
    const q = canonicalQuery(query)
    const raw = body === undefined ? '' : JSON.stringify(body)
    const headers = novigHeaders(novigKey(pem), keyId, method, path, q, raw, Date.now())
    // No retries: a retried order would be a second order.
    return requestJson<T>(`${HOSTS[novigEnvironment()]}${path}${q ? `?${q}` : ''}`, { method, headers, body, retries: 0 })
  }

  async balanceUsd(): Promise<number | null> {
    return (await this.account()).balanceUsd
  }

  // What the saved key reaches (docs.novig.com/api/concepts/account-model).
  // A trading key is one subaccount and reads its own balance, addressed by
  // its own key ID. The management key, the only kind Novig's website makes,
  // reaches every subaccount but places no orders; its key ID as a subaccount
  // address is refused with NOT_A_SUBACCOUNT_KEY, so it lists them instead.
  async account(): Promise<NovigAccount> {
    const keyId = vault.get('novig.keyId') ?? ''
    try {
      const res = await this.authed<{ balance?: string }>('GET', `/v3/account/subaccounts/${encodeURIComponent(keyId)}/balance`)
      return { kind: 'trading', balanceUsd: money(res.balance), subaccounts: [] }
    } catch (err) {
      if (!(err instanceof HttpError) || !/NOT_A_SUBACCOUNT_KEY/.test(err.body)) throw err
    }
    const res = await this.authed<unknown>('GET', '/v3/account/subaccounts')
    const obj = res as { subaccounts?: unknown[]; data?: unknown[] }
    const rows = (Array.isArray(res) ? res : obj.subaccounts ?? obj.data ?? []) as Record<string, unknown>[]
    const subaccounts = rows.map((r) => ({ keyId: String(r.keyId ?? ''), label: r.label ? String(r.label) : null, balanceUsd: money(r.balance) }))
    const known = subaccounts.filter((s) => s.balanceUsd !== null)
    return { kind: 'management', balanceUsd: known.length ? known.reduce((s, x) => s + x.balanceUsd!, 0) : null, subaccounts }
  }

  // Opens the bots' own subaccount with a key pair made here, signed by the
  // pasted management key (POST /v3/account/subaccounts). Only the public
  // half goes to Novig; the trading key ID that comes back is the
  // subaccount's address. Refused when a trading key is already saved, so a
  // second press never opens a second subaccount.
  async makeTradingKey(publicKeyPem: string, label: string): Promise<{ keyId: string; balanceUsd: number | null }> {
    if (vault.get('novig.tradingKeyId')) throw new Error('A Novig trading key is already saved for the bots.')
    const res = await this.authed<{ keyId?: string; balance?: string }>('POST', '/v3/account/subaccounts', {}, { label, publicKey: publicKeyPem, algorithm: 'Ed25519' })
    if (!res.keyId) throw new Error('Novig opened no subaccount: the reply had no key ID.')
    return { keyId: res.keyId, balanceUsd: money(res.balance) }
  }

  // Moves money between the cash wallet and the bots' subaccount, signed by
  // the management key. Novig answers 202 and applies it a moment later, so
  // the transfer is read back until it is Applied or Rejected.
  async transfer(amountUsd: number, direction: 'fund' | 'defund'): Promise<{ status: string; detail: string }> {
    const sub = vault.get('novig.tradingKeyId')
    if (!sub) throw new Error('Make the bots’ trading key first.')
    if (!(amountUsd > 0) || amountUsd > 100_000) throw new Error('Enter an amount above $0.')
    const amount = amountUsd.toFixed(5)
    const clientTransferId = `le-${direction}-${Date.now()}`
    const t = await this.authed<{ transferId?: string; status?: string; actualBalance?: string | null }>('POST', `/v3/account/subaccounts/${encodeURIComponent(sub)}/transfer`, {}, { direction, amount, clientTransferId })
    let status = t.status ?? 'Requested'
    let actual = t.actualBalance ?? null
    for (let i = 0; i < 8 && status === 'Requested' && t.transferId; i++) {
      await new Promise((r) => setTimeout(r, 750))
      const r = await this.authed<{ status?: string; actualBalance?: string | null }>('GET', `/v3/account/subaccounts/${encodeURIComponent(sub)}/transfers/${encodeURIComponent(t.transferId)}`)
      status = r.status ?? status
      actual = r.actualBalance ?? actual
    }
    const where = direction === 'fund' ? 'from your Novig cash to the bots’ subaccount' : 'from the bots’ subaccount back to your Novig cash'
    if (status === 'Applied') return { status, detail: `Moved $${amountUsd.toFixed(2)} ${where}.` }
    if (status === 'Rejected') return { status, detail: `Novig refused to move $${amountUsd.toFixed(2)} ${where}: the source held ${actual ? `$${Number(actual).toFixed(2)}` : 'less than that'}.` }
    return { status, detail: `Novig accepted the move of $${amountUsd.toFixed(2)} ${where} and has not applied it yet. Check the Novig card in a minute.` }
  }

  async test(): Promise<{ ok: boolean; detail: string }> {
    const env = novigEnvironment()
    const where = env === 'production' ? 'Novig (real money)' : 'Novig paper (play money)'
    if (!vault.get('novig.keyId')) return { ok: false, detail: 'The key ID is not saved yet.' }
    if (!vault.get('novig.privateKeyPem')) return { ok: false, detail: 'The private key is not saved yet.' }
    try {
      const a = await this.account()
      const usd = a.balanceUsd === null ? 'not shown' : `$${a.balanceUsd.toFixed(2)}`
      if (a.kind === 'trading') return { ok: true, detail: `Connected to ${where} with a trading key. Balance ${usd}. Novig is read only in this version: no bot trades there yet.` }
      const n = a.subaccounts.length
      return {
        ok: true,
        detail: `Connected to ${where} with your management key. It reaches ${n} subaccount${n === 1 ? '' : 's'} holding ${usd} in all. A management key reads the account but cannot place orders, so bots will need a trading key for one subaccount; a later version makes that key here. Novig is read only in this version.`
      }
    } catch (err) {
      return { ok: false, detail: novigProblem(err, env) }
    }
  }
}

export interface NovigAccount {
  kind: 'trading' | 'management'
  // The subaccount's balance for a trading key; every subaccount's together
  // for the management key. Null when Novig shows none.
  balanceUsd: number | null
  subaccounts: { keyId: string; label: string | null; balanceUsd: number | null }[]
}

// Novig's balances are decimal strings with five places.
function money(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// Novig's refusals in plain words.
export function novigProblem(err: unknown, env: NovigEnvironment): string {
  if (err instanceof HttpError) {
    if (err.status === 401) return `Novig refused the key. Check the key ID and the private key, and that the key was made in Novig's ${env === 'production' ? 'real money' : 'paper'} environment, since a key works only where it was made.`
    if (err.status === 403 && /<html/i.test(err.body)) return 'Novig refused this connection before reading the key, which it does for a VPN, a proxy or too many requests. Turn off any VPN and try again in a minute.'
    if (err.status === 403) return `Novig says this key cannot do that. A trading or read key for a subaccount is needed: ${err.body.slice(0, 160)}`
    if (/NOT_A_SUBACCOUNT_KEY/.test(err.body)) return 'That is a management key, which reaches the whole account but no single subaccount. Use the key ID of a trading key made for a subaccount.'
    if (err.status === 404) return 'Novig has no subaccount for this key ID. Use the key ID of a trading or read key made for a subaccount.'
    if (err.status === 429) return 'Novig is limiting requests right now. Try again in a minute.'
    return `Novig answered ${err.status}: ${err.body.slice(0, 160)}`
  }
  const msg = (err as Error).message
  if (/ed25519 or p-256/i.test(msg)) return 'That private key is not an Ed25519 or P-256 key, which are the two kinds Novig accepts.'
  if (/DECODER|PEM|asn1|bad base64/i.test(msg)) return 'The private key could not be read. Paste the whole PEM file, from -----BEGIN PRIVATE KEY----- to the end.'
  return `Could not reach Novig: ${msg.slice(0, 160)}`
}
