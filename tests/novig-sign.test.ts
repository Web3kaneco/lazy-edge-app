import { generateKeyPairSync, verify } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { canonicalQuery, novigKey, novigSignature, novigStringToSign } from '../src/main/venues/novigSign'

// Novig's own published test key and vectors (docs.novig.com/api-reference/
// spec-files/signing-vectors.json, keypair "ed25519-test-1", labelled TEST KEY,
// NOT FOR PRODUCTION USE).
const TEST_PEM = '-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIJvNzamVA44euwrCHa4ZdHbACbiOx+HIYd07z4WUnIL3\n-----END PRIVATE KEY-----\n' // gitleaks:allow (Novig's published TEST KEY)
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

describe('Novig request signing', () => {
  it('matches the published GET vector exactly', () => {
    const s = novigStringToSign(1755000000000, 'GET', '/api/orders/all', '', '')
    expect(s).toBe(`NOVIG-V3\n1755000000000\nGET\n/api/orders/all\n\n${EMPTY}`)
    expect(novigSignature(novigKey(TEST_PEM), s)).toBe('Joy/3dQBha3GmPeSqlXLvx871R/vRcm6eEJsRja82vzdEyfXulwC15+T+fDwVzvRHnwHJRurOatFQfVpw2M2DA==')
  })

  it('matches the published POST vector exactly', () => {
    const s = novigStringToSign(1755000000000, 'POST', '/api/orders', '', '')
    expect(novigSignature(novigKey(TEST_PEM), s)).toBe('HMhMgjvlkg7ftMQeXkct6okH9AaSGdv68hR2NtfW3GTOdFzYGLn7SAlo4Z4Y+JB7yNhR/LTA8MMMk6lkY9wHAA==')
  })

  it('signs a P-256 key in DER form that the public key verifies', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
    const s = novigStringToSign(1, 'GET', '/v3/time', '', '')
    const sig = Buffer.from(novigSignature(novigKey(pem), s), 'base64')
    expect(sig[0]).toBe(0x30) // a DER sequence, not raw r and s
    expect(verify('sha256', Buffer.from(s), { key: publicKey, dsaEncoding: 'der' }, sig)).toBe(true)
  })

  it('sorts and percent encodes the query', () => {
    expect(canonicalQuery({ marketType: 'POINTS', league: 'NBA', limit: 50 })).toBe('league=NBA&limit=50&marketType=POINTS')
    expect(canonicalQuery({ q: "a b!'" })).toBe('q=a%20b%21%27')
    expect(canonicalQuery({})).toBe('')
  })

  it('refuses a key that is neither Ed25519 nor P-256', () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 1024 })
    expect(() => novigSignature(privateKey, 'x')).toThrow(/Ed25519 or P-256/)
  })
})
