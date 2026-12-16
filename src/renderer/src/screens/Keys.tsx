import { useEffect, useState } from 'react'
import { usdText } from '@shared/aicost'
import { api, useDesk } from '../api'
import { Tip } from '../ui'

// What the AI does (2026-12-06: "people may not want constant
// checks like this, so we need switches when they add the key", and "they
// have to select it and understand the costs"). Questions answer only when
// asked; watching and recaps run on their own, so they start off and stop
// at the daily limit.
function AiUsesCard() {
  const [desk, setDesk] = useDesk()
  const [cap, setCap] = useState('')
  const [err, setErr] = useState('')
  if (!desk) return null
  const u = desk.uses
  const set = async (next: Parameters<typeof api.deskUses>[0]): Promise<void> => {
    setErr('')
    try { setDesk(await api.deskUses(next)) } catch (e) { setErr((e as Error).message) }
  }
  const row = (key: 'questions' | 'watch' | 'recap', title: string, cost: string) => (
    <label key={key} className="row" style={{ alignItems: 'flex-start', gap: 10, margin: '0 0 12px', cursor: 'pointer' }}>
      <input type="checkbox" checked={u[key]} onChange={(e) => void set({ [key]: e.target.checked })} style={{ marginTop: 3 }} />
      <span><b>{title}</b><br /><span className="small muted">{cost}</span></span>
    </label>
  )
  const s = desk.spend
  return (
    <div className="card">
      <h2>What your AI does<Tip text="Costs are estimates for Claude Sonnet 5.5 at $2 per million tokens read and $10 per million written, from what a read sends today. The real amount is counted from each answer and shown below. Other providers' prices are not known here, so their calls are counted but not priced." /></h2>
      <p className="small muted" style={{ marginTop: 0 }}>Your AI key is billed by its provider for every answer. Choose what it may do.</p>
      {row('questions', 'Answer my questions', 'Ask LazyEdge, why a bot is not trading, and setting a bot by typing. Only when you ask, usually under 15 cents a question.')}
      {row('watch', 'Watch my bots during live games', `Reads your bots and suggests changes, only while a game is live and only when something changed: at most every 20 minutes and 15 times a day. About 3 to 4 cents a read.`)}
      {row('recap', 'Write the night recap', 'One written note on each bot after the last game. About 5 cents a night. Without it the recap is the plain numbers.')}
      <div className="field" style={{ marginBottom: 8 }}>
        <label>Daily limit for watching and recaps</label>
        <div className="row">
          <input type="number" min={0.1} max={20} step={0.5} placeholder={u.capUsd.toFixed(2)} value={cap} onChange={(e) => setCap(e.target.value)} style={{ maxWidth: 110 }} />
          <button className="btn" disabled={!(Number(cap) > 0)} onClick={() => void set({ capUsd: Number(cap) }).then(() => setCap(''))}>Save</button>
          <span className="small muted">Now {usdText(u.capUsd)} a day. Questions you ask still answer past it.</span>
        </div>
      </div>
      <p className="small" style={{ margin: 0 }}>Today: <b>{usdText(s.usd)}</b> across {s.calls} {s.calls === 1 ? 'call' : 'calls'}{s.unpriced ? ` (${s.unpriced} not priced)` : ''}{(s.by.watch || s.by.recap) ? `, ${usdText((s.by.watch?.usd ?? 0) + (s.by.recap?.usd ?? 0))} of it watching and recaps` : ''}.</p>
      {err && <p className="err small">{err}</p>}
    </div>
  )
}

interface SecretInput {
  name: string
  label: string
  hint?: string
  multiline?: boolean
  plain?: boolean // not secret, e.g. an address
}

