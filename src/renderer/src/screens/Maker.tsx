// The combo maker (2026-12-07: "new tab on the main nav and i can
// test it"): other traders' combo requests answered with a live two sided
// quote from your Kalshi account, under hard caps. Off every time the app
// starts; on only by this switch.
import { words } from '@shared/gatewords'
import { useEffect, useState } from 'react'
import { MAKER_MAX_DISAGREE_C, MAKER_MAX_MOVE_C, MAKER_MAX_SPREAD_C, makerFeeC, marginFor, type MakerSettings, type MakerState } from '@shared/maker'
import { ago, api } from '../api'
import { Tip } from '../ui'

const KIND_CLASS: Record<string, string> = { filled: 'good', confirmed: 'good', error: 'bad', declined: 'bad', pulled: 'muted', skipped: 'muted', seen: 'muted' }

export function Maker() {
  const [s, setS] = useState<MakerState | null>(null)
  const [edit, setEdit] = useState<MakerSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [showSkips, setShowSkips] = useState(false)
  const [testText, setTestText] = useState('')

  useEffect(() => {
    void api.makerState().then((x) => { setS(x); setEdit(x.settings); setTestText(x.settings.testMarginsC.join(', ')) }).catch((e) => setError((e as Error).message))
    return window.lazyedge.on('maker', (next) => setS(next as MakerState))
  }, [])

  const run = async (fn: () => Promise<MakerState>): Promise<void> => {
    setBusy(true); setError('')
    try { const x = await fn(); setS(x); setEdit(x.settings); setTestText(x.settings.testMarginsC.join(', ')) } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }

  if (!s || !edit) return <p className="muted">{error || 'Reading the maker…'}</p>
  const num = (k: keyof MakerSettings, label: string, tip: string, step = 1) => (
    <label className="small" style={{ display: 'block', marginBottom: 8 }}>{label} <Tip text={tip} />
      <input type="number" step={step} value={edit[k] as number} disabled={s.on} onChange={(e) => setEdit({ ...edit, [k]: Number(e.target.value) })} style={{ width: 90, marginLeft: 8 }} />
    </label>
  )
  const events = s.events.filter((e) => showSkips || e.kind !== 'skipped')

  return (
    <div>
      <div className={`note ${s.on ? 'warn' : ''} small`} style={{ marginBottom: 14 }}>
        <b>Real money.</b> When on, the app answers other traders' NFL and NBA combo requests on Kalshi with a real two sided quote from your account. A quote someone takes is confirmed automatically within Kalshi's 3 second window, only if no leg's price moved more than {MAKER_MAX_MOVE_C}c and the caps below still hold. A filled quote is a real position you hold until the games settle. It is off every time the app starts, and the kill switch turns it off and pulls every quote.
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <b style={{ fontSize: 16 }}>{s.on ? 'Quoting live' : 'Off'}</b>
            {s.on && s.onSince && <span className="small muted"> · on since {ago(s.onSince)} · {s.liveQuotes} quotes out · ${s.openUsd.toFixed(2)} open from fills</span>}
            {s.problem && <div className="small bad">Last check failed: {s.problem}</div>}
          </div>
          {s.on
            ? <button className="btn danger" disabled={busy} onClick={() => void run(api.makerStop)}>Turn off and pull quotes</button>
            : confirming
              ? <span className="row" style={{ gap: 8 }}>
                  <button className="btn danger" disabled={busy} onClick={() => { setConfirming(false); void run(api.makerStart) }}>Yes, quote live</button>
                  <button className="btn ghost" onClick={() => setConfirming(false)}>Not yet</button>
                </span>
              : <button className="btn primary" disabled={busy} onClick={() => setConfirming(true)}>Turn on</button>}
        </div>
        {confirming && <p className="small" style={{ marginTop: 8 }}>Each fill can risk up to <b>${edit.maxFillUsd}</b>, all fills together <b>${edit.maxOpenUsd}</b>, one game <b>${edit.maxGameUsd}</b>. Each side is bid Kalshi's fee plus {edit.marginC}c under fair.</p>}
        <div className="small muted" style={{ marginTop: 8 }}>
          Requests seen {s.counts.seen} · quoted {s.counts.quoted} · taken {s.counts.accepted} · confirmed {s.counts.confirmed} · filled {s.counts.filled}
          {s.on && <> · requests arrive {s.live ? <b className="good">live</b> : <b>by polling every 2.5s</b>}</>}
        </div>
        {s.checks.n > 0 && (
          <div className="note small" style={{ marginTop: 8 }}>
            <b>What became of {s.checks.n} quotes, a minute on:</b> {s.checks.taken} taken from us · {s.checks.lostPrice} traded cheaper elsewhere{s.checks.medianGapC !== null && ` (ours a median ${s.checks.medianGapC}c higher)`} · {s.checks.lostSpeed} traded before our quote went up · {s.checks.lostOther} went to another maker at our price or worse · {s.checks.noTrade} not traded at all.
            {s.checks.medianDelayS !== null && <> Our quotes go up a median {s.checks.medianDelayS}s after the request.</>}
          </div>
        )}
        {s.skips.length > 0 && (() => {
          const total = s.skips.reduce((a, x) => a + x.n, 0)
          return (
            <details className="small" style={{ marginTop: 8 }}>
              <summary><b>Why {total.toLocaleString()} requests today were not quoted</b></summary>
              {s.skips.map((x) => (
                <div key={x.reason} className="row" style={{ justifyContent: 'space-between', padding: '2px 0' }}>
                  <span>{x.words}</span><span className="muted">{x.n.toLocaleString()} · {Math.round((100 * x.n) / total)}%</span>
                </div>
              ))}
            </details>
          )
        })()}
        {error && <div className="note bad small" style={{ marginTop: 8 }}>{error}</div>}
      </div>

      {s.marginTest.length > 0 && (
        <div className="card" style={{ marginTop: 14 }}>
          <b>Price test today</b>
          <p className="small muted" style={{ margin: '4px 0 6px' }}>Of the quotes someone traded, how many were ours at each margin kept after the fee. The best price is the one with the most fills that still keeps something; the fills below say whether the buyers lose more than fair.</p>
          <table className="small" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr className="muted"><td>Margin</td><td>Quotes</td><td>Traded</td><td>Ours</td><td>Won %</td><td>Lost on price</td><td>Winner under us</td></tr></thead>
            <tbody>
              {s.marginTest.map((r) => (
                <tr key={r.marginC}>
                  <td>{r.marginC}c</td><td>{r.quotes}</td><td>{r.traded}</td><td>{r.taken}</td><td>{r.winPct === null ? '·' : `${r.winPct}%`}</td><td>{r.lostPrice}</td><td>{r.medianGapC === null ? '·' : `${r.medianGapC}c`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="card" style={{ marginTop: 14 }}>
        <b>Fills, last 30 days</b>
        {!s.fills.length && <p className="small muted">No fills yet.</p>}
        {s.fillGroups.length > 0 && (
          <table className="small" style={{ width: '100%', marginTop: 6, borderCollapse: 'collapse' }}>
            <thead><tr className="muted"><td>Kind</td><td>Fills</td><td>Staked</td><td>Fees</td><td>Settled</td><td>Won</td><td>Profit</td></tr></thead>
            <tbody>
              {s.fillGroups.map((g) => (
                <tr key={g.kind}>
                  <td>{g.kind}</td><td>{g.n}</td><td>${g.costUsd.toFixed(2)}</td><td>${g.feeUsd.toFixed(2)}</td><td>{g.settled}</td><td>{g.won}</td>
                  <td className={g.pnlUsd > 0 ? 'good' : g.pnlUsd < 0 ? 'bad' : ''}>{g.settled ? `${g.pnlUsd >= 0 ? '+' : '−'}$${Math.abs(g.pnlUsd).toFixed(2)}` : 'open'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {s.fills.length > 0 && (
          <details className="small" style={{ marginTop: 8 }}>
            <summary>Each fill</summary>
            {s.fills.map((f, i) => (
              <div key={i} style={{ padding: '3px 0', borderTop: i ? '1px solid var(--line)' : undefined }}>
                <span className="muted">{new Date(f.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>{' '}
                {f.kind}: we hold {f.side.toUpperCase()}, {f.contracts} at {f.priceC.toFixed(1)}c (${f.costUsd.toFixed(2)}, fee ${f.feeUsd.toFixed(2)}){' '}
                <b className={f.pnlUsd === null ? 'muted' : f.pnlUsd > 0 ? 'good' : 'bad'}>{f.pnlUsd === null ? 'open' : `${f.pnlUsd >= 0 ? '+' : '−'}$${Math.abs(f.pnlUsd).toFixed(2)}`}</b>
                <div className="muted">{f.title}</div>
              </div>
            ))}
          </details>
        )}
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <b>How it prices</b>
        <p className="small" style={{ margin: '6px 0 10px' }}>
          Each leg at Kalshi's own mid (books no wider than {MAKER_MAX_SPREAD_C}c). Legs on different games are multiplied. A same game pair is quoted only where LazyEdge's feed measured how its two legs move together, and that link is counted in full. Both sides are bid the margin under fair, so whoever takes it pays about fair plus the margin. A quote lives 30 seconds and is pulled at once if a leg moves.
        </p>
        {num('marginC', 'Margin kept after the fee, cents a contract', 'What a fill keeps after Kalshi\'s maker fee, at fair by both Kalshi\'s prices and LazyEdge\'s own chance. On 2026-12-08 the makers winning two game NBA winners asked only about 0.2 to 0.6c over fair, under the fee we pay.', 0.5)}
        {num('extraPerLegC', 'Extra margin for each leg past two, cents', 'Added to the margin for a three leg combo, twice for a four leg one. Bigger combos trade far less often, so they may carry a wider margin.', 0.5)}
        <p className="small muted" style={{ margin: '0 0 10px' }}>
          Two legs keep {marginFor(edit, 2)}c, three {marginFor(edit, 3)}c, four {marginFor(edit, 4)}c. Kalshi's fee comes off first: on the first fills it charged about {makerFeeC(50).toFixed(2)}c a contract at a 50c price and {makerFeeC(20).toFixed(2)}c at 20c or 80c. So a 50c two leg combo is bid about {(makerFeeC(50) + marginFor(edit, 2)).toFixed(2)}c under fair on each side.
        </p>
        <p className="small muted" style={{ margin: '0 0 10px' }}>
          Only game lines are quoted: winners, spreads and totals. Combos with a player prop leg are turned down, because across 2,337 graded combo trades the takers beat the makers there by about 11c a contract. LazyEdge's own look: where the engine's board prices a leg, its chance is used beside Kalshi's. Each side is valued at whichever of the two says it is worth less, and when the two are {MAKER_MAX_DISAGREE_C}c or more apart the request is turned down, so the system only ever makes a quote more careful, never more eager.
        </p>
        {num('maxFillUsd', 'Most one fill may risk, $', 'A request whose full size could cost more than this is not quoted. A quote covers the whole request.')}
        {num('maxOpenUsd', 'Most all open fills and quotes may risk, $', 'Open maker positions plus every quote still out.')}
        {num('maxGameUsd', 'Most on one game, $', 'Fills and quotes touching one game together.')}
        {edit.maxGameUsd < edit.maxFillUsd && <div className="note warn small" style={{ marginBottom: 8 }}>Most on one game is under most one fill may risk, so any request over ${edit.maxGameUsd} is blocked by the game cap. Set it at least as high.</div>}
        {edit.maxOpenUsd < edit.maxFillUsd * 2 && <div className="note warn small" style={{ marginBottom: 8 }}>Open counts the quotes still out as well as fills, so ${edit.maxOpenUsd} leaves room for only one quote of ${edit.maxFillUsd} at a time.</div>}
        {num('minLegs', 'Fewest legs', 'Combos with fewer legs are not quoted. On 2026-12-09 the maker lost 6 of 7 two leg fills; at 3, same game pairs are never quoted.')}
        <label className="small" style={{ display: 'block', marginBottom: 6 }}><input type="checkbox" checked={edit.differentGames} disabled={s.on} onChange={(e) => setEdit({ ...edit, differentGames: e.target.checked })} /> Quote combos of legs on different games</label>
        <label className="small" style={{ display: 'block', marginBottom: 10 }}><input type="checkbox" checked={edit.sameGamePairs} disabled={s.on} onChange={(e) => setEdit({ ...edit, sameGamePairs: e.target.checked })} /> Quote same game pairs the feed has measured</label>
        <label className="small" style={{ display: 'block', marginBottom: 6 }}><input type="checkbox" checked={edit.bigParlays} disabled={s.on} onChange={(e) => setEdit({ ...edit, bigParlays: e.target.checked })} /> Quote big parlays: 7 legs and up, every leg on a different game</label>
        {edit.bigParlays && (
          <div style={{ marginLeft: 22 }}>
            {num('bigMaxLegs', 'Most legs', 'Graded Kalshi parlays of 7 to 9 legs hit about half as often as buyers paid for, three nights running; 10 and up swung both ways.')}
            {num('bigMarginPct', 'Margin, percent of fair', 'A big parlay is bid this share of fair under it, or the margin above if that is more. On a 4c parlay, 25% asks a buyer about 5c.')}
            <p className="small muted" style={{ margin: '0 0 10px' }}>A filled big parlay usually leaves you holding its NO: nearly a dollar a contract at risk to keep a few cents, and one hit loses most of the fill. The caps above hold each fill, and each game it touches. Legs sharing a game are never priced as if they were separate.</p>
          </div>
        )}
        <label className="small" style={{ display: 'block', marginBottom: 4 }}>Price test, margins after the fee <Tip text="Each request is bid at one of these, picked at random, instead of the margin above, so the screen can show how often each price is taken. Up to six, comma separated, as low as -1 (paying up to 1c a contract for a fill). Leave empty to use the one margin." />
          <input type="text" value={testText} disabled={s.on} placeholder="e.g. -0.4, -0.2, 0, 0.2" onChange={(e) => setTestText(e.target.value)} style={{ width: 200, marginLeft: 8 }} />
        </label>
        <p className="small muted" style={{ margin: '0 0 10px' }}>Below zero means a fill costs a little by Kalshi's own prices, to find where the other makers are and whether the buyers who take it lose more than fair says.</p>
        <button className="btn" disabled={busy || s.on} onClick={() => void run(() => api.makerSave({ ...edit, testMarginsC: testText as unknown as number[] }))}>Save settings</button>
        {s.on && <span className="small muted"> Turn it off to change settings.</span>}
      </div>

      <div className="card" style={{ marginTop: 14 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <b>What it did</b>
          <label className="small"><input type="checkbox" checked={showSkips} onChange={(e) => setShowSkips(e.target.checked)} /> Show requests not quoted</label>
        </div>
        {!events.length && <p className="small muted">Nothing yet.</p>}
        {events.map((e, i) => (
          <div key={i} className="small" style={{ padding: '3px 0', borderTop: i ? '1px solid var(--line)' : undefined }}>
            <span className="muted">{new Date(e.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })}</span>{' '}
            <b className={KIND_CLASS[e.kind] ?? ''}>{words(e.kind)}</b> <span className="muted">{e.title}</span>
            <div>{e.detail}</div>
          </div>
        ))}
      </div>
    </div>
  )
}
