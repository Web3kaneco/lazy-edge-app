// The combo maker (2026-12-07: "new tab on the main nav and i can
// test it"): other traders' combo requests answered with a live two sided
// quote from your Kalshi account, under hard caps. Off every time the app
// starts; on only by this switch.
import { words } from '@shared/gatewords'
import { useEffect, useState } from 'react'
import { MAKER_DEFAULTS, MAKER_MAX_MOVE_C, MAKER_RANGES, ONE_GAME_TESTED, WHEN_WORDS, makerFeeC, makerProblems, marginFor, oneGameQuote, oneGameWords, readTestMargins, type MakerNumber, type MakerSettings, type MakerSport, type MakerState, type OneGameWhen } from '@shared/maker'
import { SHARP, shortBuyer, type BuyersView } from '@shared/buyers'
import { ago, api } from '../api'
import { Chips, Tip } from '../ui'
import { HunterCard } from './Hunter'

const KIND_CLASS: Record<string, string> = { filled: 'good', confirmed: 'good', error: 'bad', declined: 'bad', pulled: 'muted', skipped: 'muted', seen: 'muted' }

export function Maker() {
  const [s, setS] = useState<MakerState | null>(null)
  const [edit, setEdit] = useState<MakerSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [showSkips, setShowSkips] = useState(false)
  const [testText, setTestText] = useState('')
  const [confirmingNovig, setConfirmingNovig] = useState(false)

  useEffect(() => {
    void api.makerState().then((x) => { setS(x); setEdit(x.settings); setTestText(x.settings.testMarginsC.join(', ')) }).catch((e) => setError((e as Error).message))
    return window.lazyedge.on('maker', (next) => setS(next as MakerState))
  }, [])

  // keepEdits: an action that is not about the settings leaves unsaved ones be.
  const run = async (fn: () => Promise<MakerState>, keepEdits = false): Promise<void> => {
    setBusy(true); setError('')
    try { const x = await fn(); setS(x); if (!keepEdits) setEdit(x.settings); if (!keepEdits) setTestText(x.settings.testMarginsC.join(', ')) } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }

  if (!s || !edit) return <p className="muted">{error || 'Reading the maker…'}</p>
  // A number left empty or outside what the app allows is marked and holds the
  // save, so nothing is changed behind the user.
  const outside = (k: MakerNumber): boolean => { const v = edit[k]; return !Number.isFinite(v) || v < MAKER_RANGES[k][0] || v > MAKER_RANGES[k][1] }
  const num = (k: MakerNumber, label: string, tip: string, step = 1) => (
    <label className="small" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}><span style={{ width: 310 }}>{label} <Tip text={tip} /></span>
      <input type="number" step={step} min={MAKER_RANGES[k][0]} max={MAKER_RANGES[k][1]} value={Number.isFinite(edit[k]) ? edit[k] : ''} onChange={(e) => setEdit({ ...edit, [k]: e.target.value === '' ? NaN : Number(e.target.value) })} style={{ width: 90 }} />
      {outside(k) && <span className="bad" style={{ marginLeft: 8 }}>Set this from {MAKER_RANGES[k][0]} to {MAKER_RANGES[k][1]}.</span>}
    </label>
  )
  const check = (k: 'differentGames' | 'sameGamePairs' | 'bigParlays' | 'props' | 'oneGame' | 'oneGameProps' | 'skipHidden' | 'skipSharps', label: string, bold = false) => (
    <label className="small" style={{ display: 'block', marginBottom: 6 }}><input type="checkbox" checked={edit[k]} onChange={(e) => setEdit({ ...edit, [k]: e.target.checked })} /> {bold ? <b>{label}</b> : label}</label>
  )
  const invalid = (Object.keys(MAKER_RANGES) as MakerNumber[]).some(outside) || edit.oneGameMaxLegs < edit.oneGameMinLegs || edit.bigMaxLegs < edit.bigMinLegs
  const now: MakerSettings = { ...edit, testMarginsC: readTestMargins(testText) }
  const changed = (Object.keys(s.settings) as (keyof MakerSettings)[]).some((k) => JSON.stringify(now[k]) !== JSON.stringify(s.settings[k]))
  const problems = invalid ? [] : makerProblems(edit, s.account)
  const quoting = s.on || s.novig.on
  // What a one game buyer would be asked, on legs that multiply to 10c.
  const example = oneGameQuote([{ mid: 0.1, spreadC: 0 }], edit)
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
        {confirming && (
          <div className="small" style={{ marginTop: 8 }}>
            <p style={{ margin: 0 }}>Each fill can risk up to <b>${s.settings.maxFillUsd}</b>, all fills together <b>${s.settings.maxOpenUsd}</b>, one game <b>${s.settings.maxGameUsd}</b>. Each side is bid Kalshi's fee plus {s.settings.testMarginsC.length ? s.settings.testMarginsC.join(', ') : s.settings.marginC}c under fair.</p>
            <p style={{ margin: '4px 0 0' }}>{s.settings.oneGame ? <>One game parlays are <b>on</b>, with limits of their own on top of those: {oneGameWords(s.settings)}.</> : 'One game parlays are off.'}</p>
            {changed && <p className="bad" style={{ margin: '4px 0 0' }}>You have changes below that are not saved. It would start on the saved settings.</p>}
          </div>
        )}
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

      <div className="card" style={{ marginTop: 14 }}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <b style={{ fontSize: 16 }}>Novig {s.novig.on ? (s.novig.connected ? 'quoting live' : 'connecting…') : 'off'}</b>
            <div className="small muted">Novig's parlay requests, priced off Kalshi's books with the same rules, margin and caps (the caps count both venues). Novig charges makers no fee. We only ever hold the side against the requester's parlay. Novig gives 1 second to confirm a taken quote, and a new maker under 99% confirmed in a day is locked out for 5 minutes. Novig's smallest stake is $10, so a long shot parlay risks more than its stake. Production key only; off at every start.</div>
            {s.novig.problem && <div className="small bad">{s.novig.problem}</div>}
          </div>
          {s.novig.on
            ? <button className="btn danger" disabled={busy} onClick={() => void run(api.makerStopNovig)}>Turn off</button>
            : confirmingNovig
              ? <span className="row" style={{ gap: 8 }}>
                  <button className="btn danger" disabled={busy} onClick={() => { setConfirmingNovig(false); void run(api.makerStartNovig) }}>Yes, quote live</button>
                  <button className="btn ghost" onClick={() => setConfirmingNovig(false)}>Not yet</button>
                </span>
              : <button className="btn primary" disabled={busy} onClick={() => setConfirmingNovig(true)}>Turn on</button>}
        </div>
        <div className="small muted" style={{ marginTop: 8 }}>
          Requests seen {s.novig.counts.seen} · quoted {s.novig.counts.quoted} · taken {s.novig.counts.accepted} · confirmed {s.novig.counts.confirmed} · rejected at the last look {s.novig.counts.rejected} · filled {s.novig.counts.filled}
        </div>
      </div>

      <HunterCard />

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
            <thead><tr className="muted"><td>Kind</td><td>Fills</td><td>Games</td><td>Staked</td><td>Fees</td><td>Settled</td><td>Won</td><td>Profit</td></tr></thead>
            <tbody>
              {s.fillGroups.map((g) => (
                <tr key={g.kind}>
                  <td>{g.kind}</td><td>{g.n}</td><td>{g.games ?? '·'}</td><td>${g.costUsd.toFixed(2)}</td><td>${g.feeUsd.toFixed(2)}</td><td>{g.settled}</td><td>{g.won}</td>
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
        <b style={{ fontSize: 16 }}>Settings</b>
        <p className="small muted" style={{ margin: '4px 0 12px' }}>
          Every rule the maker follows is here and yours to change. {quoting ? 'It is on, so a save holds at once: quotes on the old settings are pulled or turned down if taken, and new requests are answered on the new ones.' : 'Nothing is quoted until you turn it on above.'}
        </p>

        <div style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
          {check('oneGame', 'One game parlays', true)}
          <p className="small muted" style={{ margin: '0 0 8px' }}>
            Sell parlays where every leg is on the same game, at a markup over the legs multiplied together. Kalshi only. These have price and limits of their own, apart from the other combos below.
          </p>
          {edit.oneGame && (
            <div style={{ marginLeft: 22 }}>
              <div className="row wrap small" style={{ marginBottom: 8 }}>
                <span style={{ width: 300 }}>Sports <Tip text="In a grade of about 2,500 Kalshi parlays from late December 2026, selling NFL one game parlays before kickoff came out ahead and NBA ones lost at most prices. One NFL week is a short record." /></span>
                <Chips<MakerSport> options={['NFL', 'NBA']} value={edit.oneGameSports} onChange={(v) => setEdit({ ...edit, oneGameSports: v })} />
              </div>
              <label className="small" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}><span style={{ width: 310 }}>When <Tip text="The same grade came out ahead before kickoff and about even or behind once the game was on, when prices move between the quote and the fill." /></span>
                <select value={edit.oneGameWhen} onChange={(e) => setEdit({ ...edit, oneGameWhen: e.target.value as OneGameWhen })} style={{ width: 'auto' }}>
                  {(['before', 'during', 'both'] as OneGameWhen[]).map((w) => <option key={w} value={w}>{WHEN_WORDS[w]}</option>)}
                </select>
              </label>
              {check('oneGameProps', 'Allow player props')}
              {num('oneGameMinLegs', 'Fewest legs', 'Parlays with fewer legs than this are not quoted.')}
              {num('oneGameMaxLegs', 'Most legs', 'Parlays with more legs than this are not quoted.')}
              {edit.oneGameMaxLegs < edit.oneGameMinLegs && <div className="note bad small" style={{ marginBottom: 8 }}>Most legs is under fewest legs.</div>}
              {num('oneGameMarkupPct', 'Markup, percent over the legs', 'What a buyer is asked over the legs multiplied together. Higher keeps more on each sale and sells less often. Kalshi\'s fee comes out of it.')}
              {num('oneGameMinC', 'Least over the legs, cents', 'On a long shot the percent is a fraction of a cent, so at least this much is added.', 0.1)}
              {!('skip' in example) && <p className="small muted" style={{ margin: '0 0 8px' }}>Example: legs that multiply to 10c are sold at {(100 - example.noBidC).toFixed(1)}c. On 100 contracts you risk ${example.noBidC.toFixed(2)} and keep ${(100 - example.noBidC - example.feeC).toFixed(2)} after the fee if any leg misses.</p>}
              {num('oneGameMaxFillUsd', 'Most one sale may risk, $', 'A quote covers the whole request, so a request that could cost more than this is not quoted. A lower limit reaches fewer requests.')}
              {num('oneGameMaxGameUsd', 'Most on one game, $', 'Every one game parlay on the same game together. They tend to win and lose together, so this is the limit that holds a bad game.')}
              {num('oneGameMaxOpenUsd', 'Most open in all, $', 'One game parlays held plus those quoted and not yet taken.')}
              <p className="small muted" style={{ margin: '0 0 8px' }}>You are risking close to a dollar a contract to keep a few cents, so one parlay that hits can cost more than several misses earn. Legs on one game also move together, and the markup is what covers that. Parlays where one leg can contain another, like two rungs of the same stat or two totals, are always turned down.</p>
              <button className="btn ghost" onClick={() => setEdit({ ...edit, ...ONE_GAME_TESTED })}>Fill in the tested settings</button>
            </div>
          )}
        </div>

        <div style={{ borderTop: '1px solid var(--line)', paddingTop: 12, marginTop: 12 }}>
          <div className="small" style={{ marginBottom: 6 }}><b>Other combos</b></div>
          {check('differentGames', 'Quote combos of 2 to 4 legs on different games')}
          {check('sameGamePairs', 'Quote same game pairs the feed has measured')}
          {check('bigParlays', 'Quote big parlays, every leg on a different game')}
          {edit.bigParlays && (
            <div style={{ marginLeft: 22 }}>
              {num('bigMinLegs', 'Fewest legs', 'Graded Kalshi parlays of 5 and 6 legs lost their sellers about 10c a contract; 7 and up came out about even or better.')}
              {num('bigMaxLegs', 'Most legs', 'Graded Kalshi parlays of 7 to 9 legs hit about half as often as buyers paid for, three nights running; 10 and up swung both ways.')}
              {edit.bigMaxLegs < edit.bigMinLegs && <div className="note bad small" style={{ marginBottom: 8 }}>Most legs is under fewest legs.</div>}
              {num('bigMarginPct', 'Margin, percent of fair', 'A big parlay is bid this share of fair under it, or the margin below if that is more. On a 4c parlay, 25% asks a buyer about 5c.')}
              <p className="small muted" style={{ margin: '0 0 10px' }}>A filled big parlay usually leaves you holding its NO: nearly a dollar a contract at risk to keep a few cents, and one hit loses most of the fill.</p>
            </div>
          )}
          {check('props', 'Allow player props in these combos')}
          <p className="small muted" style={{ margin: '0 0 10px' }}>Off to start: across 2,337 graded combo trades, buyers of combos with a prop beat the sellers by about 11c a contract.</p>
          {num('minLegs', 'Fewest legs', 'Combos with fewer legs are not quoted. At 3, same game pairs are never quoted.')}
          {num('marginC', 'Margin kept after the fee, cents a contract', 'What a fill keeps after Kalshi\'s maker fee, at fair by both Kalshi\'s prices and LazyEdge\'s own chance.', 0.5)}
          {num('extraPerLegC', 'Extra margin for each leg past two, cents', 'Added to the margin for a three leg combo, twice for a four leg one. Bigger combos trade far less often, so they may carry a wider margin.', 0.5)}
          <p className="small muted" style={{ margin: '0 0 10px' }}>
            Two legs keep {marginFor(edit, 2)}c, three {marginFor(edit, 3)}c, four {marginFor(edit, 4)}c. Kalshi's fee comes off first: about {makerFeeC(50).toFixed(2)}c a contract at a 50c price and {makerFeeC(20).toFixed(2)}c at 20c or 80c.
          </p>
          <label className="small" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}><span style={{ width: 310 }}>Price test, margins after the fee <Tip text="Each request is bid at one of these, picked at random, instead of the margin above, so the screen can show how often each price is taken. Up to six, comma separated, as low as -1 (paying up to 1c a contract for a fill). Leave empty to use the one margin." /></span>
            <input type="text" value={testText} placeholder="e.g. -0.4, -0.2, 0, 0.2" onChange={(e) => setTestText(e.target.value)} style={{ width: 200 }} />
          </label>
          {readTestMargins(testText).length > 0 && <div className="note bad small" style={{ marginBottom: 8 }}>The price test is set, so the {edit.marginC}c margin above is not used. Clear the test to use it.</div>}
          {num('disagreeC', 'Most our own chance may differ from Kalshi\'s, cents', 'Where the board prices a leg, LazyEdge\'s chance is used beside Kalshi\'s. Each side is valued at whichever says it is worth less, and a request this far apart or more is turned down. Graded trades that far apart lost sellers about 17c.', 0.5)}
          {num('maxFillUsd', 'Most one fill may risk, $', 'A request whose full size could cost more than this is not quoted. A quote covers the whole request.')}
          {num('maxGameUsd', 'Most on one game, $', 'Fills and quotes touching one game together.')}
          {num('maxOpenUsd', 'Most open in all, $', 'Fills held plus every quote still out.')}
        </div>

        <div style={{ borderTop: '1px solid var(--line)', paddingTop: 12, marginTop: 12 }}>
          <div className="small" style={{ marginBottom: 6 }}><b>Who you sell to</b></div>
          {check('skipHidden', 'Skip buyers who hide their ID')}
          {check('skipSharps', 'Skip buyers on your sharps list')}
          {num('repeatLimit', 'Most times one buyer may ask for the same parlay in a day', 'Past this the buyer gets no more quotes on that parlay today. Set 0 for no limit. Ordinary buyers ask for a popular parlay about 4 times.')}
          <p className="small muted" style={{ margin: '0 0 10px' }}>Kalshi shows each buyer as a code, never a name. Novig does not say who is asking, so these hold on Kalshi only. The lists are under Buyers, below.</p>
        </div>

        <div style={{ borderTop: '1px solid var(--line)', paddingTop: 12, marginTop: 12 }}>
          <div className="small" style={{ marginBottom: 6 }}><b>Every quote</b></div>
          {num('maxSpreadC', 'Widest gap between a leg\'s bid and ask, cents', 'Each leg is priced halfway between Kalshi\'s bid and ask. A wide gap makes that a guess.')}
          {num('maxQuotes', 'Most quotes out at once', 'Each quote lives 30 seconds. More quotes answer more requests, and each one counts against the most open.')}
          <p className="small muted" style={{ margin: '0 0 10px' }}>A quote is pulled when a leg moves more than {MAKER_MAX_MOVE_C}c. Your account's own open limit, daily stop and kill switch hold over all of this.</p>
        </div>

        {problems.map((p) => <div key={p} className="note bad small" style={{ marginBottom: 8 }}>{p}</div>)}
        <div className="row wrap">
          <button className="btn primary" disabled={busy || invalid || !changed} onClick={() => void run(() => api.makerSave(now))}>Save settings</button>
          {changed && <button className="btn ghost" disabled={busy} onClick={() => { setEdit(s.settings); setTestText(s.settings.testMarginsC.join(', ')) }}>Undo changes</button>}
          <button className="btn ghost" disabled={busy} onClick={() => { setEdit(MAKER_DEFAULTS); setTestText('') }}>Fill in the starting settings</button>
          <span className="small muted">{invalid ? 'Fix the numbers marked in red to save.' : changed ? 'Not saved yet.' : 'Saved.'}</span>
        </div>
        {error && <div className="note bad small" style={{ marginTop: 8 }}>{error}</div>}
      </div>

      {s.buyers && <Buyers b={s.buyers} s={s.settings} busy={busy} mark={(id, how) => void run(() => api.makerMarkBuyer(id, how), true)} />}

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

// Who has been asking: the sharps the app found, today's repeat askers, and the
// buyers blocked by hand, each with a button to change it.
function Buyers({ b, s, busy, mark }: { b: BuyersView; s: MakerSettings; busy: boolean; mark: (id: string, how: 'block' | 'allow' | 'rules') => void }) {
  const button = (id: string, how: 'block' | 'allow' | 'rules', label: string) => <button className="btn ghost small" disabled={busy} onClick={() => mark(id, how)}>{label}</button>
  return (
    <div className="card" style={{ marginTop: 14 }}>
      <b style={{ fontSize: 16 }}>Buyers</b>
      <p className="small muted" style={{ margin: '4px 0 10px' }}>
        {b.asked.toLocaleString()} requests since the app opened today, {b.hidden.toLocaleString()} from buyers who hide their ID{s.skipHidden ? ', who are never quoted' : ', who are quoted like any other'}. This list stays on this computer.
      </p>
      {b.problem && <div className="note bad small" style={{ marginBottom: 8 }}>{b.problem}</div>}

      <div className="small"><b>Sharps</b> {b.sharps.length > 0 && !s.skipSharps && <span className="bad">The setting to skip them is off, so they are quoted.</span>}</div>
      <p className="small muted" style={{ margin: '2px 0 6px' }}>
        Buyers ahead of Kalshi's prices on at least {SHARP.parlays} parlays over {SHARP.nights} nights, and on most of those nights. It grades what they asked for, since Kalshi does not say what they bought. Treat it as a caution: when we tested it, buyers ahead one week were not reliably ahead the next.
      </p>
      {!b.sharps.length && <p className="small muted">{b.days ? `None found in ${b.days} ${b.days === 1 ? 'day' : 'days'} of requests.` : 'No days graded yet. The first is graded within a few minutes of opening the app, from requests it saved on earlier days.'}</p>}
      {b.sharps.length > 0 && (
        <table className="small" style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 10 }}>
          <thead><tr className="muted"><td>Buyer</td><td>Parlays</td><td>Nights ahead</td><td>Over the price</td><td /></tr></thead>
          <tbody>
            {b.sharps.map((r) => (
              <tr key={r.id}>
                <td className="mono">{shortBuyer(r.id)}</td><td>{r.parlays}</td><td>{r.ahead} of {r.nights}</td><td>{r.overC.toFixed(1)}c</td>
                <td>{b.blocked.includes(r.id) ? 'Blocked by you' : r.allowed ? <>Allowed {button(r.id, 'rules', 'Skip again')}</> : button(r.id, 'allow', 'Sell to them anyway')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="small"><b>Same parlay, over and over today</b></div>
      <p className="small muted" style={{ margin: '2px 0 6px' }}>{s.repeatLimit > 0 ? `${b.overLimit.toLocaleString()} past your limit of ${s.repeatLimit}, and skipped on that parlay.` : 'You have no limit set, so all of them are quoted.'} Blocking a buyer here stops every quote to them.</p>
      {!b.repeats.length && <p className="small muted">Nobody has asked for the same parlay 5 times yet.</p>}
      {b.repeats.map((r, i) => (
        <div key={i} className="row small" style={{ justifyContent: 'space-between', padding: '3px 0', gap: 10 }}>
          <span><span className="mono">{shortBuyer(r.id)}</span> asked {r.asks} times <span className="muted">{r.legs.slice(0, 140)}</span></span>
          {r.blocked ? <span className="muted">Blocked</span> : button(r.id, 'block', 'Block')}
        </div>
      ))}

      {b.blocked.length > 0 && <div className="small" style={{ marginTop: 10 }}><b>Blocked by you</b></div>}
      {b.blocked.map((id) => <div key={id} className="row small" style={{ justifyContent: 'space-between', padding: '3px 0' }}><span className="mono">{shortBuyer(id)}</span>{button(id, 'rules', 'Unblock')}</div>)}
    </div>
  )
}