const GROUPS: { title: string; target: string; lede: string; inputs: SecretInput[] }[] = [
  {
    title: 'Kalshi',
    target: 'kalshi',
    lede: 'Create an API key in Kalshi under Account, API keys. You get a key ID and a private key file. Paste both here; requests are signed on this computer and the key never leaves it. The Kalshi account and key are your own, Kalshi\'s member terms and Developer Agreement apply to your use of them, and LazyEdge is not affiliated with Kalshi.',
    inputs: [
      { name: 'kalshi.keyId', label: 'Key ID', plain: true },
      { name: 'kalshi.privateKeyPem', label: 'Private key (the whole PEM file)', multiline: true }
    ]
  },
  {
    title: 'Polymarket',
    target: 'polymarket',
    lede: 'Polymarket orders must be signed by your account key; its API key alone cannot place an order. Fund a wallet you use only for this, so a mistake can never reach your main holdings. Set the account type on the Account screen. Polymarket\'s terms, including where it may be used, apply to you, and LazyEdge is not affiliated with Polymarket.',
    inputs: [
      { name: 'polymarket.privateKey', label: 'Private key', hint: 'Email and Magic accounts: export it from Polymarket settings. Browser wallets: the key of the wallet you sign in with.' },
      { name: 'polymarket.funder', label: 'Polymarket profile address', plain: true, hint: 'The address shown on your Polymarket profile, which holds your USDC. Not needed for a plain wallet account.' }
    ]
  },
  { title: 'Anthropic', target: 'anthropic', lede: 'For questions, drafting bots and, if you switch them on below, watching and recaps. Default model Claude Sonnet 5.5. You pay Anthropic for what it uses.', inputs: [{ name: 'ai.anthropic', label: 'API key' }] },
  { title: 'OpenAI', target: 'openai', lede: 'For questions, drafting bots and, if you switch them on below, watching and recaps. You pay OpenAI for what it uses.', inputs: [{ name: 'ai.openai', label: 'API key' }] },
  { title: 'xAI', target: 'xai', lede: 'For questions, drafting bots and, if you switch them on below, watching and recaps. You pay xAI for what it uses.', inputs: [{ name: 'ai.xai', label: 'API key' }] },
  { title: 'Ollama (local)', target: 'ollama', lede: 'A model running on this computer. No key, no cost.', inputs: [{ name: 'ai.ollamaUrl', label: 'Address', plain: true, hint: 'Usually http://127.0.0.1:11434' }] }
]

// The Lazy Edge API key comes first: every bot reads its data through it. It
// is tested against the API before it is saved, unlike the venue keys.
function LazyEdgeKey({ saved, onChange }: { saved: boolean; onChange: () => Promise<void> }) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const run = async (fn: () => Promise<{ ok: boolean; text: string }>): Promise<void> => {
    setBusy(true); setMsg(null)
    try { setMsg(await fn()) } catch (e) { setMsg({ ok: false, text: (e as Error).message }) } finally { setBusy(false) }
  }
  const save = (): Promise<void> => run(async () => {
    const r = await api.setLazyEdgeKey(draft)
    setDraft('')
    await onChange()
    return r.planInactive
      ? { ok: false, text: 'Saved, but your LazyEdge plan is not active, so bots get no data until it is.' }
      : { ok: true, text: `Saved and working: ${r.tier} plan, key ${r.prefix}.` }
  })
  const test = (): Promise<void> => run(async () => {
    const s = await api.authStatus()
    if (!s.signedIn) return { ok: false, text: 'No key saved yet.' }
    return s.error ? { ok: false, text: s.error } : { ok: true, text: `Working: ${s.usage?.tier} plan, key ${s.usage?.prefix}, ${s.usage?.calls_today} calls today.` }
  })

  return (
    <div className="card">
      <h2>LazyEdge</h2>
      <p className="small muted" style={{ marginTop: 0 }}>Every bot reads its games, prices and chances through your LazyEdge API key. Make one at lazyedge.net/settings and paste it here. API access comes with a paid plan or 5 or more Lazy Lions in a linked wallet. The key is checked with LazyEdge before it is saved.</p>
      <div className="field" style={{ marginBottom: 10 }}>
        <label>API key {saved ? <span className="good">· saved</span> : <span className="bad">· not set, bots cannot trade</span>}</label>
        <input type="password" placeholder={saved ? 'Paste to replace' : ''} value={draft} onChange={(e) => setDraft(e.target.value)} autoComplete="off" />
        <div className="row" style={{ marginTop: 4 }}>
          <button className="btn primary" disabled={busy || !draft.trim()} onClick={save}>{busy ? 'Checking…' : 'Save'}</button>
          {saved && <button className="btn ghost" disabled={busy} onClick={() => run(async () => { await api.removeLazyEdgeKey(); await onChange(); return { ok: true, text: 'Removed from this computer, and the engine is stopped. Revoke the key at lazyedge.net/settings to stop it everywhere.' } })}>Remove</button>}
        </div>
      </div>
      <div className="row">
        <button className="btn" disabled={busy || !saved} onClick={test}>Test connection</button>
        {msg && <span className={`small ${msg.ok ? 'good' : 'bad'}`}>{msg.text}</span>}
      </div>
    </div>
  )
}

