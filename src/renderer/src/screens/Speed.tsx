// The speed lane (2026-12-08): the lag tracker's scoreboard, every
// prop rung a player crossed with when we saw it against when Kalshi's price
// got there, and the fast lane's switch. The tracker only reads; the lane buys
// only when switched on, and is off every time the app starts.
import { useEffect, useState } from 'react'
import { DECIDED_ASK_C, type SpeedSettings, type SpeedState } from '@shared/speed'
import { ago, api } from '../api'
import { Tip } from '../ui'

const secs = (s: number | null): string => (s === null ? '?' : `${s > 0 ? '+' : ''}${s.toFixed(1)}s`)
const clock = (t: number | null): string => (t ? new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '?')

export function Speed() {
  const [s, setS] = useState<SpeedState | null>(null)
  const [edit, setEdit] = useState<SpeedSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    const load = (): void => { void api.speedState().then((x) => { setS(x); setEdit((e) => e ?? x.settings) }).catch((e) => setError((e as Error).message)) }
    load()
    const t = setInterval(load, 10_000)
    const off = window.lazyedge.on('speed', (next) => setS((prev) => ({ ...(next as SpeedState), board: prev?.board ?? (next as SpeedState).board })))
    return () => { clearInterval(t); off() }
  }, [])

  const run = async (fn: () => Promise<SpeedState>): Promise<void> => {
    setBusy(true); setError('')
    try { const x = await fn(); setS(x); setEdit(x.settings) } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }

  if (!s || !edit) return <p className="muted">{error || 'Reading the tracker…'}</p>
  const num = (k: 'maxPriceC' | 'usdPerPlay' | 'maxNightUsd' | 'confirmReads', label: string, tip: string) => (
    <label className="small" style={{ display: 'block', marginBottom: 8 }}>{label} <Tip text={tip} />
      <input type="number" value={edit[k]} disabled={s.laneOn} onChange={(e) => setEdit({ ...edit, [k]: Number(e.target.value) })} style={{ width: 80, marginLeft: 8 }} />
    </label>
  )

  return (
    <div>
      <div className="note small" style={{ marginBottom: 14 }}>
        <b>Are we ahead of Kalshi?</b> Every time the feed shows a player reaching a prop rung (21 points against 20+), the tracker records when the play happened, when we saw it, and when Kalshi's price showed it decided ({DECIDED_ASK_C}c or more). <b>Lead</b> is how many seconds Kalshi got there after we saw it: positive means we were first, negative means Kalshi had already moved. The tracker only reads.
      </div>

      <div className="card">
        <div className="small">
          Kalshi live prices: {s.stream.connected ? <b className="good">connected</b> : <b className="bad">not connected</b>}{s.stream.lastMessageAt && <span className="muted"> · last price {ago(s.stream.lastMessageAt)}</span>}
          {s.stream.problem && <span className="bad"> · {s.stream.problem}</span>}
          {s.stream.connected && s.stream.threaded !== undefined && <span className="muted"> · {s.stream.threaded ? 'read on its own thread' : 'read on the main thread'}</span>}
          {!s.stream.problem && s.stream.notice && <div className="small muted">{s.stream.notice}</div>}
          {s.scores && (
            <div>
              LazyEdge NBA scores: {s.scores.connected ? <b className="good">connected</b> : <b className="muted">not connected</b>}
              {s.scores.lastScoreAt && <span className="muted"> · last score {ago(s.scores.lastScoreAt)}, each one sets off a read at once</span>}
              {s.scores.problem && <span className="muted"> · {s.scores.problem}</span>}
            </div>
          )}
        </div>
        <div className="small">Feed: {s.lastReadAt ? <>last read {ago(s.lastReadAt)}</> : 'not read yet'}{s.feedProblem && <span className="bad"> · {s.feedProblem}</span>}</div>
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <b>Scoreboard, last 7 days</b>
        {!s.board.length
          ? <p className="small muted">No crossings yet. They show once players are in games.</p>
          : <table className="small" style={{ width: '100%', marginTop: 6 }}>
              <thead><tr><th style={{ textAlign: 'left' }}>Sport</th><th style={{ textAlign: 'left' }}>Stat</th><th>Crossings</th><th>Kalshi still behind when seen</th><th>Median lead</th><th>Median cents left</th><th>Bought</th></tr></thead>
              <tbody>{s.board.map((r) => (
                <tr key={`${r.sport}${r.stat}`}><td>{r.sport}</td><td>{r.stat}</td><td style={{ textAlign: 'center' }}>{r.n}</td>
                  <td style={{ textAlign: 'center' }}>{r.ahead} ({r.n ? Math.round((r.ahead / r.n) * 100) : 0}%)</td>
                  <td style={{ textAlign: 'center' }} className={r.medianLeadS !== null && r.medianLeadS > 0 ? 'good' : 'bad'}>{secs(r.medianLeadS)}</td>
                  <td style={{ textAlign: 'center' }}>{r.medianCentsLeft === null ? '—' : `${r.medianCentsLeft}c`}</td>
                  <td style={{ textAlign: 'center' }}>{r.boughtN}</td></tr>
              ))}</tbody>
            </table>}
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div><b style={{ fontSize: 16 }}>Fast lane: {s.laneOn ? 'buying live' : 'off'}</b>{s.laneOn && <span className="small muted"> · ${s.nightUsd.toFixed(2)} of ${s.settings.maxNightUsd} used tonight</span>}</div>
          {s.laneOn
            ? <button className="btn danger" disabled={busy} onClick={() => void run(api.speedLaneOff)}>Turn off</button>
            : confirming
              ? <span className="row" style={{ gap: 8 }}><button className="btn danger" disabled={busy} onClick={() => { setConfirming(false); void run(api.speedLaneOn) }}>Yes, buy live</button><button className="btn ghost" onClick={() => setConfirming(false)}>Not yet</button></span>
              : <button className="btn primary" disabled={busy} onClick={() => setConfirming(true)}>Turn on</button>}
        </div>
        <p className="small" style={{ margin: '6px 0 10px' }}>
          When on, a rung the feed shows reached on {edit.confirmReads} {edit.confirmReads === 1 ? 'read' : 'reads in a row'} is bought on Kalshi at its ask if that is {edit.maxPriceC}c or less, with an order that fills now or not at all. A stat the league later corrects, or a play reversed on review, can still lose. Off every time the app starts; the kill switch turns it off.
        </p>
        {num('maxPriceC', 'Buy at this price or less, cents', 'A decided rung pays $1; at 96c that is 4c a contract less the fee.')}
        {num('usdPerPlay', 'Dollars a play', 'Contracts are this divided by the ask.')}
        {num('maxNightUsd', 'Dollars a night', 'All speed lane buys on one trading day together.')}
        {num('confirmReads', 'Feed reads that must agree (1 to 3)', '2 waits one more read, about 3 seconds, so a feed glitch is not bought. 1 is faster.')}
        <label className="small" style={{ display: 'block', marginBottom: 6 }}><input type="checkbox" checked={edit.nfl} disabled={s.laneOn} onChange={(e) => setEdit({ ...edit, nfl: e.target.checked })} /> NFL</label>
        <label className="small" style={{ display: 'block', marginBottom: 10 }}><input type="checkbox" checked={edit.nba} disabled={s.laneOn} onChange={(e) => setEdit({ ...edit, nba: e.target.checked })} /> NBA</label>
        <button className="btn" disabled={busy || s.laneOn} onClick={() => void run(() => api.speedSave(edit))}>Save settings</button>
        {error && <div className="note bad small" style={{ marginTop: 8 }}>{error}</div>}
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <b>Every crossing</b>
        {!s.events.length && <p className="small muted">Nothing yet.</p>}
        {s.events.map((e, i) => (
          <div key={`${e.ticker}${e.seenAt}`} className="small" style={{ padding: '3px 0', borderTop: i ? '1px solid var(--line)' : undefined }}>
            <b>{e.player} {e.threshold}+ {e.stat}</b> <span className="muted">({e.sport}, had {e.value})</span>
            <div className="muted">
              play {clock(e.sourceAt)} · seen {clock(e.seenAt)} · Kalshi decided {clock(e.kalshiAt)} · lead <span className={e.leadS !== null && e.leadS > 0 ? 'good' : ''}>{secs(e.leadS)}</span> · ask when seen {e.askAtSeen === null ? '?' : `${e.askAtSeen}c`}{e.sizeAtSeen !== null && ` (${e.sizeAtSeen} offered)`} · {e.lane}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
