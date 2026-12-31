import { outcomeWords } from '@shared/gatewords'
import { detailWords } from '@shared/reasons'
import { useEffect, useState, type HTMLAttributes } from 'react'
import { tradingDay } from '@shared/day'
import { choiceLine, choiceSummary, venueChoice, venueRecord, type RewardMonth, type VenueTicket } from '@shared/venuerecord'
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
  // A venue card opens that venue's recent record below the cards; the same
  // card, or Close, shuts it.
  const [openVenue, setOpenVenue] = useState<string | null>(null)
  const cardButton = (v: string): CardButton => ({
    role: 'button', tabIndex: 0, 'aria-expanded': openVenue === v, title: 'See this account\'s recent wins, losses and trades',
    style: { cursor: 'pointer', outline: openVenue === v ? '2px solid var(--fg)' : undefined },
    onClick: (e) => { if ((e.target as HTMLElement).closest('button')) return; setOpenVenue((o) => o === v ? null : v) },
    onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpenVenue((o) => o === v ? null : v) } }
  })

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
            <div className="card" key={v} {...cardButton(v)}>
              <h2>{v === 'paper' ? 'Paper (practice money)' : `${v === 'kalshi' ? 'Kalshi' : 'Polymarket'} (real money)`}</h2>
              <div className="stat">{s?.configured === false ? <span className="muted small">not connected</span> : usd(s?.equityUsd)}</div>
              {s?.configured !== false && s?.equityUsd != null && (
                <div className="stat-label has-tip" data-tip={v === 'paper'
                  ? 'Total is cash plus what your open paper trades cost. Open trades count at cost until they settle.'
                  : `Total is cash plus your open ${v} positions at their current value, as ${v} reports it.`}>
                  total · cash {usd(s?.balanceUsd)} · in open trades {usd(inTrades)}
                </div>
              )}
              <RecordHint open={openVenue === v} />
            </div>
          )
        })}
        {engine?.novig && <NovigCard n={engine.novig} button={cardButton('novig')} open={openVenue === 'novig'} />}
        <div className="card">
          <h2>Today's profit</h2>
          <div className={`stat ${pnl((v) => v !== 'paper') < 0 ? 'bad' : ''}`}>{usd(pnl((v) => v !== 'paper'))}</div>
          <div className="stat-label has-tip" data-tip="The trading day runs from 4 AM to 4 AM your time, so a late game counts with the night it started.">real money, settled since 4 AM · paper {usd(pnl((v) => v === 'paper'))} · {open.length} trades still open</div>
          {engine?.profitLock && <LockLine lock={engine.profitLock} account={account} />}
          <button className="btn" style={{ marginTop: 10 }} onClick={onSendDay} title="Send a day of trades to the LazyEdge team so they can look at it with you and suggest changes to your bots.">Send a day to the team</button>
        </div>
      </div>

      {openVenue && <VenuePanel venue={openVenue} onClose={() => setOpenVenue(null)} />}

      {engine && account && <InPlay limits={engine.limits} account={account} bots={bots} />}

      <OpenTrades cycleAt={engine?.lastCycleAt ?? null} />

      <div className="card" data-tour="decisions" style={{ marginTop: 14 }}>
        <h2>Decisions<span className="muted small">· {engine?.signals ?? 0} signals last cycle · {ago(engine?.lastCycleAt ?? null)}</span></h2>
        {!engine?.recent.length ? (
          <p className="muted">Nothing yet. Create a bot, switch it on, and start the engine.</p>
        ) : (
          <table>
            <thead><tr><th>When</th><th>Bot</th><th>Signal</th><th>Outcome</th><th>Why</th></tr></thead>
            <tbody>
              {engine.recent.slice(0, 80).map((r, i) => (
                <tr key={i}>
                  <td className="mono small muted">{new Date(r.at).toLocaleTimeString()}</td>
                  <td>{r.botName}</td>
                  <td>{r.title}</td>
                  <td className={`small ${r.outcome.startsWith('skip') || r.outcome === 'cancelled' ? 'muted' : r.outcome === 'rejected' || r.outcome.endsWith('error') || r.outcome.endsWith('failed') ? 'bad' : 'good'}`}>{r.outcome.startsWith('skip') ? 'Skipped' : outcomeWords(r.outcome)}</td>
                  <td className="small muted">{detailWords(r.outcome, r.detail)}</td>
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

type CardButton = Pick<HTMLAttributes<HTMLDivElement>, 'role' | 'tabIndex' | 'title' | 'style' | 'onClick' | 'onKeyDown' | 'aria-expanded'>

function RecordHint({ open }: { open: boolean }) {
  return <div className="small muted" style={{ marginTop: 8 }}>{open ? 'Hide record' : 'Wins, losses and recent trades ›'}</div>
}

const VENUE_NAMES: Record<string, string> = { paper: 'Paper', kalshi: 'Kalshi', novig: 'Novig', polymarket: 'Polymarket' }
const signed = (x: number): string => `${x > 0 ? '+' : ''}${usd(x)}`
const when = (ms: number): string => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

// One venue's recent record: wins and losses today, this week and this month,
// which bots did it, and the latest trades, settled or still open. From this
// computer's ledger, so trades placed by hand on the venue's own site are not
// here (they show under Open trades while open).
function VenuePanel({ venue, onClose }: { venue: string; onClose: () => void }) {
  const [tickets, setTickets] = useState<Ticket[] | null>(null)
  useEffect(() => {
    void api.tickets(30).then(setTickets)
    return window.lazyedge.on('ticket', () => void api.tickets(30).then(setTickets))
  }, [])
  const name = VENUE_NAMES[venue] ?? venue
  const r = tickets ? venueRecord(tickets as VenueTicket[], venue) : null
  const why = tickets && venue !== 'paper' ? choiceSummary(tickets as VenueTicket[], venue) : null
  return (
    <div className="card" style={{ marginTop: 14 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <h2 style={{ margin: 0 }}>{name} record<span className="muted small"> · {r ? `${r.open} still open` : 'reading…'}</span></h2>
        <button className="btn" onClick={onClose}>Close</button>
      </div>
      {r && (
        <>
          <div className="grid cols-3" style={{ marginTop: 12 }}>
            {r.windows.map((w) => (
              <div key={w.label}>
                <div className="small muted">{w.label}</div>
                <div className={`stat ${w.pnlUsd < 0 ? 'bad' : w.pnlUsd > 0 ? 'good' : ''}`}>{signed(w.pnlUsd)}</div>
                <div className="stat-label">{w.settled ? `${w.won} won, ${w.lost} lost · ${usd(w.stakedUsd)} staked${w.stakedUsd ? ` · ${Math.round(100 * w.pnlUsd / w.stakedUsd)}% back` : ''}` : 'nothing settled'}</div>
              </div>
            ))}
          </div>
          {r.byBot.length > 0 && (
            <>
              <h3 className="small" style={{ margin: '16px 0 6px' }}>By bot, last 7 days</h3>
              <table>
                <thead><tr><th>Bot</th><th>Won</th><th>Settled</th><th>Profit</th></tr></thead>
                <tbody>{r.byBot.map((b) => <tr key={b.bot}><td>{b.bot}</td><td>{b.won}</td><td>{b.settled}</td><td className={b.pnlUsd < 0 ? 'bad' : b.pnlUsd > 0 ? 'good' : ''}>{signed(b.pnlUsd)}</td></tr>)}</tbody>
              </table>
            </>
          )}
          {why && why.trades > 0 && (
            <>
              <h3 className="small" style={{ margin: '16px 0 6px' }}>Why {name}, last 30 days<Tip text="Each bot weighs every venue it may use and buys where the play is worth most after that venue's own fee. Read from each order's record of the prices it compared." /></h3>
              <p className="small" style={{ margin: 0 }}>
                {why.compared
                  ? <>{why.compared} of {why.trades} trades had another venue priced too: {name} was cheaper on {why.cheaper}{why.avgCheaperC !== null ? ` (by ${why.avgCheaperC}c on average)` : ''}{why.sameLowerFee ? `, the same price with a lower fee on ${why.sameLowerFee}` : ''}. Choosing {name} was worth {signed(why.savedUsd)} after fees.</>
                  : <>No trade here had another venue priced beside it.</>}
                {Object.keys(why.otherBlocked).length > 0 && <> Other venue not usable: {Object.entries(why.otherBlocked).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}x`).join(', ')}.</>}
              </p>
            </>
          )}
          <h3 className="small" style={{ margin: '16px 0 6px' }}>Latest trades</h3>
          {!r.recent.length ? <p className="muted small">No trades on {name} in the last 30 days.</p> : (
            <table>
              <thead><tr><th>When</th><th>Bot</th><th>Trade</th><th>Bought</th>{venue !== 'paper' && <th>Why here</th>}<th>Result</th></tr></thead>
              <tbody>
                {r.recent.map((t) => (
                  <tr key={t.id}>
                    <td className="mono small muted">{when(t.createdAt)}</td>
                    <td className="small">{t.botName}</td>
                    <td className="small">{t.title}</td>
                    <td className="mono small">{t.side.toUpperCase()} {Math.round(t.filledContracts * 100) / 100} at {t.avgFillC ?? '–'}c</td>
                    {venue !== 'paper' && <td className="small muted">{choiceLine(venueChoice(t.audit, venue))}</td>}
                    <td className={`mono small ${t.pnlUsd === null ? 'muted' : t.pnlUsd > 0 ? 'good' : 'bad'}`}>{t.pnlUsd === null ? 'open' : `${t.pnlUsd > 0 ? 'Won' : 'Lost'} ${signed(t.pnlUsd)}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="small muted" style={{ margin: '10px 0 0' }}>From this computer's record of the bots' and your in-app trades. Trades placed on {name}'s own site are not counted here.</p>
          {venue === 'kalshi' && <KalshiRewards />}
        </>
      )}
    </div>
  )
}

// Kalshi's market maker payouts by month, beside the combo volume this app
// made (quotes taken from the maker) and took (combos bought), so a reward can
// be read per $100 of combo volume.
function KalshiRewards() {
  const [rows, setRows] = useState<RewardMonth[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { void api.kalshiRewards().then(setRows).catch((e) => setError((e as Error).message)) }, [])
  return (
    <>
      <h3 className="small" style={{ margin: '18px 0 6px' }}>Rewards from Kalshi<Tip text="Credits Kalshi paid the account, such as market maker payouts for combo liquidity, read from Kalshi's credit history. A credit that names a month counts for that month. Combo volume is what the maker sold (made) and what the app bought (taken), at cost." /></h3>
      {error ? <p className="small bad">{error}</p> : !rows ? <p className="small muted">reading…</p> : !rows.length ? <p className="small muted">No credits and no combo volume yet.</p> : (
        <table>
          <thead><tr><th>Month</th><th>Rewards</th><th>Combos made (maker)</th><th>Combos taken</th><th>Reward per $100</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.month} title={r.reasons.join(', ')}>
                <td className="mono small">{r.month}</td>
                <td className={r.rewardsUsd > 0 ? 'good' : 'muted'}>{r.rewardsUsd > 0 ? `+${usd(r.rewardsUsd)}` : '–'}</td>
                <td className="small">{r.makerContracts ? `${Math.round(r.makerContracts)} contracts, ${usd(r.makerUsd)}` : '–'}</td>
                <td className="small">{r.takerContracts ? `${Math.round(r.takerContracts)} contracts, ${usd(r.takerUsd)}` : '–'}</td>
                <td className="small">{r.per100Usd !== null ? usd(r.per100Usd) : r.rewardsUsd > 0 ? 'no combo volume' : 'not paid yet'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}

// Novig beside the other accounts. Read only until bots trade there.
function NovigCard({ n, button, open }: { n: NovigReading; button: CardButton; open: boolean }) {
  // Cleared here at once when Try Novig again is pressed; the next state
  // from the engine brings a new pause if Novig refuses again.
  const [resumedFor, setResumedFor] = useState<number | null>(null)
  const paused = n.pausedUntil && n.pausedUntil > Date.now() && resumedFor !== n.pausedUntil ? n.pausedUntil : null
  return (
    <div className="card" {...button}>
      <h2>{n.environment === 'production' ? 'Novig (real money)' : 'Novig paper (play money)'}</h2>
      {paused && (
        <div className="note warn small" style={{ marginTop: 6 }}>
          <b>Novig needs your location.</b> It turned down a live order because its location check ran out, so live bots use Kalshi until {new Date(paused).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}. Open Novig in your browser to refresh it, then try again.
          <div className="row" style={{ marginTop: 8, gap: 6 }}>
            <button className="btn primary" onClick={() => void api.novigOpenSite()}>Open Novig</button>
            <button className="btn" onClick={() => void api.novigResume().then(() => setResumedFor(paused))}>Try Novig again</button>
          </div>
        </div>
      )}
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
      <RecordHint open={open} />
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
        <button className={`btn ${show === 'live' ? 'on' : ''}`} onClick={() => pick('live')}>Live ({real.length})</button>
        <button className={`btn ${show === 'paper' ? 'on' : ''}`} onClick={() => pick('paper')}>Paper ({paper.length})</button>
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