// Novig: the environment, the key ID and
// the private key, with Test reading the balance. A key pair can be made
// here, so only its public half ever needs to leave this computer. Read only
// for now: no bot trades on Novig until its trading phases are built.
function NovigKey({ keys, onChange }: { keys: Record<string, { set: boolean; hint: string }>; onChange: () => Promise<void> }) {
  const env = keys['novig.environment']?.hint === 'production' ? 'production' : 'paper'
  const [keyId, setKeyId] = useState('')
  const [pem, setPem] = useState('')
  const [made, setMade] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<{ ok: boolean; text: string } | null>): Promise<void> => {
    setBusy(true); setMsg(null)
    try { const r = await fn(); if (r) setMsg(r); await onChange() } catch (e) { setMsg({ ok: false, text: (e as Error).message }) } finally { setBusy(false) }
  }
  const keySet = Boolean(keys['novig.privateKeyPem']?.set)
  return (
    <div className="card">
      <h2>Novig</h2>
      <p className="small muted" style={{ marginTop: 0 }}>Make an API key for a Novig subaccount in your Novig profile, under Settings, Novig API. Start with Paper, Novig's play money, until the connection is proven. A key works only in the environment it was made in. Requests are signed on this computer and the private key never leaves it. Novig's terms, including where it may be used, apply to you, and LazyEdge is not affiliated with Novig. Bots trade on Novig only from the subaccount opened below, and only live bots with Novig ticked under Venues.</p>
      <div className="field" style={{ marginBottom: 10 }}>
        <label>Environment</label>
        <div className="row">
          {(['paper', 'production'] as const).map((e) => (
            <button key={e} className={`btn ${env === e ? 'on' : ''}`} disabled={busy} onClick={() => void run(async () => { await api.setKey('novig.environment', e); return null })}>
              {e === 'paper' ? 'Paper (play money)' : 'Production (real money)'}
            </button>
          ))}
        </div>
      </div>
      <div className="field" style={{ marginBottom: 10 }}>
        <label>Key ID {keys['novig.keyId']?.set && <span className="good">· saved {keys['novig.keyId']!.hint}</span>}</label>
        <input type="text" placeholder={keys['novig.keyId']?.set ? 'Paste to replace' : 'The key ID Novig shows for the key'} value={keyId} onChange={(e) => setKeyId(e.target.value)} autoComplete="off" />
        <div className="row" style={{ marginTop: 4 }}>
          <button className="btn" disabled={busy || !keyId.trim()} onClick={() => void run(async () => { await api.setKey('novig.keyId', keyId); setKeyId(''); return null })}>Save</button>
          {keys['novig.keyId']?.set && <button className="btn ghost" disabled={busy} onClick={() => void run(async () => { await api.removeKey('novig.keyId'); return null })}>Remove</button>}
        </div>
      </div>
      <div className="field" style={{ marginBottom: 10 }}>
        <label>Private key {keySet && <span className="good">· saved</span>}</label>
        <textarea placeholder={keySet ? 'Paste to replace' : '-----BEGIN PRIVATE KEY-----'} value={pem} onChange={(e) => setPem(e.target.value)} />
        <span className="hint">Paste the private key if you made it yourself, or press Make a key here and register the public key it shows with Novig.</span>
        <div className="row" style={{ marginTop: 4 }}>
          <button className="btn" disabled={busy || !pem.trim()} onClick={() => void run(async () => { await api.setKey('novig.privateKeyPem', pem); setPem(''); return null })}>Save</button>
          <button className="btn ghost" disabled={busy} onClick={() => void run(async () => {
            if (keySet && !confirm('Make a new key pair? It replaces the Novig private key saved on this computer, so the old key stops working here.')) return null
            const r = await api.novigNewKey(); setMade(r.publicKeyPem); setCopied(false)
            return { ok: true, text: 'Made an Ed25519 key pair. The private key is saved here. Register the public key below with Novig, then save the key ID Novig gives you.' }
          })}>Make a key here</button>
          {keySet && <button className="btn ghost" disabled={busy} onClick={() => void run(async () => { await api.removeKey('novig.privateKeyPem'); setMade(null); return null })}>Remove</button>}
        </div>
      </div>
      {made && (
        <div className="note" style={{ marginBottom: 10 }}>
          <b>Public key, to register with Novig.</b> It is safe to share; it cannot sign anything on its own.
          <textarea readOnly value={made} onFocus={(e) => e.target.select()} style={{ minHeight: 80, fontFamily: 'var(--mono)', fontSize: 12, marginTop: 6 }} />
          <button className="btn" onClick={() => void api.copy(made).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy public key'}</button>
        </div>
      )}
      <div className="row">
        <button className="btn" disabled={busy} onClick={() => void run(async () => { const r = await api.test('novig'); return { ok: r.ok, text: r.detail } })}>Test connection</button>
        {msg && <span className={`small ${msg.ok ? 'good' : 'bad'}`}>{msg.text}</span>}
      </div>
      {keys['novig.keyId']?.set && keySet && <NovigBots keys={keys} onChange={onChange} />}
    </div>
  )
}

