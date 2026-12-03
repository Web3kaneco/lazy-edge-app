// Secrets, encrypted by Electron safeStorage, which on Windows is DPAPI bound
// to the Windows user account (decision 7). Plaintext exists only in memory in
// the main process. The renderer can ask whether a secret is set and see its
// last four characters; it can never read one back.
//
// The file is decrypted once at startup (init), so reads are synchronous.
// Writes are queued so two saves can never interleave and corrupt the file.
import { app, safeStorage } from 'electron'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type SecretName =
  | 'lazyedge.apiKey'
  | 'lazyedge.session'
  | 'kalshi.keyId'
  | 'kalshi.privateKeyPem'
  | 'polymarket.privateKey'
  | 'polymarket.funder'
  | 'polymarket.apiCreds'
  | 'novig.keyId'
  | 'novig.privateKeyPem'
  | 'novig.environment'
  // The bots' own subaccount and its trading key, made by the app with the
  // management key (2026-12-02). The private half never leaves this computer.
  | 'novig.tradingKeyId'
  | 'novig.tradingKeyPem'
  | 'ai.anthropic'
  | 'ai.openai'
  | 'ai.xai'
  | 'ai.ollamaUrl'

type Data = Partial<Record<SecretName, string>>

const file = (): string => join(app.getPath('userData'), 'vault.bin')

let cache: Data | null = null
let queue: Promise<void> = Promise.resolve()

function data(): Data {
  if (!cache) throw new Error('vault used before init')
  return cache
}

// Changes the vault on disk first and in memory only once the disk holds it,
// so the Keys screen never says "saved" for a key that would be gone after a
// restart (2026-12-02: a Novig key showed saved while vault.bin was unchanged).
// Changes run one at a time, each from the last one that reached the disk.
function persist(change: (d: Data) => Data): Promise<void> {
  const run = queue.then(async () => {
    const next = change({ ...data() })
    const tmp = `${file()}.tmp`
    try {
      writeFileSync(tmp, await safeStorage.encryptStringAsync(JSON.stringify(next)))
      renameSync(tmp, file()) // write then rename: a crash never corrupts the only copy
    } catch (err) {
      throw new Error(`Could not save to ${file()}: ${(err as Error).message}. Nothing was changed; close any program that may have the file open and try again.`)
    }
    cache = next
  })
  // A failed save is reported to its caller and never blocks the next one.
  queue = run.catch(() => {})
  return run
}

const HINTED = new Set(['kalshi.keyId', 'polymarket.funder', 'ai.ollamaUrl', 'novig.keyId', 'novig.environment', 'novig.tradingKeyId'])

export const vault = {
  async init(): Promise<void> {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Windows encryption is unavailable, refusing to store secrets')
    if (!existsSync(file())) { cache = {}; return }
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(readFileSync(file()))
    cache = JSON.parse(result)
    // The OS rotated its key; rewrite under the new one.
    if (shouldReEncrypt) await persist((d) => d)
  },

  get(name: SecretName): string | null {
    return data()[name] ?? null
  },

  async set(name: SecretName, value: string): Promise<void> {
    const trimmed = value.trim()
    if (!trimmed) throw new Error(`empty value for ${name}`)
    await persist((d) => ({ ...d, [name]: trimmed }))
  },

  async remove(name: SecretName): Promise<void> {
    await persist((d) => { delete d[name]; return d })
  },

  // The only view the renderer gets. Identifiers show their last four
  // characters so the user can tell which one is saved; private keys,
  // API keys and tokens show nothing at all.
  describe(): Record<string, { set: boolean; hint: string }> {
    const out: Record<string, { set: boolean; hint: string }> = {}
    // The Novig environment is a choice, not a secret, so it shows whole.
    for (const [k, v] of Object.entries(data())) out[k] = { set: true, hint: k === 'novig.environment' ? (v ?? '') : v && HINTED.has(k) ? `…${v.slice(-4)}` : '' }
    return out
  }
}
