// Novig request signing, version 3 (docs.novig.com/api/signing, read
// 2026-12-01). Every request carries Novig-Key-Id, Novig-Timestamp (Unix ms)
// and Novig-Signature, a standard padded base64 signature over six lines
// joined by a line feed with no trailing newline:
//
//   NOVIG-V3
//   {unix ms}
//   {METHOD}
//   {path, never decoded, without the host}
//   {canonical query: pairs sorted, percent encoded; empty when none}
//   {lowercase hex SHA-256 of the raw body; of zero bytes when empty}
//
// Ed25519 keys sign the string as it is; P-256 keys sign its SHA-256 and the
// signature is DER encoded (raw r and s are refused). Proven against Novig's
// own test vectors in tests/novig-sign.test.ts.
import { createHash, createPrivateKey, sign, type KeyObject } from 'node:crypto'

// RFC 3986: encodeURIComponent leaves !'()* alone, which RFC 3986 encodes.
const enc = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

// The query as Novig signs it: pairs sorted by name then value.
export function canonicalQuery(params: Record<string, string | number | undefined> | string = {}): string {
  const pairs: [string, string][] = typeof params === 'string'
    ? [...new URLSearchParams(params)]
    : Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])
  return pairs.map(([k, v]) => [enc(k), enc(v)] as const).sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&')
}

export function novigStringToSign(timestamp: number, method: string, path: string, query: string, body: string): string {
  const bodyHash = createHash('sha256').update(body, 'utf8').digest('hex')
  return ['NOVIG-V3', String(timestamp), method.toUpperCase(), path, query, bodyHash].join('\n')
}

export function novigKey(pem: string): KeyObject {
  return createPrivateKey(pem.replace(/\\n/g, '\n'))
}

export function novigSignature(key: KeyObject, toSign: string): string {
  const data = Buffer.from(toSign, 'utf8')
  const type = key.asymmetricKeyType
  if (type === 'ed25519') return sign(null, data, key).toString('base64')
  if (type === 'ec') return sign('sha256', data, { key, dsaEncoding: 'der' }).toString('base64')
  throw new Error('A Novig key must be Ed25519 or P-256.')
}

export function novigHeaders(key: KeyObject, keyId: string, method: string, path: string, query: string, body: string, now: number): Record<string, string> {
  return {
    'Novig-Key-Id': keyId,
    'Novig-Timestamp': String(now),
    'Novig-Signature': novigSignature(key, novigStringToSign(now, method, path, query, body))
  }
}