// The bots' own Novig subaccount (2026-12-02). The key Novig's website makes
// is the management key, which places no orders; bots trade with a trading
// key for one subaccount, opened here with that management key, and only the
// money moved into it is theirs to trade.
function NovigBots({ keys, onChange }: { keys: Record<string, { set: boolean; hint: string }>; onChange: () => Promise<void> }) {
  const [amount, setAmount] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const has = Boolean(keys['novig.tradingKeyId']?.set)
  const run = async (fn: () => Promise<{ ok: boolean; text: string }>): Promise<void> => {
    setBusy(true); setMsg(null)
    try { setMsg(await fn()); await onChange() } catch (e) { const t = (e as Error).message; if (t !== 'Cancelled.') setMsg({ ok: false, text: t }) } finally { setBusy(false) }
  }
  const usdAmount = Number(amount)
  return (
    <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--line)' }}>
      <label style={{ fontWeight: 600 }}>Bots on Novig {has && <span className="good small">· trading key saved {keys['novig.tradingKeyId']!.hint}</span>}</label>
      {!has ? (
        <>
          <p className="small muted" style={{ margin: '4px 0 8px' }}>The key above is your management key: it reads the account but cannot place a bet. Bots trade from a subaccount of their own with a trading key made on this computer. Only the money you move into it can be traded, and only by live bots with Novig ticked under Venues.</p>
          <button className="btn primary" disabled={busy} onClick={() => void run(async () => { const r = await api.novigMakeTradingKey(); return { ok: true, text: `Opened the bots' subaccount. It holds $${(r.balanceUsd ?? 0).toFixed(2)}; move money into it below.` } })}>Open the bots' subaccount</button>
        </>
      ) : (
        <>
          <p className="small muted" style={{ margin: '4px 0 8px' }}>Move money between your Novig cash and the bots' subaccount. Live bots with Novig ticked trade it, up to the Novig cap on the Account screen. Novig positions are held to settlement: no bot sells on Novig yet.</p>
          <div className="row">
            <input type="number" min={0} step={1} placeholder="Amount, $" value={amount} onChange={(e) => setAmount(e.target.value)} style={{ maxWidth: 140 }} />
            <button className="btn" disabled={busy || !(usdAmount > 0)} onClick={() => void run(async () => { const r = await api.novigTransfer(usdAmount, 'fund'); setAmount(''); return { ok: r.status !== 'Rejected', text: r.detail } })}>Move to bots</button>
            <button className="btn ghost" disabled={busy || !(usdAmount > 0)} onClick={() => void run(async () => { const r = await api.novigTransfer(usdAmount, 'defund'); setAmount(''); return { ok: r.status !== 'Rejected', text: r.detail } })}>Move back</button>
          </div>
        </>
      )}
      {msg && <div className={`small ${msg.ok ? 'good' : 'bad'}`} style={{ marginTop: 6 }}>{msg.text}</div>}
    </div>
  )
}

