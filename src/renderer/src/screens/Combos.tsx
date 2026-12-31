// The combo picker (2026-12-03): pregame player prop parlays built from
// the API, an estimate first, a real Kalshi price on request, and a live buy
// only of the ones the trader ticks. Not a bot; nothing here buys by itself.
import { EDGE_CLASS, edgeGrade } from '@shared/edgegrade'
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { ChoiceScore, GroupScore, KindCount, TrackScore } from '@shared/combotrack'
import { crowdLegWords, gradeParlay, legWords } from '@shared/legrade'
import { COMBO_RISK, legTitle, RECOMMEND, riskWords, type ComboRisk, type Parlay, type ParlaySport, type PickerMode, type PickBuyResult, type PickerBoard, type PickQuote } from '@shared/parlays'
import { MF, priceVerdict } from '@shared/marketfirst'
import type { OpenCombo } from '@shared/lockin'
import { ago, api, type ComboKind } from '../api'
import { Segments, Tip } from '../ui'

const RISK_KEY = 'combos.risk'
const readRisk = (): ComboRisk => { try { const v = localStorage.getItem(RISK_KEY); return v === 'medium' || v === 'high' ? v : 'low' } catch { return 'low' } }
const RISK_NAMES = { low: 'Low risk', medium: 'Medium risk', high: 'High risk' } as const
const KIND_KEY = 'combos.kind'
const readKind = (): ComboKind => { try { const v = localStorage.getItem(KIND_KEY); return v === 'moneyline' || v === 'spread' || v === 'both' ? v : 'props' } catch { return 'props' } }
const BUDGET_KEY = 'combos.budgetUsd'
const readBudget = (): number => { try { const v = Number(localStorage.getItem(BUDGET_KEY)); return v >= 1 ? v : 5 } catch { return 5 } }
const pct = (x: number): string => `${(x * 100).toFixed(1)}%`
const usd = (x: number): string => `$${x.toFixed(2)}`
const signed = (x: number): string => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(1)}`
const kickoff = (at: number | null): string => at ? new Date(at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : ''

// How every combo shown did, played or not (2026-12-03): one row
// each for the recommended ones, the rest of the list, and the ones our rules
// filtered out, graded from Kalshi's results; profit is one contract each at
// the estimate we showed, after the fee.
const GROUP_NAMES: Record<GroupScore['group'], string> = { recommended: 'Recommended', listed: 'The rest of the list', filtered: 'Filtered out by our rules' }
// Your own picks (2026-12-04): what you bought, what you marked Not
// for me, and what you let go by, each graded the same way, and leg by leg by
// kind, so you can see whether your cuts keep missing and your buys keep
// hitting. Your record only, on this computer.
const CHOICE_NAMES: Record<ChoiceScore['choice'], string> = { bought: 'You bought', cut: 'You marked Not for me', skipped: 'You let go by' }
const money = (x: number): string => `${x >= 0 ? '+' : '−'}$${Math.abs(x).toFixed(2)}`
const hitText = (k: KindCount): string => (k.legs ? `${k.hit} of ${k.legs} (${Math.round((k.hit / k.legs) * 100)}%)` : '—')
// Open combos during the game (2026-12-07: "interested in the last
// leg sometimes and seeing cash out options"): every combo held on Kalshi,
// bought here or in Kalshi's app, leg by leg, with Lock in on the last leg and
// a cash out priced by Kalshi's makers. Each order is your own press.
type CashQuote = { contract: string; contracts: number; priceC: number; usd: number; feeUsd: number; expiresAt: number }
// How much room the open combos take (2026-12-19: "open combos fill up the
// app screen and have to scroll too far"): Compact is one line a combo, opened
// with a click; Full is every leg and button; Hidden is the heading alone.
const OPEN_VIEW_KEY = 'combos.openView'
const OPEN_VIEWS = ['Compact', 'Full', 'Hidden'] as const
type OpenView = (typeof OPEN_VIEWS)[number]
const readOpenView = (): OpenView => { try { const v = localStorage.getItem(OPEN_VIEW_KEY); return v === 'Full' || v === 'Hidden' ? v : 'Compact' } catch { return 'Compact' } }
// A leg's title without Kalshi's repeat in brackets.
const shortLeg = (title: string): string => title.replace(/\s*\([^()]*\)\s*$/, '')
function OpenCombosCard() {
  const [view, setViewState] = useState<OpenView>(readOpenView)
  const setView = (v: OpenView): void => { setViewState(v); try { localStorage.setItem(OPEN_VIEW_KEY, v) } catch { /* kept for this visit */ } }
  const [opened, setOpened] = useState<Record<string, boolean>>({})
  const [list, setList] = useState<OpenCombo[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [cash, setCash] = useState<Record<string, CashQuote>>({})
  const [confirm, setConfirm] = useState<string | null>(null)
  const load = useCallback(async () => {
    setLoading(true)
    try { setList(await api.openCombos()) } catch (e) { setNotes((n) => ({ ...n, _: (e as Error).message })) }
    setLoading(false)
  }, [])
  useEffect(() => { void load(); const t = setInterval(() => void load(), 60_000); return () => clearInterval(t) }, [load])
  const act = async (id: string, label: string, fn: () => Promise<void>): Promise<void> => {
    setBusy((b) => ({ ...b, [id]: label }))
    try { await fn() } catch (e) { setNotes((n) => ({ ...n, [id]: (e as Error).message })) }
    setBusy((b) => { const { [id]: _, ...rest } = b; return rest })
  }
  const alive = (list ?? []).filter((c) => c.status !== 'lost')
  if (list && !list.length) return null
  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <b>Your open combos{list ? ` (${alive.length})` : ''}</b>
        <span className="row" style={{ gap: 8 }}>
          <Segments options={OPEN_VIEWS} value={view} onChange={setView} />
          <Tip text="Every combo you hold on Kalshi, bought here or in Kalshi's own app, read leg by leg. With one leg left, Lock in buys that leg's other side so you get the same back whichever way it goes. Cash out asks Kalshi's makers what they would pay for the combo now. Nothing happens until you press it. Compact shows one line a combo; click a line to open it. Full shows every combo open. Hidden keeps only this heading." />
          <button className="btn" disabled={loading} onClick={() => void load()}>{loading ? 'Reading…' : 'Refresh'}</button>
        </span>
      </div>
      {view !== 'Hidden' && !list && <p className="small muted">Reading your combos on Kalshi…</p>}
      {notes._ && <div className="note bad small">{notes._}</div>}
      {view !== 'Hidden' && list && !alive.length && <p className="small muted">{list.length} {list.length === 1 ? 'combo has' : 'combos have'} a leg that missed already.</p>}
      {view !== 'Hidden' && alive.map((c) => {
        const q = cash[c.contract]
        const b = busy[c.contract]
        const cost = c.costUsd ?? 0
        const worth = c.worthC !== null ? (c.worthC / 100) * c.contracts : null
        if (view === 'Compact' && !opened[c.contract]) {
          return (
            <div key={c.contract} className="small" role="button" title="Open this combo" onClick={() => setOpened((o) => ({ ...o, [c.contract]: true }))}
              style={{ borderTop: '1px solid var(--line)', padding: '6px 0', cursor: 'pointer', display: 'flex', gap: 10, alignItems: 'baseline' }}>
              <span className="muted">▸</span>
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                <b>{c.contracts}×</b>{' '}
                {c.legs.map((l, i) => <span key={l.contract} className={l.state === 'won' ? 'good' : l.state === 'lost' ? 'bad' : ''}>{i ? ' + ' : ''}{shortLeg(l.title)}</span>)}
              </span>
              <span className="muted mono" style={{ whiteSpace: 'nowrap' }}>{usd(cost)}{worth !== null && ` → ${usd(worth)}`}</span>
              {c.status === 'won' && <span className="good" style={{ whiteSpace: 'nowrap' }}>all in</span>}
              {c.status === 'alive' && c.lock && <span className="good" style={{ whiteSpace: 'nowrap' }}>lock in {money(c.lock.lockedUsd)}</span>}
              {notes[c.contract] && <span className="warn" style={{ whiteSpace: 'nowrap' }}>note</span>}
            </div>
          )
        }
        return (
          <div key={c.contract} style={{ borderTop: '1px solid var(--line)', marginTop: 10, paddingTop: 10 }}>
            {view === 'Compact' && <div className="small muted" role="button" style={{ cursor: 'pointer', marginBottom: 4 }} onClick={() => setOpened((o) => ({ ...o, [c.contract]: false }))}>▾ Close</div>}
            <div className="small"><b>{c.contracts} contracts</b><span className="muted"> · cost about {usd(cost)} · pays {usd(c.contracts)} if every leg hits{worth !== null && ` · worth about ${usd(worth)} now at Kalshi's prices`}</span></div>
            {c.legs.map((l) => (
              <div key={l.contract} className="small" style={{ padding: '2px 0' }}>
                <span className={l.state === 'won' ? 'good' : l.state === 'lost' ? 'bad' : ''}>{l.state === 'won' ? 'In: ' : l.state === 'lost' ? 'Out: ' : 'To play: '}</span>
                <b>{l.title}</b>
                {l.state === 'open' && <span className="muted"> · {l.bidC ?? '?'}c bid, {l.askC ?? '?'}c ask</span>}
              </div>
            ))}
            {c.status === 'won' && <div className="small good" style={{ marginTop: 4 }}>Every leg is in; it pays when Kalshi settles it.</div>}
            {c.status === 'alive' && (c.lock
              ? <div className="note small" style={{ marginTop: 6 }}>
                  <b>Lock in {money(c.lock.lockedUsd)}:</b> buy {c.lock.contracts} {c.lock.side.toUpperCase()} on the last leg at {c.lock.priceC}c, {usd(c.lock.costUsd)} plus about {usd(c.lock.feeUsd)} fee. The combo pays if the leg hits, the hedge pays if it misses, so you end up {money(c.lock.lockedUsd)} either way.
                  <div style={{ marginTop: 6 }}><button className="btn" disabled={Boolean(b)} onClick={() => void act(c.contract, 'Buying the hedge…', async () => { const r = await api.comboHedge(c.contract); setNotes((n) => ({ ...n, [c.contract]: r.detail })); await load() })}>{b === 'Buying the hedge…' ? 'Buying…' : `Lock in ${money(c.lock.lockedUsd)}`}</button></div>
                </div>
              : <div className="small muted" style={{ marginTop: 4 }}>No lock in yet: {c.lockWhy}.</div>)}
            {c.status === 'alive' && (
              <div style={{ marginTop: 6 }}>
                {!q
                  ? <button className="btn" disabled={Boolean(b)} onClick={() => void act(c.contract, 'Asking makers…', async () => { const r = await api.comboCashOutQuote(c.contract); if (r.ok) setCash((x) => ({ ...x, [c.contract]: r.quote })); else setNotes((n) => ({ ...n, [c.contract]: r.why })) })}>{b === 'Asking makers…' ? 'Asking makers, up to 20s…' : 'Cash out price'}</button>
                  : <div className="note small">
                      Makers pay <b>{q.priceC}c</b> a contract: <b>{usd(q.usd)}</b> for {q.contracts}, less about {usd(q.feeUsd)} fee, {money(q.usd - q.feeUsd - cost)} against what it cost. Held 45s.
                      <div className="row" style={{ marginTop: 6, gap: 8 }}>
                        {confirm === c.contract
                          ? <><button className="btn danger" disabled={Boolean(b)} onClick={() => void act(c.contract, 'Cashing out…', async () => { setConfirm(null); const r = await api.comboCashOut(c.contract); setNotes((n) => ({ ...n, [c.contract]: r.detail })); setCash((x) => { const { [c.contract]: _, ...rest } = x; return rest }); await load() })}>Yes, sell for {usd(q.usd)}</button><button className="btn ghost" onClick={() => setConfirm(null)}>Not yet</button></>
                          : <button className="btn" disabled={Boolean(b)} onClick={() => setConfirm(c.contract)}>Cash out {usd(q.usd)}</button>}
                        <button className="btn ghost" onClick={() => { void api.comboCashOutRelease(c.contract); setCash((x) => { const { [c.contract]: _, ...rest } = x; return rest }) }}>Drop this price</button>
                      </div>
                    </div>}
              </div>
            )}
            {notes[c.contract] && <div className="note warn small" style={{ marginTop: 6 }}>{notes[c.contract]}</div>}
          </div>
        )
      })}
    </div>
  )
}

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

