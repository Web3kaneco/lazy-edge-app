// The combo picker (the owner, 2026-12-03): pregame player prop parlays built from
// the API, an estimate first, a real Kalshi price on request, and a live buy
// only of the ones the trader ticks. Not a bot; nothing here buys by itself.
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { ChoiceScore, GroupScore, KindCount, TrackScore } from '@shared/combotrack'
import { legTitle, RECOMMEND, type Parlay, type ParlaySport, type PickerMode, type PickBuyResult, type PickerBoard, type PickQuote } from '@shared/parlays'
import { ago, api } from '../api'
import { Tip } from '../ui'

const BUDGET_KEY = 'combos.budgetUsd'
const readBudget = (): number => { try { const v = Number(localStorage.getItem(BUDGET_KEY)); return v >= 1 ? v : 5 } catch { return 5 } }
const pct = (x: number): string => `${(x * 100).toFixed(1)}%`
const usd = (x: number): string => `$${x.toFixed(2)}`
const signed = (x: number): string => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)}`
const kickoff = (at: number | null): string => at ? new Date(at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : ''

// How every combo shown did, played or not (the owner, 2026-12-03): one row
// each for the recommended ones, the rest of the list, and the ones our rules
// filtered out, graded from Kalshi's results; profit is one contract each at
// the estimate we showed, after the fee.
const GROUP_NAMES: Record<GroupScore['group'], string> = { recommended: 'Recommended', listed: 'The rest of the list', filtered: 'Filtered out by our rules' }
// Your own picks (the owner, 2026-12-04): what you bought, what you marked Not
// for me, and what you let go by, each graded the same way, and leg by leg by
// kind, so you can see whether your cuts keep missing and your buys keep
// hitting. Your record only, on this computer.
const CHOICE_NAMES: Record<ChoiceScore['choice'], string> = { bought: 'You bought', cut: 'You marked Not for me', skipped: 'You let go by' }
const money = (x: number): string => `${x >= 0 ? '+' : '−'}$${Math.abs(x).toFixed(2)}`
const hitText = (k: KindCount): string => (k.legs ? `${k.hit} of ${k.legs} (${Math.round((k.hit / k.legs) * 100)}%)` : '—')
function YourPicksCard({ t }: { t: TrackScore }) {
  const any = t.choices.some((c) => c.combos)
  const cut = t.choices.find((c) => c.choice === 'cut')
  const bought = t.choices.find((c) => c.choice === 'bought')
  return (
    <div className="card" style={{ marginTop: 14 }}>
      <h2>Your picks, last {t.days} days<Tip text="Every combo you buy or mark Not for me is kept on this computer with its legs, and graded from Kalshi's result on each leg once its games end. 'Let go by' is everything shown that you neither bought nor cut. Profit is one contract each: at the price you paid for a buy, at the estimate shown for the rest, after Kalshi's fee. A standard line is a leg priced 45 to 60c, a long shot under 45c, a favorite over 60c. Nothing here is sent anywhere or changes what is shown." /></h2>
      {!any ? <p className="small muted" style={{ margin: 0 }}>Nothing yet. From now on every combo you buy or mark Not for me is kept here and graded after its games.</p> : (
        <>
          <table>
            <thead><tr><th></th><th>Combos</th><th>Settled</th><th>Won</th><th>Legs hit</th><th>Profit, 1 each</th></tr></thead>
            <tbody>
              {t.choices.filter((c) => c.combos).map((c) => (
                <tr key={c.choice}>
                  <td className="small">{CHOICE_NAMES[c.choice]}</td>
                  <td className="mono small">{c.combos}</td>
                  <td className="mono small">{c.settled}</td>
                  <td className="mono small">{c.settled ? `${c.won} (chances said ${c.expectedWins})` : '—'}</td>
                  <td className="mono small">{c.legs ? `${c.legsHit} of ${c.legs}` : '—'}</td>
                  <td className={`mono small ${c.pnlUsd >= 0 ? 'good' : 'bad'}`}>{c.settled ? money(c.pnlUsd) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {cut && cut.settled > 0 && (
            <p className="small" style={{ margin: '8px 0 0' }}>
              {cut.won ? `${cut.won} of the ${cut.settled} combos you cut would have won` : `None of the ${cut.settled} combos you cut would have won`}
              {`, ${money(cut.pnlUsd)} at one contract each`}
              {bought && bought.settled > 0 ? `; your buys made ${money(bought.pnlUsd)}.` : '.'}
            </p>
          )}
          {t.kinds.length > 0 && (
            <>
              <h3 className="small" style={{ margin: '14px 0 6px' }}>Leg by leg</h3>
              <table>
                <thead><tr><th>Kind of leg</th><th>You bought</th><th>You cut</th><th>Let go by</th></tr></thead>
                <tbody>
                  {t.kinds.map((k) => (
                    <tr key={k.kind}>
                      <td className="small">{k.kind}</td>
                      <td className="mono small">{hitText(k.bought)}</td>
                      <td className="mono small">{hitText(k.cut)}</td>
                      <td className="mono small">{hitText(k.skipped)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </>
      )}
    </div>
  )
}

function TrackCard() {
  const [t, setT] = useState<TrackScore | null>(null)
  useEffect(() => { void api.comboTrack(30).then(setT).catch(() => setT(null)) }, [])
  if (!t) return null
  const any = t.groups.some((g) => g.shown)
  return (
    <>
    <YourPicksCard t={t} />
    <div className="card" style={{ marginTop: 14 }}>
      <h2>How our picks did, last {t.days} days<Tip text="Every combo this screen showed is recorded once a day, whether you played it or not, then graded from Kalshi's own result on each leg. Profit is one contract of each at the estimate shown, after Kalshi's fee. Filtered out rows use the feed's own chances, so their 'chances said' is the uncut number." /></h2>
      {!any ? <p className="small muted" style={{ margin: 0 }}>Nothing recorded yet. Every combo shown from now on is tracked, played or not.</p> : (
        <table>
          <thead><tr><th>Group</th><th>Shown</th><th>Settled</th><th>Won</th><th>Chances said</th><th>Profit, 1 each</th><th>Return</th></tr></thead>
          <tbody>
            {t.groups.filter((g) => g.shown).map((g) => (
              <tr key={g.group}>
                <td className="small">{GROUP_NAMES[g.group]}</td>
                <td className="mono small">{g.shown}</td>
                <td className="mono small">{g.settled}</td>
                <td className="mono small">{g.won}</td>
                <td className="mono small">{g.settled ? `${g.expectedWins} wins` : '—'}</td>
                <td className={`mono small ${g.pnlUsd >= 0 ? 'good' : 'bad'}`}>{g.settled ? `${g.pnlUsd >= 0 ? '+' : '−'}$${Math.abs(g.pnlUsd).toFixed(2)}` : '—'}</td>
                <td className="mono small">{g.costUsd > 0 ? `${((g.pnlUsd / g.costUsd) * 100).toFixed(0)}%` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {t.waiting > 0 && <p className="small muted" style={{ margin: '6px 0 0' }}>{t.waiting} still waiting for their games.</p>}
    </div>
    </>
  )
}

export function Combos({ sport }: { sport: ParlaySport }) {
  const [board, setBoard] = useState<PickerBoard | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  // The list on screen: the board's parlays, with any Add a leg swaps.
  const [list, setList] = useState<Parlay[]>([])
  const [quotes, setQuotes] = useState<Record<string, PickQuote>>({})
  const [busy, setBusy] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [picked, setPicked] = useState<string[]>([])
  const [budget, setBudget] = useState(readBudget)
  const [confirming, setConfirming] = useState(false)
  const [buying, setBuying] = useState(false)
  const [results, setResults] = useState<PickBuyResult[] | null>(null)
  const [boughtNames, setBoughtNames] = useState<Record<string, string>>({})
  const [now, setNow] = useState(Date.now())
  // Show filtered out (the owner, 2026-12-03): the combos our rules leave out,
  // on the feed's own chances, each saying what our rules make of it.
  const [mode, setMode] = useState<PickerMode>('rules')

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  useEffect(() => { try { localStorage.setItem(BUDGET_KEY, String(budget)) } catch { /* kept for this visit only */ } }, [budget])

  // How many show; Show more adds a dozen.
  const [limit, setLimit] = useState(12)
  const load = useCallback(async (force: boolean) => {
    setLoading(true); setError('')
    try {
      const b = await api.comboBoard(sport, force, mode, 12)
      setLimit(12)
      setBoard(b); setList(b.parlays); setQuotes({}); setPicked([]); setNotes({}); setResults(null); setConfirming(false)
    } catch (e) { setError((e as Error).message) }
    setLoading(false)
  }, [sport, mode])
  useEffect(() => { void load(false) }, [load])

  // The same list again from what was already read, after Not for me or
  // Show more; prices already held stay.
  const reshow = async (lim: number): Promise<void> => {
    try {
      const b = await api.comboBoard(sport, false, mode, lim)
      setBoard(b); setList(b.parlays); setLimit(lim)
    } catch (e) { setError((e as Error).message) }
  }
  const notForMe = async (p: Parlay): Promise<void> => {
    setList((l) => l.filter((x) => x.id !== p.id))
    setPicked((s) => s.filter((x) => x !== p.id))
    setQuotes((q) => { const { [p.id]: _x, ...rest } = q; return rest })
    await api.comboDismiss(p.id)
    await reshow(limit)
  }

  const live = (id: string): PickQuote | null => { const q = quotes[id]; return q && q.expiresAt > now ? q : null }
  // A quote that runs out is let go of, and so is its tick.
  useEffect(() => { setPicked((p) => p.filter((id) => live(id))) }, [now]) // eslint-disable-line react-hooks/exhaustive-deps

  const work = async (id: string, what: string, fn: () => Promise<void>): Promise<void> => {
    setBusy((b) => ({ ...b, [id]: what })); setNotes((n) => { const { [id]: _x, ...rest } = n; return rest })
    try { await fn() } catch (e) { setNotes((n) => ({ ...n, [id]: (e as Error).message })) }
    setBusy((b) => { const { [id]: _x, ...rest } = b; return rest })
  }

  const addLeg = (p: Parlay): Promise<void> => work(p.id, 'Adding a leg…', async () => {
    const r = await api.comboAddLeg(p.id)
    if ('error' in r) { setNotes((n) => ({ ...n, [p.id]: r.error })); return }
    if (live(p.id)) void api.comboRelease(p.id)
    // A grown parlay keeps its place in its group.
    setList((l) => l.map((x) => (x.id === p.id ? { ...r, source: p.source, recommended: p.recommended && !r.outside, name: p.name ? `${p.name}, plus a leg` : undefined } : x)))
    setPicked((s) => s.filter((x) => x !== p.id))
  })

  const price = (p: Parlay): Promise<void> => work(p.id, 'Asking Kalshi\'s makers…', async () => {
    const r = await api.comboPrice(p.id, budget)
    if (r.ok) setQuotes((q) => ({ ...q, [p.id]: r.quote }))
    else setNotes((n) => ({ ...n, [p.id]: r.why }))
  })

  const chosen = list.filter((p) => picked.includes(p.id) && live(p.id))
  const total = chosen.reduce((s, p) => s + live(p.id)!.costUsd + live(p.id)!.feeUsd, 0)

  const buy = async (): Promise<void> => {
    setBuying(true)
    try {
      const r = await api.comboBuy(chosen.map((p) => p.id), budget)
      setResults(r)
      // A bought combo comes off the list; the results note still names it.
      const ok = new Set(r.filter((x) => x.ok).map((x) => x.parlayId))
      setBoughtNames((n) => ({ ...n, ...Object.fromEntries(list.filter((p) => ok.has(p.id)).map((p) => [p.id, p.legs.map(legTitle).join(' + ')])) }))
      setList((l) => l.filter((p) => !ok.has(p.id)))
      const done = new Set(r.map((x) => x.parlayId))
      setQuotes((q) => Object.fromEntries(Object.entries(q).filter(([id]) => !done.has(id))))
      setPicked([])
    } catch (e) { setResults([{ parlayId: '', ok: false, detail: (e as Error).message }]) }
    setBuying(false); setConfirming(false)
  }

  return (
    <div>
      <div className="card">
        <div className="row wrap" style={{ justifyContent: 'space-between' }}>
          <div className="small" style={{ maxWidth: 560 }}>
            Pregame {sport} prop parlays under the bots' rules. <b>Get price</b> for a real Kalshi quote, tick, then <b>Buy</b> with real money.
            <Tip text="Each leg's chance is cut to what the graded record says comes true at its gap over the market, and lowered again where your own prop record came in under. The estimate is the legs bought one by one on Kalshi. A price is held for 45 seconds." />
          </div>
          <div className="row">
            <label className="small">$ a combo
              <input type="number" min={1} step={1} value={budget} onChange={(e) => setBudget(Math.max(1, Number(e.target.value) || 1))} style={{ width: 70, marginLeft: 6 }} />
            </label>
            <Tip text="The most one combo may cost. Until a live fill confirms how Kalshi's quotes read, a combo is one contract, which costs under $1. The account's open limit, the kill switch and your Kalshi cash still apply." />
            <button className={`btn ${mode === 'all' ? 'primary' : ''}`} disabled={loading} onClick={() => setMode(mode === 'all' ? 'rules' : 'all')}
              title="See the combos our rules leave out, on the feed's own chances, with what our rules make of each.">{mode === 'all' ? 'Back to our rules' : 'Show filtered out'}</button>
            <button className="btn" disabled={loading} onClick={() => void load(true)}>{loading ? 'Reading…' : 'Refresh'}</button>
          </div>
        </div>
        {mode === 'all' && <div className="note warn small" style={{ marginTop: 10 }}><b>Filtered out view.</b> These use the feed's own chances, not cut by our rules, so the edges look bigger than the record says they are. Each card says what our rules make of it. Nothing here is recommended.</div>}
        {board && <p className="small muted" style={{ marginBottom: 0 }}>{board.parlays.length} parlays from {board.legs.length} legs · read {ago(board.at)}</p>}
        {board?.notes.map((n) => <p key={n} className="small muted" style={{ margin: '4px 0 0' }}>{n}</p>)}
        {error && <div className="note bad small" style={{ marginTop: 10 }}>{error}</div>}
      </div>

      <TrackCard />

      {results && (
        <div className={`note ${results.every((r) => r.ok) ? '' : 'warn'} small`} style={{ marginTop: 14 }}>
          {results.map((r, i) => {
            const p = list.find((x) => x.id === r.parlayId)
            const name = p ? p.legs.map(legTitle).join(' + ') : boughtNames[r.parlayId]
            return <div key={i}><b>{r.ok ? 'Bought' : 'Not bought'}</b>{name ? ` · ${name}` : ''}: {r.detail}</div>
          })}
          <button className="btn ghost" onClick={() => setResults(null)}>Close</button>
        </div>
      )}

      {!board && loading && <p className="muted" style={{ marginTop: 14 }}>Reading the {sport} props and Kalshi's books…</p>}

      <div className="grid" style={{ marginTop: 14, gap: 10 }}>
        {list.map((p, i) => {
          const q = live(p.id)
          const b = busy[p.id]
          const group = (x: Parlay): string => (x.recommended ? 'rec' : x.source ?? 'built')
          const src = group(p)
          const head = i === 0 || group(list[i - 1]!) !== src
          const H = ({ children }: { children: ReactNode }) => <h2 style={{ margin: '6px 0 0', fontSize: 15 }}>{children}</h2>
          return (
            <div key={p.id} style={{ display: 'contents' }}>
            {head && (src === 'rec'
              ? <H>Recommended<Tip text={`The best few from every source together: at least ${RECOMMEND.minEdgePp} points of edge under our rules, at least a ${Math.round(RECOMMEND.minChance * 100)}% chance, and no player in two of them.`} /></H>
              : src === 'lazy_edge'
                ? <H>{mode === 'all' ? 'From Lazy Edge' : 'More from Lazy Edge'}<Tip text="The API's own slips and same game pairs under the same rules: each leg cut to what the record says comes true, then priced together so the legs moving together still count. The estimate is what a maker who knows that would charge." /></H>
                : <H>{mode === 'all' ? 'Built here' : 'More built here'}<Tip text="Parlays from the best single legs under our rules, legs on different games for the NBA. Add a leg grows one." /></H>)}
            <div className="card" style={{ padding: '14px 18px' }}>
              <div className="row" style={{ alignItems: 'flex-start' }}>
                <input type="checkbox" disabled={!q} checked={picked.includes(p.id)} title={q ? 'Buy this one' : 'Get a price first'}
                  onChange={(e) => setPicked((s) => e.target.checked ? [...s, p.id] : s.filter((x) => x !== p.id))} style={{ marginTop: 4 }} />
                <div style={{ flex: 1 }}>
                  {p.name && <div className="small muted" style={{ marginBottom: 2 }}>{p.name}</div>}
                  {p.legs.map((l) => (
                    <div key={l.id} className="small" style={{ padding: '2px 0' }}>
                      <b>{legTitle(l)}</b>
                      <span className="muted"> · {l.matchup}{l.startsAt ? `, ${kickoff(l.startsAt)}` : ''} · ask {l.askC}c · feed {pct(l.rawP)}, used {pct(l.ourP)} · edge {signed(l.edgePp)}</span>
                      <Tip text={l.honest.join('. ')} />
                    </div>
                  ))}
                  <div className="small" style={{ marginTop: 6 }}>
                    Our chance <b>{pct(p.chance)}</b>
                    <span className="muted">{p.chanceBy === 'lazy_edge' ? ' (same game legs priced together)' : ' (legs multiplied)'}</span>
                    {' · '}Estimate <b>{p.estimateC.toFixed(1)}c</b>{p.lift > 1 && <span className="muted"> (legs {p.legsPriceC.toFixed(1)}c × lift {p.lift.toFixed(2)})</span>}
                    {' · '}Edge after fee <b className={p.edgePp >= 0 ? 'good' : 'bad'}>{signed(p.edgePp)}</b>
                    {' · '}Pays <b>{usd(p.payoutPerUsd)}</b> per $1
                  </div>
                  {p.rulesNote && <div className={`note small ${p.outside ? 'bad' : ''}`} style={{ marginTop: 8 }}>{p.outside ? <b>Outside our rules. </b> : <b>Passes our rules. </b>}{p.rulesNote}</div>}
                  {q && (
                    <div className="note small" style={{ marginTop: 8 }}>
                      Quote <b>{q.priceC}c</b> for {q.contracts} {q.contracts === 1 ? 'contract' : 'contracts'}: costs {usd(q.costUsd)} plus about {usd(q.feeUsd)} fee, pays {usd(q.payoutUsd)} if every leg hits.
                      Edge at this price <b className={q.edgePp >= 0 ? 'good' : 'bad'}>{signed(q.edgePp)}</b> points. Held {Math.max(0, Math.ceil((q.expiresAt - now) / 1000))}s.
                    </div>
                  )}
                  {notes[p.id] && <div className="note warn small" style={{ marginTop: 8 }}>{notes[p.id]}</div>}
                </div>
                <div className="row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                  <button className="btn primary" disabled={Boolean(b)} onClick={() => void price(p)}>{b === 'Asking Kalshi\'s makers…' ? 'Asking makers, up to 20s…' : q ? 'Price again' : 'Get price'}</button>
                  <button className="btn" disabled={Boolean(b) || p.legs.length >= 6} onClick={() => void addLeg(p)}>{b === 'Adding a leg…' ? 'Adding…' : 'Add a leg'}</button>
                  <button className="btn ghost" disabled={Boolean(b)} onClick={() => void notForMe(p)} title="Take this combo off your list for three days; the next one moves up.">Not for me</button>
                </div>
              </div>
            </div>
            </div>
          )
        })}
      </div>

      {(board?.more ?? 0) > 0 && (
        <div className="row" style={{ justifyContent: 'center', marginTop: 12 }}>
          <button className="btn" onClick={() => void reshow(limit + 12)}>Show more ({board!.more} left)</button>
        </div>
      )}

      {list.length > 0 && (
        <div className="card" style={{ marginTop: 14, position: 'sticky', bottom: 0 }}>
          {!confirming ? (
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small">{chosen.length ? `${chosen.length} ticked · about ${usd(total)} with fees` : 'Get a price, then tick the parlays to buy.'}</span>
              <button className="btn danger" disabled={!chosen.length} onClick={() => setConfirming(true)}>Buy {chosen.length || ''}</button>
            </div>
          ) : (
            <div>
              <h2>Buy {chosen.length} {chosen.length === 1 ? 'combo' : 'combos'} with real money on Kalshi?</h2>
              {chosen.map((p) => {
                const q = live(p.id)!
                return (
                  <div key={p.id} className="small" style={{ padding: '3px 0' }}>
                    {p.legs.map(legTitle).join(' + ')}: {q.contracts} at {q.priceC}c, {usd(q.costUsd + q.feeUsd)} with fee
                    {q.edgePp < 0 && <span className="bad"> · costs more than our {pct(p.chance)} chance</span>}
                    {p.outside && <span className="bad"> · outside our rules</span>}
                  </div>
                )
              })}
              <p className="small">Total about <b>{usd(total)}</b>. Each quote is taken as shown; one that has expired or been withdrawn is not bought. A combo has no order book, so this app holds it until it settles.</p>
              <div className="row">
                <button className="btn danger" disabled={buying} onClick={() => void buy()}>{buying ? 'Buying…' : 'Buy for real'}</button>
                <button className="btn" disabled={buying} onClick={() => setConfirming(false)}>Cancel</button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