export function Keys({ onLazyEdgeChange }: { onLazyEdgeChange: () => void }) {
  const [keys, setKeys] = useState<Record<string, { set: boolean; hint: string }>>({})
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [result, setResult] = useState<Record<string, { ok: boolean; detail: string } | 'testing'>>({})
  const [err, setErr] = useState('')

  const load = async (): Promise<void> => setKeys(await api.keys())
  useEffect(() => { void load() }, [])

  const save = async (name: string): Promise<void> => {
    setErr('')
    try {
      await api.setKey(name, draft[name] ?? '')
      setDraft((d) => ({ ...d, [name]: '' }))
      await load()
    } catch (e) { setErr((e as Error).message) }
  }

  const test = async (target: string): Promise<void> => {
    setResult((r) => ({ ...r, [target]: 'testing' }))
    const res = await api.test(target).catch((e) => ({ ok: false, detail: (e as Error).message }))
    setResult((r) => ({ ...r, [target]: res }))
  }

  return (
    <>
      <h1>Keys</h1>
      <p className="lede">Every key is encrypted by Windows for your user account and stays on this computer. The app can use a key; nothing, including this screen, can read one back.</p>
      {err && <p className="err">{err}</p>}
      <div className="grid cols-2">
        <LazyEdgeKey saved={Boolean(keys['lazyedge.apiKey']?.set)} onChange={async () => { await load(); onLazyEdgeChange() }} />
        {GROUPS.slice(0, 2).map((g) => group(g))}
        <NovigKey keys={keys} onChange={load} />
        {GROUPS.slice(2).map((g) => group(g))}
        <AiUsesCard />
      </div>
    </>
  )

  function group(g: (typeof GROUPS)[number]) {
          const r = result[g.target]
          return (
            <div className="card" key={g.title}>
              <h2>{g.title}</h2>
              <p className="small muted" style={{ marginTop: 0 }}>{g.lede}</p>
              {g.inputs.map((i) => (
                <div className="field" key={i.name} style={{ marginBottom: 10 }}>
                  <label>{i.label} {keys[i.name]?.set && <span className="good">· saved {keys[i.name]!.hint}</span>}</label>
                  {i.multiline ? (
                    <textarea placeholder={keys[i.name]?.set ? 'Paste to replace' : '-----BEGIN PRIVATE KEY-----'} value={draft[i.name] ?? ''} onChange={(e) => setDraft((d) => ({ ...d, [i.name]: e.target.value }))} />
                  ) : (
                    <input type={i.plain ? 'text' : 'password'} placeholder={keys[i.name]?.set ? 'Paste to replace' : ''} value={draft[i.name] ?? ''} onChange={(e) => setDraft((d) => ({ ...d, [i.name]: e.target.value }))} autoComplete="off" />
                  )}
                  {i.hint && <span className="hint">{i.hint}</span>}
                  <div className="row" style={{ marginTop: 4 }}>
                    <button className="btn" disabled={!draft[i.name]?.trim()} onClick={() => save(i.name)}>Save</button>
                    {keys[i.name]?.set && <button className="btn ghost" onClick={async () => { await api.removeKey(i.name); await load() }}>Remove</button>}
                  </div>
                </div>
              ))}
              <div className="row">
                <button className="btn" onClick={() => test(g.target)}>Test connection</button>
                {r === 'testing' && <span className="small muted">Testing…</span>}
                {r && r !== 'testing' && <span className={`small ${r.ok ? 'good' : 'bad'}`}>{r.detail}</span>}
              </div>
            </div>
          )
  }
}
