import { useEffect, useState } from 'react'
import { tradingDay } from '@shared/day'
import { heldNote } from '@shared/limits'
import type { AccountSettings, BotSettings } from '@shared/schema'
import type { OpenTrade } from '@shared/opentrades'
import { liveProblem, type NovigReading } from '@shared/venues'
import { ago, api, usd, type EngineState, type Ticket } from '../api'
import { Tip } from '../ui'

export function Dashboard({ engine, onSendDay }: { engine: EngineState | null; onSendDay: () => void }) {
  const [tickets, setTickets] = useState<Ticket[]>([])
  const [account, setAccount] = useState<AccountSettings | null>(null)
  const [bots, setBots] = useState<BotSettings[]>([])
  useEffect(() => {
    // Two days, so a trading day that started before yesterday's 4 AM is whole.
    void api.tickets(2).then(setTickets)
    return window.lazyedge.on('ticket', () => void api.tickets(2).then(setTickets))
  }, [])
  // The notes quote the settings, so they follow any change made elsewhere.
  useEffect(() => {
    void api.account().then(setAccount)
    void api.bots().then(setBots)
  }, [engine?.lastCycleAt, engine?.limits.capUsd])

  const day = tradingDay()
  const todays = tickets.filter((t) => tradingDay(t.createdAt) === day)
  const pnl = (venue: (v: string) => boolean): number => todays.filter((t) => venue(t.venue)).reduce((s, t) => s + (t.pnlUsd ?? 0), 0)
  const open = tickets.filter((t) => t.pnlUsd === null && ['resting', 'filled', 'partial'].includes(t.status))

  return (
    <>
      <h1>Dashboard</h1>
      <p className="lede">What every bot did and why. A skip names the gate that stopped it, so a quiet night always has a reason you can read.</p>
      {account && engine && bots.map((b) => {
        const why = liveProblem(b, account, engine.venues)
        return why ? <div key={b.id} className="note bad" style={{ marginBottom: 10 }}><strong>{b.name} is live but cannot trade.</strong> {why}</div> : null
      })}

      <div className="grid cols-4">
        {/* Polymarket shows only once it has a key, so the row stays one line. */}
        {(['paper', 'kalshi', 'polymarket'] as const).filter((v) => v !== 'polymarket' || engine?.venues[v]?.configured).map((v) => {
          // The headline is the account's total value; the line under it splits
          // that into spendable cash and money sitting in open trades.
          const s = engine?.venues[v]
          const inTrades = s?.equityUsd != null && s.balanceUsd != null ? s.equityUsd - s.balanceUsd : null
          return (
            <div className="card" key={v}>
              <h2>{v === 'paper' ? 'Paper (practice money)' : `${v} (real money)`}</h2>
              <div className="stat">{s?.configured === false ? <span className="muted small">not connected</span> : usd(s?.equityUsd)}</div>
              {s?.configured !== false && s?.equityUsd != null && (
                <div className="stat-label has-tip" data-tip={v === 'paper'
                  ? 'Total is cash plus what your open paper trades cost. Open trades count at cost until they settle.'
                  : `Total is cash plus your open ${v} positions at their current value, as ${v} reports it.`}>
                  total · cash {usd(s?.balanceUsd)} · in open trades {usd(inTrades)}
                </div>
              )}
            </div>
          )
        })}
        {engine?.novig && <NovigCard n={engine.novig} />}
        <div className="card">
          <h2>Today's profit</h2>
          <div className={`stat ${pnl((v) => v !== 'paper') < 0 ? 'bad' : ''}`}>{usd(pnl((v) => v !== 'paper'))}</div>
          <div className="stat-label has-tip" data-tip="The trading day runs from 4 AM to 4 AM your time, so a late game counts with the night it started.">real money, settled since 4 AM · paper {usd(pnl((v) => v === 'paper'))} · {open.length} trades still open</div>
          {engine?.profitLock && <LockLine lock={engine.profitLock} account={account} />}
          <button className="btn" style={{ marginTop: 10 }} onClick={onSendDay} title="Send a day of trades to the Lazy Edge team so they can look at it with you and suggest changes to your bots.">Send a day to the team</button>
        </div>
      </div>

      {engine && account && <InPlay limits={engine.limits} account={account} bots={bots} />}

      <OpenTrades cycleAt={engine?.lastCycleAt ?? null} />

      <div className="card" style={{ marginTop: 14 }}>
        <h2>Decisions<span className="muted small">· {engine?.signals ?? 0} signals last cycle · {ago(engine?.lastCycleAt ?? null)}</span></h2>
        {!engine?.recent.length ? (
          <p className="muted">Nothing yet. Create a bot, switch it on, and start the engine.</p>
        ) : (
          <table>
            <thead><tr><th>When</th><th>Bot</th><th>Signal</th><th>Outcome</th><th>Detail</th></tr></thead>
            <tbody>
              {engine.recent.slice(0, 80).map((r, i) => (
                <tr key={i}>
                  <td className="mono small muted">{new Date(r.at).toLocaleTimeString()}</td>
                  <td>{r.botName}</td>
                  <td>{r.title}</td>
                  <td className={`mono small ${r.outcome.startsWith('skip') || r.outcome === 'cancelled' ? 'muted' : r.outcome === 'rejected' || r.outcome.endsWith('error') || r.outcome.endsWith('failed') ? 'bad' : 'good'}`}>{r.outcome}</td>
                  <td className="small muted">{r.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  )
}

// How much real money is open against the account limit, and every play a
// limit held back today with the setting that did it.
function InPlay({ limits: l, account, bots }: { limits: EngineState['limits']; account: AccountSettings; bots: BotSettings[] }) {
  const share = l.capUsd > 0 ? Math.min(l.openLiveUsd / l.capUsd, 1) : 1
  const live = l.liveBots > 0 || l.openLiveUsd > 0
  return (
    <div className="card" style={{ marginTop: 14 }}>
      <h2>Money in play<Tip text="Real money in open trades across every live bot, against the Maximum open exposure on the Account screen. That limit, not the number of trades, is what caps how much is in play. Trades free their money when they settle." /></h2>
      {live ? (
        <>
          <div className={`meter ${share >= 0.9 ? 'full' : ''}`}><div style={{ width: `${share * 100}%` }} /></div>
          <div className="stat-label">
            {usd(l.openLiveUsd)} of {usd(l.capUsd)} open across live bots · {usd(Math.max(l.capUsd - l.openLiveUsd, 0))} free
          </div>
        </>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>No live bot is switched on. Paper bots trade practice money, so the account limit does not apply to them.</p>
      )}
      {l.held.length > 0 ? (
        <div className="grid" style={{ marginTop: 12, gap: 8 }}>
          {l.held.map((h) => (
            <div key={`${h.botId}|${h.gate}`} className="note warn small">{heldNote(h, account, bots.find((b) => b.id === h.botId))}</div>
          ))}
        </div>
      ) : (
        <p className="small muted" style={{ margin: '10px 0 0' }}>No limit has held a play back today.</p>
      )}
    </div>
  )
}

// Novig beside the other accounts. Read only until bots trade there.
function NovigCard({ n }: { n: NovigReading }) {
  return (
    <div className="card">
      <h2>{n.environment === 'production' ? 'Novig (real money)' : 'Novig paper (play money)'}</h2>
      {!n.configured ? (
        <>
          <div className="stat"><span className="muted small">not connected</span></div>
          <div className="stat-label">Add a Novig key on Settings, Keys.</div>
        </>
      ) : n.error ? (
        <div className="small bad" style={{ marginTop: 6 }}>{n.error}</div>
      ) : n.at === null ? (
        <div className="stat"><span className="muted small">reading…</span></div>
      ) : (
        <>
          <div className="stat">{usd(n.balanceUsd)}</div>
          <div className="stat-label has-tip" data-tip="Live bots with Novig ticked under Venues trade the money in the bots' subaccount, up to the Novig cap on the Account screen, and hold each position to settlement.">
            {n.kind === 'management' ? `in ${n.subaccounts} subaccount${n.subaccounts === 1 ? '' : 's'}` : 'cash'} · bots trade only with Novig ticked
          </div>
        </>
      )}
    </div>
  )
}

// Every open trade with money in it, from the venue's own record, so a trade
// placed from another computer shows too. Asked again after each cycle; the
// engine keeps the answer 15 seconds.
function OpenTrades({ cycleAt }: { cycleAt: number | null }) {
  const [data, setData] = useState<{ trades: OpenTrade[]; error: string | null } | null>(null)
  useEffect(() => {
    void api.openTrades().then(setData).catch((err) => setData({ trades: [], error: (err as Error).message }))
  }, [cycleAt])
  useEffect(() => window.lazyedge.on('ticket', () => void api.openTrades().then(setData).catch(() => {})), [])
  const real = data?.trades.filter((t) => t.venue !== 'paper') ?? []
  const paper = data?.trades.filter((t) => t.venue === 'paper') ?? []
  const [show, setShow] = useState<'live' | 'paper'>('live')
  const [all, setAll] = useState(false)
  const sum = (xs: OpenTrade[], f: (t: OpenTrade) => number | null): number | null => xs.some((t) => f(t) === null) ? null : xs.reduce((s, t) => s + (f(t) ?? 0), 0)
  const list = show === 'live' ? real : paper
  const SHORT = 8
  const rows = all ? list : list.slice(0, SHORT)
  const pick = (v: 'live' | 'paper'): void => { setShow(v); setAll(false) }
  return (
    <div className="card" style={{ marginTop: 14 }}>
      <h2>Open trades<Tip text="Every position with money in it. Live is real money from Kalshi's and Novig's own records, so a trade placed from another computer shows too; the bot and play come from this computer's ledger. Worth now is what the contracts could be sold for at the best bid this moment, before fees. Paper is practice money." /></h2>
      <div className="row" style={{ marginBottom: 10 }}>
        <button className={`btn ${show === 'live' ? 'primary' : ''}`} onClick={() => pick('live')}>Live ({real.length})</button>
        <button className={`btn ${show === 'paper' ? 'primary' : ''}`} onClick={() => pick('paper')}>Paper ({paper.length})</button>
      </div>
      {data?.error && <div className="note bad small" style={{ marginBottom: 10 }}>{data.error}</div>}
      {!data ? <p className="muted small">Reading…</p> : !list.length ? (
        <p className="small muted" style={{ margin: 0 }}>No open {show === 'live' ? 'real money' : 'paper'} trades.</p>
      ) : (
        <>
          <p className="small" style={{ marginTop: 0 }}>
            {list.length} position{list.length === 1 ? '' : 's'} · cost {usd(sum(list, (t) => t.costUsd))}{show === 'live' && <> · worth now {usd(sum(list, (t) => t.valueUsd))}</>}
          </p>
          <table>
            <thead><tr><th>Placed</th><th>Bot</th><th>Play</th><th>Where</th><th>Side</th><th>Contracts</th><th>Cost</th><th>Worth now</th></tr></thead>
            <tbody>
              {rows.map((t) => (
                <tr key={`${t.venue}|${t.contract}|${t.side}|${t.placedAt ?? ''}`}>
                  <td className="mono small muted">{t.placedAt ? new Date(t.placedAt).toLocaleString([], { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'}</td>
                  <td className="small">{t.bots.length ? t.bots.join(', ') : <span className="muted">not on this computer</span>}</td>
                  <td className="small">{t.title}</td>
                  <td className="small">{t.venue === 'paper' ? 'Paper' : t.venue === 'kalshi' ? 'Kalshi' : t.venue === 'novig' ? 'Novig' : t.venue}</td>
                  <td className="mono small">{t.side.toUpperCase()}</td>
                  <td className="mono small">{t.contracts}</td>
                  <td className="mono small">{usd(t.costUsd)}</td>
                  <td className={`mono small ${t.valueUsd !== null && t.costUsd !== null ? (t.valueUsd >= t.costUsd ? 'good' : 'bad') : 'muted'}`}>{t.venue === 'paper' ? '—' : usd(t.valueUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.length > SHORT && (
            <button className="btn ghost" style={{ marginTop: 8 }} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${list.length}`}</button>
          )}
        </>
      )}
    </div>
  )
}

// Where the day stands against the day profit lock.
function LockLine({ lock, account }: { lock: EngineState['profitLock']; account: AccountSettings | null }) {
  const cfg = account?.profitLock
  const pct = (n: number): string => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(1)}%`
  const what = lock.watch === 'live' ? 'live money' : 'paper'
  if (!lock.enabled || !cfg) return <div className="stat-label" style={{ marginTop: 6 }}>Day profit lock is off. Set it on the Account screen.</div>
  if (lock.firedAt) return <div className="stat-label good" style={{ marginTop: 6 }}>Day profit lock cashed out {what} at {new Date(lock.firedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}, with the day's best at {pct(lock.highPct)}.</div>
  return (
    <div className="stat-label has-tip" style={{ marginTop: 6 }} data-tip="Day so far against the account value at the day's first reading, with open positions at what they could be sold for. Checked every 30 seconds while the engine runs.">
      Day profit lock on {what}: {lock.nowPct === null ? 'waiting for a reading' : `${pct(lock.nowPct)} now, best ${pct(lock.highPct)}`} · cashes out {cfg.trailPct > 0 ? `on a ${cfg.trailPct} point give back once up ${cfg.upPct}%` : `at ${cfg.upPct}%`}
    </div>
  )
}
