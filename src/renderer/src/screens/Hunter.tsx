// The combo hunter's card on the Maker screen (2026-12-18: "do both"):
// buys game line combos only where our chance beats a maker's price. Off
// every time the app starts; on only by this switch.
import { useEffect, useState } from 'react'
import { HUNTER_LEG, type HunterSettings, type HunterState } from '@shared/hunter'
import { ago, api } from '../api'
import { Tip } from '../ui'

const KIND_CLASS: Record<string, string> = { bought: 'good', error: 'bad', passed: 'muted', no_quote: 'muted', looked: 'muted', capped: 'muted' }
const KIND_WORDS: Record<string, string> = { looked: 'Looked', asked: 'Priced', passed: 'Passed', bought: 'Bought', no_quote: 'No price', error: 'Problem', on: 'On', off: 'Off', capped: 'Capped' }

export function HunterCard() {
  const [s, setS] = useState<HunterState | null>(null)
  const [edit, setEdit] = useState<HunterSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [showLooks, setShowLooks] = useState(false)

  useEffect(() => {
    const read = (): void => { void api.hunterState().then((x) => { setS(x); setEdit((e) => e ?? x.settings) }).catch((e) => setError((e as Error).message)) }
    read()
    const t = setInterval(read, 15_000)
    return () => clearInterval(t)
  }, [])

  const run = async (fn: () => Promise<HunterState>): Promise<void> => {
    setBusy(true); setError('')
    try { const x = await fn(); setS(x); setEdit(x.settings) } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }

  if (!s || !edit) return <div className="card" style={{ marginTop: 14 }}><p className="small muted">{error || 'Reading the hunter…'}</p></div>
  const num = (k: keyof HunterSettings, label: string, tip: string, step = 1) => (
    <label className="small" style={{ display: 'block', marginBottom: 8 }}>{label} <Tip text={tip} />
      <input type="number" step={step} value={edit[k]} disabled={s.on} onChange={(e) => setEdit({ ...edit, [k]: Number(e.target.value) })} style={{ width: 90, marginLeft: 8 }} />
    </label>
  )
  const events = s.events.filter((e) => showLooks || e.kind !== 'looked')
  const r = s.record

  return (
    <div className="card" style={{ marginTop: 14 }}>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <b style={{ fontSize: 16 }}>Combo hunter: {s.on ? 'hunting live' : 'off'}</b>
          {s.on && s.onSince && <span className="small muted"> · on since {ago(s.onSince)}{s.lastLook ? ` · last look ${ago(s.lastLook)}` : ''}</span>}
          {s.problem && <div className="small bad">{s.problem}</div>}
        </div>
        {s.on
          ? <button className="btn danger" disabled={busy} onClick={() => void run(api.hunterStop)}>Turn off</button>
          : confirming
            ? <span className="row" style={{ gap: 8 }}>
                <button className="btn danger" disabled={busy} onClick={() => { setConfirming(false); void run(api.hunterStart) }}>Yes, hunt live</button>
                <button className="btn ghost" onClick={() => setConfirming(false)}>Not yet</button>
              </span>
            : <button className="btn primary" disabled={busy} onClick={() => setConfirming(true)}>Turn on</button>}
      </div>
      <p className="small" style={{ margin: '8px 0' }}>
        <b>Real money.</b> Every {edit.everyMin} minutes before the games it builds NBA and NFL game line combos (winners, spreads, totals, every leg on a different game, each leg on the side LazyEdge's chance favours over Kalshi's mid), asks Kalshi's makers for a price on the best {edit.perRun}, and buys the parlay only when our chance beats the price by {edit.minGapC}c or more after the fee. A combo is never asked for twice within {edit.repeatHours} hours, and no game sits in more than {edit.legMax} of the day's combos. A game the API flags as far from the sportsbooks' line is never a leg. Off every time the app starts.
      </p>
      <div className="small muted">
        Today: {s.today.asked} priced · {s.today.bought} bought · ${s.today.spentUsd.toFixed(2)} of ${edit.maxDayUsd}
        {' '}· Last 30 days: {r.n} bought, {r.settled} settled, {r.won} won, <b className={r.pnlUsd > 0 ? 'good' : r.pnlUsd < 0 ? 'bad' : ''}>{r.pnlUsd >= 0 ? '+' : '−'}${Math.abs(r.pnlUsd).toFixed(2)}</b>
      </div>
      {error && <div className="note bad small" style={{ marginTop: 8 }}>{error}</div>}

      <details className="small" style={{ marginTop: 10 }}>
        <summary><b>Why it buys where it buys, and its limits</b></summary>
        <p style={{ margin: '6px 0 10px' }}>
          Across 654 combos other traders bought on Kalshi from 8 to 15 December, the ones where LazyEdge's chance sat 2c or more over the price paid made the buyer about 17c a contract (119 combos, nearly all game lines on different games, bought as the parlay). Within 2c of ours they made about 8c, and where ours said they overpaid, about 4c. Kalshi's own leg prices did not separate them. One night (9 December) carries much of it, so this runs small until more nights agree. Legs priced {HUNTER_LEG.minMidC} to {HUNTER_LEG.maxMidC}c, books no wider than {HUNTER_LEG.maxSpreadC}c, our chance at most {HUNTER_LEG.maxGapPp} points over the mid (bigger gaps are where our number has been wrong), and no game the API labels RATING_Q.
        </p>
        {num('minGapC', 'Our chance over the price, after the fee, cents', 'A combo is bought only when LazyEdge\'s chance beats the best maker price by this much a contract once Kalshi\'s taker fee is paid.', 0.5)}
        {num('maxComboUsd', 'Most one combo may cost, $', 'The request asks for no more contracts than this buys.')}
        {num('maxDayUsd', 'Most in one day, $', 'All the hunter\'s combos in one trading day.')}
        {num('maxCombosDay', 'Most combos in one day', 'The hunter stops buying for the day at this many.')}
        {num('maxLegs', 'Most legs', 'Two legs up to this many, every leg on a different game.')}
        {num('legMax', 'Most of the day\'s combos one leg may sit in', 'So one missed leg cannot sink many combos at once.')}
        {num('repeatHours', 'Hours before a combo is asked for again', 'So it spreads across new combos instead of asking for the same ones over and over.')}
        {num('everyMin', 'Minutes between looks', 'Each look reads the board and up to 30 leg books.')}
        {num('perRun', 'Prices asked for each look', 'Kalshi\'s makers see every request; a few a look keeps us from looking like a scanner.')}
        <button className="btn" disabled={busy || s.on} onClick={() => void run(() => api.hunterSave(edit))}>Save settings</button>
        {s.on && <span className="muted"> Turn it off to change settings.</span>}
      </details>

      <div className="row" style={{ justifyContent: 'space-between', marginTop: 10 }}>
        <b className="small">What it did</b>
        <label className="small"><input type="checkbox" checked={showLooks} onChange={(e) => setShowLooks(e.target.checked)} /> Show each look</label>
      </div>
      {!events.length && <p className="small muted">Nothing yet.</p>}
      {events.slice(0, 30).map((e, i) => (
        <div key={i} className="small" style={{ padding: '3px 0', borderTop: i ? '1px solid var(--line)' : undefined }}>
          <span className="muted">{new Date(e.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>{' '}
          <b className={KIND_CLASS[e.kind] ?? ''}>{KIND_WORDS[e.kind] ?? e.kind}</b> <span className="muted">{e.title}</span>
          <div>{e.detail}</div>
        </div>
      ))}
    </div>
  )
}
