import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { PRINT_WINDOW_S, summarize } from '@shared/accuracy'
import { applyFix, fixText, undoFix, type Fix } from '@shared/fixes'
import { analyze, MIN_GAMES, MIN_SETTLED, settled, type Segment } from '@shared/results'
import { botRisk, botRiskLines } from '@shared/risk'
import type { BotSettings } from '@shared/schema'
import { diffSettings } from '@shared/share'
import { ago, api, usd, type AccuracyState, type Ticket } from '../api'
import { Segments, Tip } from '../ui'

type Venue = 'all' | 'paper' | 'live'

const VERDICT: Record<Segment['verdict'], { text: string; cls: string }> = {
  winning: { text: 'Winning', cls: 'good' },
  losing: { text: 'Losing', cls: 'bad' },
  even: { text: 'Could be luck', cls: 'muted' },
  too_early: { text: 'Too early', cls: 'muted' }
}

const pct = (p: number): string => `${(p * 100).toFixed(1)}%`
const cents = (c: number): string => `${c >= 0 ? '+' : '−'}${Math.abs(c).toFixed(1)}c`

// Risk and reward (the owner, 2026-11-21): how the money was really made or lost.
// Win rate against what the prices needed, what our chances said against what
// happened, average win against average loss, and long shots against
// favorites, since chasing the edge mostly buys long shots.
function RiskReward({ tickets, who }: { tickets: Ticket[]; who: string }) {
  const r = useMemo(() => botRisk(tickets), [tickets])
  if (!r) return null
  return (
    <div className="card" style={{ marginTop: 14 }}>
      <h2>Risk and reward, {who}<Tip text="Every trade, by what it risked and what it paid. A long shot under 35c wins rarely and pays a lot; a favorite over 65c wins often and loses a lot when it loses. Both only pay if the chance was honest, so this sets what our chances said against what really happened." /></h2>
      <ul className="small" style={{ margin: '4px 0 10px', paddingLeft: 18 }}>{botRiskLines(r).map((l) => <li key={l}>{l}</li>)}</ul>
      <table className="small">
        <thead><tr><th>Kind of play</th><th>Trades</th><th>Won</th><th>Profit</th><th>A contract</th></tr></thead>
        <tbody>
          {(['long shot', 'coin flip', 'favorite'] as const).map((s) => {
            const x = r.byShape[s]
            return (
              <tr key={s}>
                <td>{s === 'long shot' ? 'Long shot, under 35c' : s === 'coin flip' ? 'Coin flip, 35c to 65c' : 'Favorite, over 65c'}</td>
                <td>{x.trades}</td>
                <td>{x.trades ? `${x.won} (${Math.round((x.won / x.trades) * 100)}%)` : '—'}</td>
                <td className={x.pnlUsd < 0 ? 'bad' : x.pnlUsd > 0 ? 'good' : ''}>{x.trades ? usd(x.pnlUsd) : '—'}</td>
                <td>{x.trades ? cents(x.centsPerContract) : '—'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function Results() {
  const [days, setDays] = useState(30)
  const [venue, setVenue] = useState<Venue>('all')
  const [bot, setBot] = useState('all')
  const [fills, setFills] = useState<'all' | 'proven'>('all')
  const [tickets, setTickets] = useState<Ticket[]>([])
  // Reading 30 days of trades takes a few seconds; until then the page says so
  // rather than "nothing has settled".
  const [loaded, setLoaded] = useState(false)
  const [acc, setAcc] = useState<AccuracyState | null>(null)
  const [allBots, setAllBots] = useState<BotSettings[]>([])
  const [fixing, setFixing] = useState<string | null>(null)
  const reloadBots = (): void => { void api.bots().then(setAllBots) }
  useEffect(reloadBots, [])

  useEffect(() => {
    setLoaded(false)
    void api.tickets(days).then((t) => { setTickets(t); setLoaded(true) })
    return window.lazyedge.on('ticket', () => void api.tickets(days).then(setTickets))
  }, [days])
  useEffect(() => { void api.accuracy().then(setAcc) }, [tickets])

  // Every bot with trades in the window, once under Live and once under Paper
  // as its trades were, A to Z; the list follows the Live or Paper choice.
  const botList = useMemo(() => {
    const m = new Map<string, { id: string; name: string; mode: 'live' | 'paper' }>()
    for (const t of tickets) {
      const mode = t.venue === 'paper' ? 'paper' : 'live'
      m.set(`${mode}|${t.botId}`, { id: t.botId, name: t.botName, mode })
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [tickets])
  const shownBot = botList.some((b) => b.id === bot && (venue === 'all' || b.mode === venue)) ? bot : 'all'
  const base = tickets.filter((t) =>
    (venue === 'all' || (venue === 'paper') === (t.venue === 'paper')) && (shownBot === 'all' || t.botId === shownBot))
  // Proven: a live fill, or a paper fill the accuracy check backed with a real
  // trade or a recorded book.
  const proven = (t: Ticket): boolean => t.venue !== 'paper' || ['confirmed', 'book_only'].includes(acc?.entries[t.id]?.fill?.verdict ?? '')
  const scoped = fills === 'proven' ? base.filter(proven) : base
  const { overall, dimensions, recommendations } = useMemo(() => analyze(scoped), [scoped])
  const open = scoped.filter((t) => t.pnlUsd === null && t.filledContracts > 0).length
  const n = settled(scoped).length
  const tooEarly = overall.n < MIN_SETTLED
    ? `${MIN_SETTLED - overall.n} more settled trades before any call`
    : `${MIN_GAMES - overall.games} more games before any call; trades on one game win and lose together`

  return (
    <>
      <h1>Results</h1>
      <p className="lede">Your settled trades, broken down. A pattern is only called winning or losing once it is unlikely to be luck.</p>

      {/* One row (the owner, 2026-12-03: "clean and simple"): Live or Paper first,
          then the window, then one bot from a list grouped the same way. */}
      <div className="filters">
        <Segments options={['Live', 'Paper', 'All'] as const} value={venue === 'live' ? 'Live' : venue === 'paper' ? 'Paper' : 'All'} onChange={(v) => setVenue(v === 'Live' ? 'live' : v === 'Paper' ? 'paper' : 'all')} />
        <Segments options={['7 days', '30 days', '90 days', '1 year'] as const} value={days === 365 ? '1 year' : `${days} days` as '7 days'} onChange={(v) => setDays(v === '1 year' ? 365 : Number(v.split(' ')[0]))} />
        <select value={shownBot} onChange={(e) => setBot(e.target.value)} aria-label="Bot" style={{ minWidth: 200 }}>
          <option value="all">{venue === 'live' ? 'All live bots' : venue === 'paper' ? 'All paper bots' : 'All bots'}</option>
          {(['live', 'paper'] as const).filter((m) => venue === 'all' || venue === m).map((m) => {
            const group = botList.filter((b) => b.mode === m)
            return group.length ? <optgroup key={m} label={m === 'live' ? 'Live' : 'Paper'}>{group.map((b) => <option key={`${m}|${b.id}`} value={b.id}>{b.name}</option>)}</optgroup> : null
          })}
        </select>
        {venue !== 'live' && (
          <label className="small muted row" style={{ gap: 6 }}>
            <input type="checkbox" checked={fills === 'proven'} onChange={(e) => setFills(e.target.checked ? 'proven' : 'all')} />
            Proven fills only<Tip text="Leaves out paper fills the accuracy check could not back with a real Kalshi trade or a recorded order book, and fills that came in better than every real trade nearby." />
          </label>
        )}
      </div>

      <div className="grid cols-4">
        <div className="card">
          <h2>Settled</h2>
          <div className="stat">{overall.n}</div>
          <div className="stat-label">{overall.won} won · {overall.lost} lost · from {overall.games} games · {open} still open</div>
        </div>
        <div className="card">
          <h2>Win rate<Tip text="How often a trade paid out, against the win rate you needed to break even. Breakeven is the average price paid a trade plus Kalshi's fee: buying at 40c needs a little over 40%. Both count each trade once. Every trade is the same dollar amount, so cheap plays buy more contracts, and profit can sit above or below what the win rate alone suggests." /></h2>
          <div className="stat">{n ? pct(overall.winRate) : '—'}</div>
          <div className="stat-label">breakeven {n ? pct(overall.breakeven) : '—'} after fees</div>
        </div>
        <div className="card">
          <h2>Profit</h2>
          <div className={`stat ${overall.pnlUsd < 0 ? 'bad' : overall.pnlUsd > 0 ? 'good' : ''}`}>{usd(overall.pnlUsd)}</div>
          <div className="stat-label">{n ? `${cents(overall.pnlPerContractC)} a contract · ${pct(overall.roi)} on cost` : 'nothing settled yet'}</div>
        </div>
        <div className="card">
          <h2>Verdict</h2>
          <div className={`stat ${VERDICT[overall.verdict].cls}`} style={{ fontSize: 18 }}>{VERDICT[overall.verdict].text}</div>
          <div className="stat-label">{overall.verdict === 'too_early' ? tooEarly : `${overall.z >= 0 ? '+' : ''}${overall.z.toFixed(1)} standard errors from breakeven`}</div>
        </div>
      </div>

      <RiskReward tickets={scoped} who={shownBot === 'all' ? (venue === 'live' ? 'All live bots' : venue === 'paper' ? 'All paper bots' : 'All bots') : botList.find((b) => b.id === shownBot)?.name ?? 'This bot'} />

      <Accuracy tickets={base} acc={acc} setAcc={setAcc} />

      <div className="card" style={{ marginTop: 14 }}>
        <h2>Recommendations</h2>
        {recommendations.length ? (
          <>
            {recommendations.map((r, i) => {
              const key = `${r.dimension}:${r.segment}`
              return (
                <div key={i}>
                  <div className="help-term" style={{ gridTemplateColumns: '110px 1fr auto' }}>
                    <span className={`pill ${r.kind === 'cut' ? 'live' : r.kind === 'keep' ? 'keep' : ''}`}>
                      {r.kind === 'cut' ? 'Cut' : 'Keep'} · {r.strength}
                    </span>
                    <span>{r.text}</span>
                    {r.fix ? <button className="btn" onClick={() => setFixing(fixing === key ? null : key)}>{fixing === key ? 'Close' : 'Fix this'}</button> : <span />}
                  </div>
                  {r.fix && fixing === key && <ApplyFix fix={r.fix} traded={r.botIds} bots={allBots} onDone={reloadBots} />}
                </div>
              )
            })}
            <p className="small muted" style={{ marginBottom: 0 }}>These describe your own past trades, not what will happen next. Strong means the record is two or more standard errors from breakeven; leaning means one. Fix this shows each bot's exact change before anything is saved; a fix only ever narrows what a bot trades, and every change is written to the ledger and can be undone.</p>
          </>
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            {overall.verdict === 'too_early'
              ? `No recommendations yet. Each part of your results needs ${MIN_SETTLED} settled trades from at least ${MIN_GAMES} separate games before it is judged, so a lucky or unlucky night is not mistaken for a pattern. You have ${n} settled from ${overall.games} games in this window.`
              : 'Nothing in your results is far enough from breakeven to call yet. Everything below is within what luck alone would produce.'}
          </p>
        )}
      </div>

      <div className="grid dims" style={{ marginTop: 14 }}>
        {dimensions.filter((d) => d.rows.length).map((d) => (
          <div key={d.id} className="card">
            <h2>{d.title}{d.setting && <span className="muted"> · setting: {d.setting}</span>}</h2>
            <table className="tight">
              <thead><tr><th></th><th className="num">Record</th><th className="num">Games</th><th className="num">Win</th><th className="num">Even at</th><th className="num">Per contract</th><th className="num">Profit</th><th></th></tr></thead>
              <tbody>
                {d.rows.map((r) => (
                  <tr key={r.key}>
                    <td>{r.key}</td>
                    <td className="num">{r.won}–{r.lost}</td>
                    <td className="num muted">{r.games}</td>
                    <td className="num">{pct(r.winRate)}</td>
                    <td className="num muted">{pct(r.breakeven)}</td>
                    <td className={`num ${r.pnlPerContractC < 0 ? 'bad' : 'good'}`}>{cents(r.pnlPerContractC)}</td>
                    <td className={`num ${r.pnlUsd < 0 ? 'bad' : 'good'}`}>{usd(r.pnlUsd)}</td>
                    <td className={`small ${VERDICT[r.verdict].cls}`}>{VERDICT[r.verdict].text}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
      {!loaded && <p className="muted">Reading your trades…</p>}
      {loaded && !n && <p className="muted">Nothing has settled in this window yet. Results appear here as games finish and the venue settles each market.</p>}
    </>
  )
}

const show = (v: unknown): string => v === null || v === undefined ? 'none' : Array.isArray(v) ? v.join(', ') : String(v)

// The fix, bot by bot: what each one would change, ticked by default for the
// bots that made the trades. Nothing is saved until Apply.
function ApplyFix({ fix, traded, bots, onDone }: { fix: Fix; traded: string[]; bots: BotSettings[]; onDone: () => void }) {
  const [others, setOthers] = useState(false)
  const [off, setOff] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<{ changed: string[]; skipped: { name: string; why: string }[]; before: BotSettings[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [undone, setUndone] = useState<string | null>(null)

  const rows = bots
    .filter((b) => others || traded.includes(b.id))
    .map((b) => ({ bot: b, ...applyFix(b, fix) }))
  const ready = rows.filter((r) => r.next && !off.has(r.bot.id))
  const otherCount = bots.filter((b) => !traded.includes(b.id) && applyFix(b, fix).next).length

  const apply = async (): Promise<void> => {
    setBusy(true); setError(null)
    try { setUndone(null); setDone(await api.applyFix(fix, ready.map((r) => r.bot.id))); onDone() } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  const undo = async (): Promise<void> => {
    if (!done) return
    setBusy(true); setError(null)
    try {
      // Only the fields the fix moved go back; a bot switched off since stays off.
      const now = await api.bots()
      const kept: string[] = []
      for (const b of done.before) {
        const cur = now.find((x) => x.id === b.id)
        const back = cur && undoFix(b, cur, fix)
        if (back) await api.saveBot(back)
        else kept.push(b.name)
      }
      setUndone(kept.length
        ? `Undone, except ${kept.join(', ')}: changed again since, so left as it is now.`
        : 'Undone.')
      setDone(null); onDone()
    } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="card" style={{ margin: '6px 0 12px 110px', padding: 12 }}>
      <div style={{ fontWeight: 600, marginBottom: 8 }}>{fixText(fix)}</div>
      {done ? (
        <>
          <div className="small good">{done.changed.length ? `Saved to ${done.changed.join(', ')}.` : 'Nothing changed.'}</div>
          {done.skipped.map((s) => <div key={s.name} className="small muted">{s.name}: not changed, {s.why}.</div>)}
          {done.before.length > 0 && <button className="btn" style={{ marginTop: 8 }} disabled={busy} onClick={() => void undo()}>{busy ? 'Undoing…' : 'Undo'}</button>}
        </>
      ) : (
        <>
          {rows.length === 0 && <div className="small muted">None of the bots that made these trades still exist.</div>}
          {rows.map(({ bot, next, why }) => (
            <div key={bot.id} className="small" style={{ marginBottom: 6 }}>
              {next ? (
                <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', cursor: 'pointer' }}>
                  <input type="checkbox" checked={!off.has(bot.id)} onChange={(e) => setOff((s) => { const n = new Set(s); if (e.target.checked) n.delete(bot.id); else n.add(bot.id); return n })} />
                  <span>
                    <b>{bot.name}</b> <span className="muted">{bot.mode}{bot.enabled ? ', on' : ', off'}{traded.includes(bot.id) ? '' : ', did not make these trades'}</span>
                    {diffSettings(bot, next).map((c) => <div key={c.field} className="muted">{c.field}: {show(c.from)} → {show(c.to)}</div>)}
                  </span>
                </label>
              ) : (
                <span className="muted"><b>{bot.name}</b>: no change, {why}.</span>
              )}
            </div>
          ))}
          {otherCount > 0 && (
            <label className="small" style={{ display: 'flex', gap: 8, marginTop: 6, cursor: 'pointer' }}>
              <input type="checkbox" checked={others} onChange={(e) => setOthers(e.target.checked)} />
              Also show the {otherCount} other {otherCount === 1 ? 'bot' : 'bots'} this would change
            </label>
          )}
          <button className="btn primary" style={{ marginTop: 10 }} disabled={busy || !ready.length} onClick={() => void apply()}>
            {busy ? 'Saving…' : `Apply to ${ready.length} ${ready.length === 1 ? 'bot' : 'bots'}`}
          </button>
        </>
      )}
      {undone && !done && <div className="small muted" style={{ marginTop: 6 }}>{undone}</div>}
      {error && <div className="small bad" style={{ marginTop: 6 }}>{error}</div>}
    </div>
  )
}

// Checked against Kalshi's public record by a background loop in the main
// process, separate from the code that placed and settled the trades.
function Accuracy({ tickets, acc, setAcc }: { tickets: Ticket[]; acc: AccuracyState | null; setAcc: (a: AccuracyState) => void }) {
  const [busy, setBusy] = useState(false)
  const s = acc ? summarize(tickets, acc.entries) : null
  if (!s || (!s.paperFills && !s.settled)) return null
  const row = (n: number, text: string, cls = ''): ReactNode => n ? <div className={`small ${cls}`}><b>{n}</b> {text}</div> : null
  const run = async (): Promise<void> => {
    setBusy(true)
    try { setAcc(await api.runAccuracy()) } finally { setBusy(false) }
  }

  return (
    <div className="card" style={{ marginTop: 14 }}>
      <h2>
        Is the record accurate?
        <Tip text={`Every trade is checked against Kalshi's own public record, by a separate check from the code that placed it. Settlements are compared with the market's official result. Paper fills are compared with the real trades on that market within ${PRINT_WINDOW_S / 60} minutes either side.`} />
        <span className="muted small"> · checked {ago(acc?.lastRunAt ?? null)}</span>
      </h2>
      <div className="grid cols-2">
        <div>
          <div className="stat-label" style={{ marginBottom: 6 }}>Settlements</div>
          <div className={`small ${s.settleMismatch ? 'bad' : 'good'}`}>
            <b>{s.settleChecked}</b> of {s.settled} settled trades match Kalshi's official result to the cent{s.settleMismatch ? `; ${s.settleMismatch} do not` : ''}
          </div>
          {row(s.stuckOpen, 'settled at Kalshi but still open here', 'bad')}
          {row(s.settled - s.settleChecked, 'not checked yet', 'muted')}
        </div>
        <div>
          <div className="stat-label" style={{ marginBottom: 6 }}>Paper fills ({s.paperFills})</div>
          {row(s.confirmed, 'backed by a real Kalshi trade at that price or better', 'good')}
          {row(s.bookOnly, 'filled from the live order book, with no other trade nearby to compare')}
          {row(s.unverified, 'placed before the app recorded the order book, so they cannot be proven', 'muted')}
          {row(s.betterThanMarket, 'better than every real trade nearby, so they flatter your results', 'bad')}
          {row(s.pendingFill, 'waiting to be checked', 'muted')}
        </div>
      </div>
      {s.issues.length > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary className="small bad">{s.issues.length} trades to look at</summary>
          {s.issues.slice(0, 25).map((i) => <div key={i.id + i.problem} className="small" style={{ marginTop: 4 }}>{i.title}: <span className="muted">{i.problem}</span></div>)}
        </details>
      )}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 12 }}>
        <button className="btn" disabled={busy || acc?.running} onClick={() => void run()}>{busy || acc?.running ? 'Checking…' : 'Check now'}</button>
        <span className="small muted">Runs on its own every 10 minutes while the engine is on. The final test is a small live bot beside your paper bot, so real fills can be compared with paper fills.</span>
      </div>
    </div>
  )
}