// The record sits below the list and folds away (2026-12-04: "need
// a way to close the history or stats so the information is closer to the
// top"); open or closed is remembered on this computer.
const RECORD_KEY = 'combos.recordOpen'
const readOpen = (): boolean => { try { return localStorage.getItem(RECORD_KEY) === '1' } catch { return false } }
function TrackCard() {
  const [t, setT] = useState<TrackScore | null>(null)
  const [open, setOpen] = useState(readOpen)
  useEffect(() => { void api.comboTrack(30).then(setT).catch(() => setT(null)) }, [])
  useEffect(() => { try { localStorage.setItem(RECORD_KEY, open ? '1' : '0') } catch { /* this visit only */ } }, [open])
  if (!t) return null
  const any = t.groups.some((g) => g.shown)
  const bought = t.choices.find((c) => c.choice === 'bought')
  const settled = t.groups.reduce((s, g) => s + g.settled, 0)
  const summary = [
    bought?.combos ? `${bought.combos} bought${bought.settled ? `, ${money(bought.pnlUsd)}` : ''}` : null,
    any ? `${t.groups.reduce((s, g) => s + g.shown, 0)} shown, ${settled} settled` : null,
    t.waiting ? `${t.waiting} waiting for their games` : null
  ].filter(Boolean).join(' · ')
  return (
    <>
    <div className="card" style={{ marginTop: 14, padding: '10px 18px' }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <span className="small"><b>Your record, last {t.days} days</b>{summary && <span className="muted"> · {summary}</span>}</span>
        <button className="btn ghost" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</button>
      </div>
    </div>
    {open && <YourPicksCard t={t} />}
    {open && <RecordGroups t={t} any={any} />}
    </>
  )
}

function RecordGroups({ t, any }: { t: TrackScore; any: boolean }) {
  return (
    <>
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
  const [budget, setBudget] = useState(readBudget)
  const [results, setResults] = useState<PickBuyResult[] | null>(null)
  const [boughtNames, setBoughtNames] = useState<Record<string, string>>({})
  const [now, setNow] = useState(Date.now())
  // Show filtered out (2026-12-03): the combos our rules leave out,
  // on the feed's own chances, each saying what our rules make of it.
  const [mode, setMode] = useState<PickerMode>('rules')
  // Player props or team lines (2026-12-06: "a sub selection for
  // team combos on moneyline or spread"), remembered on this computer.
  const [kind, setKind] = useState<ComboKind>(readKind)
  useEffect(() => { try { localStorage.setItem(KIND_KEY, kind) } catch { /* this visit only */ } }, [kind])
  const team = kind !== 'props'
  const [showOut, setShowOut] = useState(false)
  // How much risk combos take (2026-12-06): legs, the chance floor and the
  // legs' price band. Remembered on this computer.
  const [risk, setRisk] = useState<ComboRisk>(readRisk)
  useEffect(() => { try { localStorage.setItem(RISK_KEY, risk) } catch { /* this visit only */ } }, [risk])

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t) }, [])
  useEffect(() => { try { localStorage.setItem(BUDGET_KEY, String(budget)) } catch { /* kept for this visit only */ } }, [budget])

  // How many show; Show more adds a dozen.
  const [limit, setLimit] = useState(12)
  const load = useCallback(async (force: boolean) => {
    setLoading(true); setError('')
    try {
      const b = await api.comboBoard(sport, force, mode, 12, kind, risk)
      setLimit(12)
      setBoard(b); setList(b.parlays); setQuotes({}); setNotes({}); setResults(null)
    } catch (e) { setError((e as Error).message) }
    setLoading(false)
  }, [sport, mode, kind, risk])
  useEffect(() => { void load(false) }, [load])

  // The same list again from what was already read, after Not for me or
  // Show more; prices already held stay.
  const reshow = async (lim: number): Promise<void> => {
    try {
      const b = await api.comboBoard(sport, false, mode, lim, kind, risk)
      setBoard(b); setList(b.parlays); setLimit(lim)
    } catch (e) { setError((e as Error).message) }
  }
  const notForMe = async (p: Parlay): Promise<void> => {
    setList((l) => l.filter((x) => x.id !== p.id))
    setQuotes((q) => { const { [p.id]: _x, ...rest } = q; return rest })
    await api.comboDismiss(p.id)
    await reshow(limit)
  }

  const live = (id: string): PickQuote | null => { const q = quotes[id]; return q && q.expiresAt > now ? q : null }

  const work = async (id: string, what: string, fn: () => Promise<void>): Promise<void> => {
    setBusy((b) => ({ ...b, [id]: what })); setNotes((n) => { const { [id]: _x, ...rest } = n; return rest })
    try { await fn() } catch (e) { setNotes((n) => ({ ...n, [id]: (e as Error).message })) }
    setBusy((b) => { const { [id]: _x, ...rest } = b; return rest })
  }

  const addLeg = (p: Parlay): Promise<void> => work(p.id, 'Adding a leg…', async () => {
    const r = await api.comboAddLeg(p.id, risk)
    if ('error' in r) { setNotes((n) => ({ ...n, [p.id]: r.error })); return }
    if (live(p.id)) void api.comboRelease(p.id)
    // A grown parlay keeps its place in its group.
    setList((l) => l.map((x) => (x.id === p.id ? { ...r, source: p.source, recommended: p.recommended && !r.outside, name: p.name ? `${p.name}, plus a leg` : undefined } : x)))
  })

  const price = (p: Parlay): Promise<void> => work(p.id, 'Asking Kalshi\'s makers…', async () => {
    const r = await api.comboPrice(p.id, budget)
    if (r.ok) setQuotes((q) => ({ ...q, [p.id]: r.quote }))
    else setNotes((n) => ({ ...n, [p.id]: r.why }))
  })

  // Pairs makers likely price above their worth fold away until asked for.
  const outCount = list.filter((p) => p.pricedOut).length
  const worthCount = list.length - outCount
  // With none worth a check they show open, so the list never looks empty when
  // pairs were found (2026-12-07: "not showing any props for nfl
  // tonight even at high risk but a show more button comes up").
  const openOut = showOut || worthCount === 0
  const visible = mode === 'all' || openOut ? list : list.filter((p) => !p.pricedOut)

  // One click on the card, then the one warning the main process shows with
  // the exact price and cost (2026-12-10: "need the warning then
  // go", not a tick, a Buy, a Buy for real and a warning). A quote over fair
  // is bought only from its own "Buy anyway" button, and the warning says so.
  const buy = (p: Parlay, q: PickQuote): Promise<void> => work(p.id, 'Buying…', async () => {
    try {
      const r = await api.comboBuy([p.id], budget, q.overMax ? [p.id] : [])
      setResults(r)
      // A bought combo comes off the list; the results note still names it.
      const ok = new Set(r.filter((x) => x.ok).map((x) => x.parlayId))
      setBoughtNames((n) => ({ ...n, ...Object.fromEntries(list.filter((x) => ok.has(x.id)).map((x) => [x.id, x.legs.map(legTitle).join(' + ')])) }))
      setList((l) => l.filter((x) => !ok.has(x.id)))
      setQuotes((qs) => { const { [p.id]: _x, ...rest } = qs; return rest })
    } catch (e) {
      // Cancel on the warning is not an error worth a note.
      if (!/cancel/i.test((e as Error).message)) setResults([{ parlayId: p.id, ok: false, detail: (e as Error).message }])
    }
  })

  return (
    <div>
      <OpenCombosCard />
      <div className="row wrap" style={{ marginBottom: 10, gap: 8 }}>
        <Segments options={['Player props', 'Team lines'] as const} value={team ? 'Team lines' : 'Player props'} onChange={(v) => setKind(v === 'Player props' ? 'props' : team ? kind : 'both')} />
        {team && <Segments options={['Moneyline', 'Spread', 'Both'] as const} value={kind === 'moneyline' ? 'Moneyline' : kind === 'spread' ? 'Spread' : 'Both'} onChange={(v) => setKind(v === 'Moneyline' ? 'moneyline' : v === 'Spread' ? 'spread' : 'both')} />}
        <Segments options={['Low risk', 'Medium risk', 'High risk'] as const} value={RISK_NAMES[risk]} onChange={(v) => setRisk(v === 'High risk' ? 'high' : v === 'Medium risk' ? 'medium' : 'low')} />
        <Tip text={`${RISK_NAMES[risk]}: ${riskWords(risk)}. Risk changes how big the payout and the swings are, never whether an edge is needed: at every level Buy still needs a quote under what the combo is worth after our record's cut. More legs win less often; a 3 leg combo of 60% legs wins about 1 time in 5.`} />
      </div>
      <div className="card">
        <div className="row wrap" style={{ justifyContent: 'space-between' }}>
          <div className="small" style={{ maxWidth: 560 }}>
            {team
              ? <>Pregame {sport} team combos: {kind === 'both' ? 'moneyline and spread' : kind} legs where our chance beats Kalshi's price under our rules, two or three legs each on a different game. <b>Get price</b> for a real quote, then <b>Buy</b> with real money.</>
              : sport === 'NBA'
              ? <>Pregame NBA same game pairs that make sense for the player, at Kalshi's own prices. <b>Get price</b> for a real quote; <b>Buy</b> only when it is under what the pair is worth.</>
              : <>Pregame NFL same game pairs whose legs move together, at Kalshi's own prices, then parlays under the bots' rules. <b>Get price</b> for a real Kalshi quote; <b>Buy</b> only when it is under what the combo is worth.</>}
            <Tip text="Each leg's chance is cut to what the graded record says comes true at its gap over the market, and lowered again where your own prop record came in under. The estimate is the legs bought one by one on Kalshi. A price is held for 45 seconds." />
          </div>
          <div className="row">
            <label className="small">$ a combo
              <input type="number" min={1} step={1} value={budget} onChange={(e) => setBudget(Math.max(1, Number(e.target.value) || 1))} style={{ width: 70, marginLeft: 6 }} />
            </label>
            <Tip text="The most one combo may cost. Until a live fill confirms how Kalshi's quotes read, a combo is one contract, which costs under $1. The account's open limit, the kill switch and your Kalshi cash still apply." />
            <button className={`btn ${mode === 'all' ? 'on' : ''}`} disabled={loading} onClick={() => setMode(mode === 'all' ? 'rules' : 'all')}
              title="See the combos our rules leave out, on the feed's own chances, with what our rules make of each.">{mode === 'all' ? 'Back to our rules' : 'Show filtered out'}</button>
            <button className="btn" disabled={loading} onClick={() => void load(true)}>{loading ? 'Reading…' : 'Refresh'}</button>
          </div>
        </div>
        {mode === 'all' && <div className="note warn small" style={{ marginTop: 10 }}><b>Filtered out view.</b> These use the feed's own chances, not cut by our rules, so the edges look bigger than the record says they are. Each card says what our rules make of it. Nothing here is recommended.</div>}
        {/* What the list holds, said first (2026-12-04: "the user is
            like it's not working when it is, there are just no new combos that
            have edges"). How it was built folds away below. */}
        {board && !loading && (list.length === 0 ? (
          <div className="note small" style={{ marginTop: 12 }}>
            <b>No {sport} combos with an edge right now.</b> That is normal on a light slate or early in the day: the app is working, and nothing passes our rules at today's prices. Prices move toward game time, so check again closer to tip. Checked {ago(board.at)}.
            {mode === 'rules' && <> You can still <a href="#" onClick={(e) => { e.preventDefault(); setMode('all') }}>see the filtered out ones</a>, with why each was left out.</>}
          </div>
        ) : mode === 'all' ? (
          <p className="small" style={{ margin: '12px 0 0' }}><b>{list.length} combos, filtered out included</b><span className="muted"> · checked {ago(board.at)}</span></p>
        ) : (
          <p className="small" style={{ margin: '12px 0 0' }}>
            {worthCount
              ? <><b>{worthCount} worth a price check</b>{outCount > 0 && <span className="muted"> · {outCount} that makers likely price above their worth, <a href="#" onClick={(e) => { e.preventDefault(); setShowOut(!showOut) }}>{showOut ? 'hide them' : 'show them'}</a></span>}</>
              : <><b>{outCount} {outCount === 1 ? 'pair' : 'pairs'} found, all likely priced above their worth by makers</b><span className="muted"> · shown below; Get price still asks, and Buy anyway is there if you want one</span></>}
            <span className="muted"> · checked {ago(board.at)}</span>
          </p>
        ))}
        {board && board.notes.length > 0 && (
          <details style={{ marginTop: 8 }}>
            <summary className="small muted" style={{ cursor: 'pointer' }}>How the list was built{list.length ? '' : ` (${board.legs.length} ${board.legs.length === 1 ? 'leg' : 'legs'} passed)`}</summary>
            {board.notes.map((n) => <p key={n} className="small muted" style={{ margin: '4px 0 0' }}>{n}</p>)}
          </details>
        )}
        {error && <div className="note bad small" style={{ marginTop: 10 }}>{error}</div>}
      </div>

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
        {visible.map((p, i) => {
          const q = live(p.id)
          const b = busy[p.id]
          const grade = gradeParlay(p)
          const group = (x: Parlay): string => (x.pricedOut ? 'priced_out' : x.recommended ? 'rec' : x.source ?? 'built')
          const src = group(p)
          const head = i === 0 || group(visible[i - 1]!) !== src
          const H = ({ children }: { children: ReactNode }) => <h2 style={{ margin: '6px 0 0', fontSize: 15 }}>{children}</h2>
          return (
            <div key={p.id} style={{ display: 'contents' }}>
            {head && (src === 'stack'
              ? <H>The Stack, every game<Tip text="Your own play: each quarterback's passing yards with his top pass catcher's receiving yards, both the same way. Where LazyEdge sends its own stack for a game, that one; otherwise the way our game total leans against Kalshi's main total. Our chance is priced together and not cut by the record; the card also says what Kalshi's own prices make of it. Get price asks makers; a quote up to 2c over our chance is a fair price, and above that needs Buy anyway." /></H>
              : src === 'priced_out'
              ? <H>Makers likely ask more than these are worth<Tip text="For each pair the app works out what Kalshi's makers will likely ask before you press anything: from your own last quotes for that kind of pair once there are 3, and before that the legs one by one times the whole measured link plus a little, which is how makers priced them on 6 December. These sit above what the pair is worth to us. Get price still asks, in case a maker is generous; a quote over what it is worth offers Buy anyway." /></H>
              : src === 'rec'
              ? <H>Recommended<Tip text={`The best few from every source together: at least ${RECOMMEND.minEdgePp} points of edge under our rules, at least a ${Math.round(RECOMMEND.minChance * 100)}% chance, and no player in two of them.`} /></H>
              : src === 'market_first'
                ? <H>{mode === 'all' ? 'Pairs left out, with why' : 'Pairs that make sense'}<Tip text={`${sport === 'NFL' ? "LazyEdge's same game pairs whose legs move together: one receiver's catches and yards, or a quarterback's yards with his own pass catcher's." : "LazyEdge's same game pairs where the link makes sense for the player: points with threes for a shooter, points with rebounds for a big, points with a win for a top two scorer."} Each leg counts at Kalshi's own price, the measured link is counted in full, both legs sit near the player's line, and the fair chance is 25% or better. A quote up to 2c over fair is a fair price and Buy is offered; 2 points under fair after the fee is an edge.`} /></H>
              : src === 'lazy_edge'
                ? <H>{mode === 'all' ? 'From LazyEdge' : 'More from LazyEdge'}<Tip text="The API's own slips and same game pairs under the same rules: each leg cut to what the record says comes true, then priced together so the legs moving together still count. The estimate is what a maker who knows that would charge." /></H>
                : <H>{team ? (mode === 'all' ? 'Team combos' : 'Team combos with an edge') : mode === 'all' ? 'Built here' : 'More built here'}<Tip text={team ? "Each leg is a pregame moneyline or spread where our chance is 5 to 20 points over Kalshi's ask, cut to the share of that gap the graded record says comes true, then lowered again where your own record on that kind of play came in under. Legs are on different games, so the chance is the legs multiplied. Add a leg grows one to three or more." : 'Parlays from the best single legs under our rules, legs on different games for the NBA. Add a leg grows one.'} /></H>)}
            <div className="card" style={{ padding: '14px 18px' }}>
              <div className="row" style={{ alignItems: 'flex-start' }}>
                <div style={{ flex: 1 }}>
                  {p.name && <div className="small muted" style={{ marginBottom: 2 }}>{p.name}</div>}
                  {grade && (
                    <div className="small" style={{ marginBottom: 4 }}>
                      <span className={grade.letter <= 'B' ? 'good' : grade.letter >= 'D' ? 'bad' : ''}><b>LazyEdge grade {grade.letter}</b></span>
                      {': '}{(grade.chance * 100).toFixed(1)}% to hit against {grade.fairC.toFixed(1)}c fair, <span className={EDGE_CLASS[edgeGrade(grade.edgePp)]}>{signed(grade.edgePp)} points, {edgeGrade(grade.edgePp)}</span>.
                      {grade.against > 0 && <span className="bad"> {grade.against === 1 ? 'One leg is' : `${grade.against} legs are`} on the side LazyEdge thinks is wrong.</span>}
                      <Tip text={`LazyEdge's own chance every leg hits, priced together, against what Kalshi's prices say the combo is worth. A is 5 points or more in our favour, B 2, C within 2, D 2 to 5 against, F more than 5 against. It sits beside the pricing below and changes none of it.`} />
                    </div>
                  )}
                  {p.legs.map((l, i) => (
                    <div key={l.id} className="small" style={{ padding: '2px 0' }}>
                      <b>{legTitle(l)}</b>
                      <span className="muted"> · {l.matchup}{l.startsAt ? `, ${kickoff(l.startsAt)}` : ''} · ask {l.askC}c · {p.system === 'market_first' ? `Kalshi says ${pct(l.ourP)}` : `feed ${pct(l.rawP)}, used ${pct(l.ourP)} · edge ${signed(l.edgePp)}`}</span>
                      <Tip text={l.honest.join('. ')} />
                      {(grade?.legs[i] || p.crowd?.legs[i]) && (
                        <div style={{ paddingLeft: 12 }}>
                          {grade?.legs[i] && <span className={grade.legs[i]!.gapPp <= -2 ? 'bad' : grade.legs[i]!.gapPp >= 2 ? 'good' : 'muted'}>{legWords(l, grade.legs[i]!)}</span>}
                          {p.crowd?.legs[i] && <span className="muted">{grade?.legs[i] ? ' · ' : ''}Crowd today: {crowdLegWords(p.crowd.legs[i]!)}</span>}
                        </div>
                      )}
                    </div>
                  ))}
                  {p.crowd && p.crowd.combo >= 3 && <div className="small muted" style={{ marginTop: 2 }}>This exact combo: {p.crowd.combo.toLocaleString('en-US')} different people asked Kalshi for it today.</div>}
                  {p.system === 'market_first' ? (
                    <div className="small" style={{ marginTop: 6 }}>
                      {!p.outside && p.maxPriceC !== undefined && (
                        <div className={p.pricedOut ? 'bad' : 'good'} style={{ marginBottom: 4 }}>
                          <b>{p.pricedOut ? 'Makers likely ask too much' : 'Worth a price check'}:</b> makers {p.makerFrom === 'record' ? 'have asked' : 'likely ask'} about {p.estimateC.toFixed(1)}c, {p.pricedOut ? `${(p.estimateC - p.maxPriceC).toFixed(1)}c over` : 'within'} the {p.maxPriceC.toFixed(1)}c fair price.
                        </div>
                      )}
                      {p.sense && <div className="muted" style={{ marginBottom: 4 }}>Why these go together: {p.sense}.</div>}
                      Fair <b>{pct(p.chance)}</b>
                      {' · '}Fair price up to <b>{(p.maxPriceC ?? 0).toFixed(1)}c</b>
                      {' · '}Pays about <b>{usd(p.chance > 0 ? 1 / p.chance : 0)}</b> per $1 at fair
                      {p.words && <div className="muted" style={{ marginTop: 4 }}>{p.words}</div>}
                    </div>
                  ) : (
                  <div className="small" style={{ marginTop: 6 }}>
                    Our chance <b>{pct(p.chance)}</b>
                    <span className="muted">{p.chanceBy === 'lazy_edge' ? ' (same game legs priced together)' : ' (legs multiplied)'}</span>
                    {' · '}Estimate <b>{p.estimateC.toFixed(1)}c</b>{p.lift > 1 && <span className="muted"> (legs {p.legsPriceC.toFixed(1)}c × lift {p.lift.toFixed(2)})</span>}
                    {' · '}Edge after fee <b className={p.edgePp >= 0 ? 'good' : 'bad'}>{signed(p.edgePp)}</b>
                    {' · '}Pays <b>{usd(p.payoutPerUsd)}</b> per $1
                    {p.source === 'stack' && p.words && <div className="muted" style={{ marginTop: 4 }}>{p.words}</div>}
                  </div>
                  )}
                  {p.rulesNote && <div className={`note small ${p.outside ? 'bad' : ''}`} style={{ marginTop: 8 }}>{p.outside ? <b>Outside our rules. </b> : <b>Passes our rules. </b>}{p.rulesNote}</div>}
                  {q && (
                    <div className="note small" style={{ marginTop: 8 }}>
                      Quote <b>{q.priceC}c</b> for {q.contracts} {q.contracts === 1 ? 'contract' : 'contracts'}: costs {usd(q.costUsd)} plus about {usd(q.feeUsd)} fee, pays {usd(q.payoutUsd)} if every leg hits.
                      Edge at this price <b className={q.edgePp >= 0 ? 'good' : 'bad'}>{signed(q.edgePp)}</b> points. Held {Math.max(0, Math.ceil((q.expiresAt - now) / 1000))}s.
                      {grade && <> LazyEdge at this quote: <b className={grade.chance * 100 - q.priceC >= 0 ? 'good' : 'bad'}>{signed(Math.round((grade.chance * 100 - q.priceC) * 10) / 10)}</b> points before the fee.</>}
                      {q.v2 && (
                        <div className={q.v2.ok ? 'good' : 'bad'} style={{ marginTop: 4 }}>
                          <b>Combo system v2: {q.v2.ok ? 'worth buying' : 'not worth buying'}.</b> Fair {q.v2.fairC.toFixed(1)}c at Kalshi's mids; honest chance {q.v2.honestC.toFixed(1)}% from each leg's shown edge. {q.v2.why.charAt(0).toUpperCase() + q.v2.why.slice(1)}.
                        </div>
                      )}
                      {(p.system === 'market_first' || p.source === 'stack') && !q.overMax && (
                        priceVerdict(q.priceC, p.chance) === 'edge'
                          ? <div className="good" style={{ marginTop: 4 }}><b>Under what it is worth:</b> {(p.chance * 100).toFixed(1)}% to hit at {q.priceC}c, an edge after the fee.</div>
                          : <div style={{ marginTop: 4 }}><b>Fair price:</b> {(p.chance * 100).toFixed(1)}% to hit at {q.priceC}c, within {MF.fairBandC}c of what it is worth. No edge, so over time it costs about the fee; it wins about 1 time in {(1 / Math.max(0.01, p.chance)).toFixed(1)}.</div>
                      )}
                      {q.overMax && (
                        <div className="bad" style={{ marginTop: 4 }}>
                          <b>Makers want {q.priceC}c; {q.v2 ? `fair is ${q.v2.fairC.toFixed(1)}c and v2 says not worth buying` : `a fair price is up to ${(p.maxPriceC ?? 0).toFixed(1)}c`}</b>: you would expect to lose about {Math.max(0, -q.edgePp).toFixed(1)}c a contract over time. This quote now counts toward what makers usually ask for pairs like this.
                        </div>)}
                    </div>
                  )}
                  {notes[p.id] && <div className="note warn small" style={{ marginTop: 8 }}>{notes[p.id]}</div>}
                </div>
                <div className="row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
                  {q && (
                    <button className={`btn ${q.overMax ? 'danger' : 'primary'}`} disabled={Boolean(b)} onClick={() => void buy(p, q)} title="Opens one warning with the exact price and cost; nothing is bought until you press Buy there.">
                      {b === 'Buying…' ? 'Buying…' : `${q.overMax ? 'Buy anyway' : 'Buy'} ${q.contracts} at ${q.priceC}c, ${usd(q.costUsd + q.feeUsd)}`}
                    </button>
                  )}
                  <button className={`btn ${q ? '' : 'primary'}`} disabled={Boolean(b)} onClick={() => void price(p)}>{b === 'Asking Kalshi\'s makers…' ? 'Asking makers, up to 20s…' : q ? 'Price again' : p.pricedOut ? 'Price anyway' : 'Get price'}</button>
                  {p.system !== 'market_first' && p.legs.length < COMBO_RISK[risk].maxLegs && (
                    <button className="btn" disabled={Boolean(b)} onClick={() => void addLeg(p)}>{b === 'Adding a leg…' ? 'Adding…' : 'Add a leg'}</button>
                  )}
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

      <TrackCard />
    </div>
  )
}
