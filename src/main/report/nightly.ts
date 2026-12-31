// The nightly report (2026-12-03: "we will need to run these style
// reports every day"): one trading day set against every night before it,
// paper and live apart, so a trend can be told from a blip. Pure: the script
// in scripts/nightly.ts reads the files and the settled results and hands
// them in, the tests hand in made up ones.
//
// What it answers, in order: how the night went against the nights before;
// each bot; which kinds of play keep winning or losing (judged by results.ts,
// clustered by game) and which only swung one night; whether our chance is
// honest; what went wrong; what the bots passed over and what that would
// have made; where Novig was used or why not; the arb scanner; and the in
// game moneyline record.
import { tradingDay } from '@shared/day'
import { DIMENSIONS, segment, tagsOf, type Segment, type SettledLike } from '@shared/results'
import type { PlayTags } from '@shared/signal'
import { kalshiFee } from '../rules/fees'

export interface NightTicket extends SettledLike {
  id: string
  title: string
  contract: string
  status: string
  evCents: number
  priceSource?: string
  error: string | null
  audit?: string[]
  updatedAt?: number
  // Contracts the bot asked for; filledContracts is what the book gave.
  contracts?: number
}
export interface NightSkip { at: number; botId: string; gate: string; detail: string }
export interface NightNote { at: number; botId: string | null; text: string }
export interface NightMissed { at: number; botId: string; gate: string; detail: string; signalKey: string; title: string; play: PlayTags }
export interface NightArbLine { type: 'scan' | 'arb'; at: string; [k: string]: unknown }

export interface NightInput {
  day: string
  tickets: NightTicket[]
  skips: NightSkip[]
  notes: NightNote[]
  // Passed over plays, day -> rows, for the day and the nights before it.
  missed: Record<string, NightMissed[]>
  arbs: NightArbLine[]
  // Kalshi's settled side for every contract that has one.
  results: Record<string, 'yes' | 'no'>
  lines?: GameLines
  // How many nights the night over night tables reach back.
  nights?: number
}

const isLive = (t: { venue: string }): boolean => t.venue !== 'paper'
const mode = (t: { venue: string }): 'live' | 'paper' => (isLive(t) ? 'live' : 'paper')
// A paper order the book never filled was not a trade.
const traded = (t: NightTicket): boolean => t.filledContracts > 0
const done = (t: NightTicket): boolean => traded(t) && t.pnlUsd !== null
const price = (t: NightTicket): number => t.avgFillC ?? t.limitPriceC
const money = (n: number): string => `${n < 0 ? '-' : n > 0 ? '+' : ''}$${Math.abs(n).toFixed(2)}`
const pct = (n: number, d = 0): string => `${(n * 100).toFixed(d)}%`
const sum = <T>(xs: T[], f: (x: T) => number): number => xs.reduce((s, x) => s + f(x), 0)
const row = (cells: (string | number)[]): string => `| ${cells.join(' | ')} |`
const table = (head: string[], rows: (string | number)[][]): string[] =>
  rows.length ? [row(head), row(head.map(() => '---')), ...rows.map(row)] : ['Nothing to show.']
const expectedUsd = (t: NightTicket): number => (t.evCents * t.filledContracts) / 100

// Small wins and partial fills, live (2026-12-20: "not opposed to free
// money but track misses on those and break down the trade size on low
// profit items and w/l"). A trade that pays well under a dollar needs many
// wins to cover one miss, so the record is set against what a miss costs.
// A partial fill is a trade the book gave under half of what the bot asked.
const winPaysUsd = (t: NightTicket): number => (t.filledContracts * (100 - price(t))) / 100
const stakeUsd = (t: NightTicket): number => (t.filledContracts * price(t)) / 100
const isPartial = (t: NightTicket): boolean => t.contracts !== undefined && t.filledContracts < t.contracts / 2
const winPaysBand = (t: NightTicket): string => { const w = winPaysUsd(t); return w < 0.5 ? 'a. under $0.50' : w < 1 ? 'b. $0.50 to $1' : w < 2 ? 'c. $1 to $2' : 'd. $2 and up' }
const priceBand = (t: NightTicket): string => { const p = price(t); return p < 70 ? 'a. under 70c' : p < 80 ? 'b. 70 to 79c' : p < 90 ? 'c. 80 to 89c' : 'd. 90c and up' }
function smallWinsRows(ts: NightTicket[], band: (t: NightTicket) => string, isTonight: (t: NightTicket) => boolean): (string | number)[][] {
  const groups = new Map<string, NightTicket[]>()
  for (const t of ts) groups.set(band(t), [...(groups.get(band(t)) ?? []), t])
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, xs]) => {
    const wins = xs.filter((t) => (t.pnlUsd ?? 0) > 0)
    const misses = xs.filter((t) => (t.pnlUsd ?? 0) <= 0)
    const won = sum(wins, (t) => t.pnlUsd ?? 0)
    const lost = -sum(misses, (t) => t.pnlUsd ?? 0)
    const avgWin = wins.length ? won / wins.length : 0
    const avgMiss = misses.length ? lost / misses.length : 0
    const tn = xs.filter(isTonight)
    const tnWins = tn.filter((t) => (t.pnlUsd ?? 0) > 0).length
    return [k.slice(3), xs.length, `${wins.length}-${misses.length}`, pct(wins.length / xs.length), `${(sum(xs, price) / xs.length).toFixed(0)}c`, `$${sum(xs, stakeUsd).toFixed(0)}`, money(won), money(-lost), money(won - lost), `$${avgWin.toFixed(2)}`, `$${avgMiss.toFixed(2)}`, avgWin > 0 ? (avgMiss / avgWin).toFixed(1) : '', tn.length ? `${tnWins}-${tn.length - tnWins} ${money(sum(tn, (t) => t.pnlUsd ?? 0))}` : '']
  })
}
export function smallWinsSection(live: NightTicket[], day: string, dayOf: (t: { createdAt: number }) => string): string[] {
  if (!live.length) return []
  const isTonight = (t: NightTicket): boolean => dayOf(t) === day
  const head = ['Trades', 'W-L', 'Won', 'Average price', 'Staked', 'Won $', 'Missed $', 'Net', 'Average win', 'Average miss', 'Wins to cover a miss', 'Tonight']
  const out = ['## Small wins and partial fills, live', '', `Every live trade settled so far, ${live.length}, by what a win pays and by the price paid. Wins to cover a miss is the average miss over the average win.`, '']
  out.push('**By what a win pays**', '', ...table(['Win pays', ...head], smallWinsRows(live, winPaysBand, isTonight)), '')
  out.push('**By price paid**', '', ...table(['Price paid', ...head], smallWinsRows(live, priceBand, isTonight)), '')
  const partial = live.filter(isPartial)
  const pTonight = partial.filter(isTonight)
  out.push(`Partial fills, the book giving under half of what the bot asked: ${pTonight.length} tonight for ${money(sum(pTonight, (t) => t.pnlUsd ?? 0))} on $${sum(pTonight, stakeUsd).toFixed(2)} staked; ${partial.length} on record for ${money(sum(partial, (t) => t.pnlUsd ?? 0))}.`, '')
  const misses = live.filter((t) => isTonight(t) && winPaysUsd(t) < 1 && (t.pnlUsd ?? 0) <= 0).sort((a, b) => (a.pnlUsd ?? 0) - (b.pnlUsd ?? 0))
  if (misses.length) out.push('**Misses tonight on trades that paid under $1 to win**', '', ...table(['Bot', 'Play', 'Bought', 'Win would pay', 'Lost'], misses.map((t) => [t.botName, t.title, `${+t.filledContracts.toFixed(2)} at ${price(t)}c${isPartial(t) ? ` (asked ${t.contracts})` : ''}`, `$${winPaysUsd(t).toFixed(2)}`, money(t.pnlUsd ?? 0)])), '')
  return out
}

export interface Tally { placed: number; filled: number; settled: number; won: number; stakedUsd: number; feeUsd: number; pnlUsd: number; expectedUsd: number }
export function tally(ts: NightTicket[]): Tally {
  const f = ts.filter(traded)
  const s = f.filter(done)
  return {
    placed: ts.length, filled: f.length, settled: s.length, won: s.filter((t) => (t.pnlUsd ?? 0) > 0).length,
    stakedUsd: sum(f, (t) => (t.filledContracts * price(t)) / 100), feeUsd: sum(f, (t) => t.feeUsd || 0),
    pnlUsd: sum(s, (t) => t.pnlUsd ?? 0), expectedUsd: sum(s, expectedUsd)
  }
}

// A passed over play's contract and side, from its signal key
// (sport:game:LANE:TICKER[:side]) or, for a prop without one, over or under.
// An NBA moneyline's key names only the side (nba:<game>:MONEYLINE:away), so
// its Kalshi contract comes from `lines`: game -> away and home tickers.
export type GameLines = Record<string, { away: string; home: string }>
export function missedContract(m: Pick<NightMissed, 'signalKey' | 'title' | 'play'>, lines: GameLines = {}): { contract: string; side: 'yes' | 'no' } | null {
  const parts = m.signalKey.split(':')
  const team = parts[3] === 'away' || parts[3] === 'home' ? parts[3] : null
  const contract = parts.find((p) => /^KX[A-Z0-9]+-/.test(p)) ?? (parts[2] === 'MONEYLINE' && team ? lines[parts[1]!]?.[team] : undefined)
  if (!contract) return null
  const last = parts[parts.length - 1]
  const side = last === 'yes' || last === 'no' ? last : m.play.propOver === false || /^NO: /.test(m.title) ? 'no' : 'yes'
  return { contract, side }
}

export interface Graded { n: number; won: number; avgPriceC: number; avgOurP: number; pnlPerContractC: number; flatUsd: number }
// What taking every passed over play at the price shown would have made,
// after Kalshi's taker fee: per contract, and at a flat $5 a play.
export function grade(rows: NightMissed[], results: Record<string, 'yes' | 'no'>, lines: GameLines = {}): Graded {
  let n = 0, won = 0, priceSum = 0, pSum = 0, perC = 0, flat = 0
  for (const m of rows) {
    const c = missedContract(m, lines)
    const p = m.play.marketP
    if (!c || p == null || p <= 0.01 || p >= 0.99) continue
    const r = results[c.contract]
    if (!r) continue
    const win = r === c.side
    const net = (win ? 1 : 0) - p - kalshiFee(p)
    n++; if (win) won++
    priceSum += p; pSum += m.play.ourP ?? 0; perC += net; flat += (5 / p) * net
  }
  return { n, won, avgPriceC: n ? (priceSum / n) * 100 : 0, avgOurP: n ? pSum / n : 0, pnlPerContractC: n ? (perC / n) * 100 : 0, flatUsd: flat }
}

// One row per passed over play and gate: the file keeps a line per bot and
// quarter, and two bots passing on one play is still one play.
export function uniquePlays(rows: NightMissed[]): NightMissed[] {
  const seen = new Set<string>()
  return rows.filter((m) => { const k = `${m.gate}|${m.signalKey}`; if (seen.has(k)) return false; seen.add(k); return true })
}

// Every play the bots looked at and passed over, once per quarter, with how
// it settled: the widest sample there is of the market's price against our
// chance, whether or not anything was bought.
export interface Seen { key: string; game: string; sport: string; lane: string; phase: string; quarter: string; p: number; ours: number; won: 0 | 1 }
export function seenPlays(rows: NightMissed[], results: Record<string, 'yes' | 'no'>, lines: GameLines = {}): Seen[] {
  const out = new Map<string, Seen>()
  for (const m of rows) {
    const c = missedContract(m, lines)
    const p = m.play.marketP, q = m.play.ourP
    if (!c || p == null || q == null || p <= 0.02 || p >= 0.98) continue
    const r = results[c.contract]
    const key = `${m.signalKey}|${m.play.quarter ?? ''}`
    if (!r || out.has(key)) continue
    out.set(key, { key, game: m.signalKey.split(':')[1] ?? '', sport: m.play.sport, lane: m.play.lane, phase: m.play.phase, quarter: String(m.play.quarter ?? ''), p, ours: q, won: r === c.side ? 1 : 0 })
  }
  return [...out.values()]
}

// Market and our chance side by side on a set of plays: how often they won,
// each one's Brier score (lower is closer), and what buying all of them at the
// market's price would have made a contract after Kalshi's fee.
function sideBySide(label: string, xs: Seen[]): (string | number)[] | null {
  const n = xs.length
  if (n < 15) return null
  const avg = (f: (x: Seen) => number): number => sum(xs, f) / n
  const won = avg((x) => x.won), mkt = avg((x) => x.p), ours = avg((x) => x.ours)
  const bm = avg((x) => (x.p - x.won) ** 2), bo = avg((x) => (x.ours - x.won) ** 2)
  const games = new Set(xs.map((x) => x.game)).size
  return [label, n, games, pct(won, 1), pct(mkt, 1), pct(ours, 1), bm.toFixed(4), bo.toFixed(4), bo < bm ? 'ours' : 'market', `${(avg((x) => x.won - x.p - kalshiFee(x.p)) * 100).toFixed(1)}c`]
}
const SBS_HEAD = ['Kind', 'Plays', 'Games', 'Won', 'Market', 'Ours', 'Brier market', 'Brier ours', 'Closer', 'Buy all']
function sbsTable(groups: Map<string, Seen[]>): string[] {
  return table(SBS_HEAD, [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, xs]) => sideBySide(k, xs)).filter((r): r is (string | number)[] => r !== null))
}
function groupBy(xs: Seen[], f: (x: Seen) => string | null): Map<string, Seen[]> {
  const m = new Map<string, Seen[]>()
  for (const x of xs) { const k = f(x); if (k !== null) m.set(k, [...(m.get(k) ?? []), x]) }
  return m
}
const GAP_BUCKETS: [number, string][] = [[-10, 'a. ours 10+ under the market'], [-5, 'b. 5 to 10 under'], [0, 'c. 0 to 5 under'], [5, 'd. 0 to 5 over'], [10, 'e. 5 to 10 over'], [20, 'f. 10 to 20 over'], [Infinity, 'g. 20+ over']]
const gapBucket = (x: Seen): string => GAP_BUCKETS.find(([hi]) => (x.ours - x.p) * 100 < hi)![1]

const normal = (s: string): string => s.replace(/-?\d+(\.\d+)?/g, '#').replace(/\s+/g, ' ').trim()
function counts(xs: string[]): [string, number][] {
  const m = new Map<string, number>()
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1)
  return [...m.entries()].sort((a, b) => b[1] - a[1])
}

// NBA props by stat, side and quarter (2026-12-04: "points unders
// and rebound unders, we need to look at a different quarter to help decide;
// others may be better in another quarter"). Trades on the newest live model
// the ledger has seen, since an API upgrade changes the numbers, then every
// model together; then every passed over play with a 3+ edge. Paper and live
// together: they trade the same plays, and the cells are small enough as is.
const PROP_STATS: [RegExp, string][] = [[/^KXNBAPTS-/, 'Points'], [/^KXNBAREB-/, 'Rebounds'], [/^KXNBAAST-/, 'Assists'], [/^KXNBA3PT-/, 'Threes']]
const propStat = (contract: string): string | null => PROP_STATS.find(([re]) => re.test(contract))?.[1] ?? null
const WHEN = ['Pregame', 'Q1', 'Q2', 'Q3', 'Q4'] as const
const whenOf = (p: Partial<PlayTags> | undefined): string | null => (!p ? null : p.phase === 'pregame' ? 'Pregame' : p.quarter ?? null)
const modelOf = (t: NightTicket): string | null => t.play?.trail?.liveModel ?? null

export function propQuarterSection(tickets: NightTicket[], missed: NightMissed[], results: Record<string, 'yes' | 'no'>): string[] {
  const props = tickets.filter((t) => done(t) && propStat(t.contract) && tagsOf(t).lane === 'PROP')
    .map((t) => ({ t, k: `${propStat(t.contract)} ${t.side === 'yes' ? 'over' : 'under'}`, q: whenOf(t.play), model: modelOf(t) }))
  if (!props.length) return []
  const out: string[] = ['## NBA props by stat, side and quarter', '']
  out.push('Return on what was staked, with the number of trades, paper and live together. Read a cell under 30 trades as a lean only. A prop side switched off on a bot applies in every quarter it trades, so a side that wins in one quarter and loses in another needs its own bot for that quarter.', '')
  const keys = (xs: { k: string }[]): string[] => [...new Set(xs.map((x) => x.k))].sort()
  const tradeGrid = (xs: typeof props): string[] => table(['Stat and side', ...WHEN, 'All'], keys(xs).map((k) => {
    const cell = (ts: NightTicket[]): string => {
      if (!ts.length) return ''
      const pnl = sum(ts, (t) => t.pnlUsd ?? 0), cost = sum(ts, (t) => (t.filledContracts * price(t)) / 100)
      return `${pct(cost ? pnl / cost : 0)} of ${ts.length} (${money(pnl)})`
    }
    const mine = xs.filter((x) => x.k === k)
    return [k, ...WHEN.map((w) => cell(mine.filter((x) => x.q === w).map((x) => x.t))), cell(mine.map((x) => x.t))]
  }))
  // The newest model is the one on the most recent prop trade that names one.
  const newest = [...props].filter((x) => x.model).sort((a, b) => b.t.createdAt - a.t.createdAt)[0]?.model ?? null
  if (newest) {
    const onIt = props.filter((x) => x.model === newest)
    const since = tradingDay(Math.min(...onIt.map((x) => x.t.createdAt)))
    out.push(`### Trades on the current live model (${newest}, from ${since})`, '', ...tradeGrid(onIt), '')
  }
  out.push('### Trades, every model', '', ...tradeGrid(props), '')
  // Passed over plays with a 3+ edge, once per contract, side and quarter.
  const seenKey = new Set<string>()
  const looks: { k: string; q: string; p: number; won: boolean }[] = []
  for (const m of missed) {
    const pl = m.play
    if (pl.lane !== 'PROP' || pl.edgePp == null || pl.edgePp < 3 || pl.marketP == null || pl.marketP <= 0.01 || pl.marketP >= 0.99) continue
    const c = missedContract(m)
    const s = c && propStat(c.contract), q = whenOf(pl)
    if (!c || !s || !q || !results[c.contract]) continue
    const key = `${c.contract}|${c.side}|${q}`
    if (seenKey.has(key)) continue
    seenKey.add(key)
    looks.push({ k: `${s} ${c.side === 'yes' ? 'over' : 'under'}`, q, p: pl.marketP, won: results[c.contract] === c.side })
  }
  if (looks.length) {
    out.push('### Passed over plays with a 3+ point edge, every night', '', 'What buying each at the price shown would have made a contract after the fee, with how many and the average price. These are plays no bot took, so they show what a side would do if it were switched on.', '')
    out.push(...table(['Stat and side', ...WHEN], keys(looks).map((k) => [k, ...WHEN.map((w) => {
      const xs = looks.filter((x) => x.k === k && x.q === w)
      return xs.length ? `${(sum(xs, (x) => (x.won ? 1 : 0) - x.p - kalshiFee(x.p)) / xs.length * 100).toFixed(1)}c of ${xs.length} at ${(sum(xs, (x) => x.p) / xs.length * 100).toFixed(0)}c` : ''
    })])), '')
  }
  return out
}

const segCells = (s: Segment): (string | number)[] =>
  [s.n, s.games, `${s.won}-${s.lost}`, pct(s.winRate), pct(s.breakeven), money(s.pnlUsd), pct(s.roi, 1), s.z.toFixed(1)]
const SEG_HEAD = ['Trades', 'Games', 'W-L', 'Won', 'Breakeven', 'P&L', 'ROI', 'z']

export function nightlyReport(input: NightInput): string {
  const { day } = input
  const nights = input.nights ?? 14
  const dayOf = (t: { createdAt: number }): string => tradingDay(t.createdAt)
  const tonight = input.tickets.filter((t) => dayOf(t) === day)
  const before = input.tickets.filter((t) => dayOf(t) < day)
  const allDays = [...new Set(input.tickets.map(dayOf))].filter((d) => d <= day).sort()
  const recentDays = allDays.slice(-nights)
  const out: string[] = []
  const live = tally(tonight.filter(isLive))
  const paper = tally(tonight.filter((t) => !isLive(t)))

  out.push(`# LazyEdge nightly report, ${day}`, '')
  out.push(`Live settled ${live.settled} trades for ${money(live.pnlUsd)} (${live.won} won) on ${money(live.stakedUsd).replace('+', '')} staked, where the bots' own EV at entry expected ${money(live.expectedUsd)}. Paper settled ${paper.settled} for ${money(paper.pnlUsd)}, expected ${money(paper.expectedUsd)}.`, '')

  // 1. Night over night.
  out.push('## Night over night', '')
  for (const m of ['live', 'paper'] as const) {
    let running = sum(input.tickets.filter((t) => mode(t) === m && dayOf(t) < recentDays[0]! && done(t)), (t) => t.pnlUsd ?? 0)
    const rows = recentDays.map((d) => {
      const x = tally(input.tickets.filter((t) => mode(t) === m && dayOf(t) === d))
      running += x.pnlUsd
      return x.placed ? [d, x.placed, x.filled, x.settled, x.settled ? pct(x.won / x.settled) : '', money(x.stakedUsd), money(x.feeUsd), money(x.pnlUsd), money(x.expectedUsd), x.stakedUsd ? pct(x.pnlUsd / x.stakedUsd, 1) : '', money(running)] : null
    }).filter((r): r is (string | number)[] => r !== null)
    out.push(`### ${m === 'live' ? 'Live' : 'Paper'}`, '', ...table(['Night', 'Placed', 'Filled', 'Settled', 'Won', 'Staked', 'Fees', 'P&L', 'Expected', 'ROI', 'Running P&L'], rows), '')
  }

  // 2. Bots tonight, with their last nights beside.
  out.push('## Each bot tonight', '')
  const last7 = recentDays.slice(-7)
  const botKeys = [...new Set(tonight.filter(traded).map((t) => `${mode(t)}|${t.botName}`))].sort()
  out.push(...table(['Bot', 'Mode', 'Settled', 'W-L', 'Staked', 'P&L', 'Expected', ...last7.map((d) => d.slice(5))], botKeys.map((k) => {
    const [m, name] = k.split('|') as ['live' | 'paper', string]
    const mine = (d: string): NightTicket[] => input.tickets.filter((t) => mode(t) === m && t.botName === name && dayOf(t) === d)
    const x = tally(mine(day))
    return [name, m, x.settled, `${x.won}-${x.settled - x.won}`, money(x.stakedUsd), money(x.pnlUsd), money(x.expectedUsd), ...last7.map((d) => { const y = tally(mine(d)); return y.settled ? money(y.pnlUsd) : '' })]
  })), '')

  // Every bot over every night, and live by lane: the standing record each
  // night's result is read against.
  out.push('## Every bot, all nights', '')
  const everyBot = new Map<string, NightTicket[]>()
  for (const t of input.tickets) if (done(t) && dayOf(t) <= day) { const k = `${mode(t)}|${t.botName}`; everyBot.set(k, [...(everyBot.get(k) ?? []), t]) }
  out.push(...table(['Bot', 'Mode', 'Nights', ...SEG_HEAD, 'Expected', 'Last 7 nights'], [...everyBot.entries()]
    .filter(([, ts]) => ts.length >= 5)
    .map(([k, ts]) => { const [m, name] = k.split('|'); const s = segment(name!, ts); return [name!, m!, new Set(ts.map(dayOf)).size, ...segCells(s), money(sum(ts, expectedUsd)), money(sum(ts.filter((t) => last7.includes(dayOf(t))), (t) => t.pnlUsd ?? 0))] })
    .sort((a, b) => String(a[1]).localeCompare(String(b[1])) || Number(b[2]) - Number(a[2]))), '')
  for (const m of ['live', 'paper'] as const) {
    const byLane = new Map<string, NightTicket[]>()
    for (const t of input.tickets) if (mode(t) === m && done(t) && dayOf(t) <= day) { const g = tagsOf(t); const k = `${g.phase ?? '?'} ${/^Combo/.test(t.title) ? 'COMBO' : g.lane ?? '?'}`; byLane.set(k, [...(byLane.get(k) ?? []), t]) }
    out.push(`**${m === 'live' ? 'Live' : 'Paper'} by lane, all nights**`, '', ...table(['Lane', ...SEG_HEAD, 'Last 7 nights'], [...byLane.entries()].map(([k, ts]) => [k, ...segCells(segment(k, ts)), money(sum(ts.filter((t) => last7.includes(dayOf(t))), (t) => t.pnlUsd ?? 0))]).sort((a, b) => Number(b[1]) - Number(a[1]))), '')
  }

  // 3. Trends and blips, per mode, over every settled trade.
  out.push('## Trends and blips', '')
  out.push('A trend is a kind of play whose whole record is unlikely to be luck: at least 20 trades over 20 separate games, its win rate two standard errors from breakeven. A blip is a kind of play that swung tonight by $5 or more while its whole record is still even or too early to call.', '')
  const DIMS = DIMENSIONS.filter((d) => !['quarterChance', 'hot'].includes(d.id))
  for (const m of ['live', 'paper'] as const) {
    const all = input.tickets.filter((t) => mode(t) === m && done(t) && dayOf(t) <= day)
    const last = all.filter((t) => dayOf(t) === day)
    const trends: (string | number)[][] = []
    const blips: (string | number)[][] = []
    for (const dim of DIMS) {
      const groups = new Map<string, NightTicket[]>()
      for (const t of all) { const k = dim.of(t); if (k) groups.set(k, [...(groups.get(k) ?? []), t]) }
      for (const [k, ts] of groups) {
        const s = segment(k, ts)
        const tn = ts.filter((t) => dayOf(t) === day)
        const tonightPnl = sum(tn, (t) => t.pnlUsd ?? 0)
        const nightsUp = new Set(ts.map(dayOf)).size
        if (s.verdict === 'winning' || s.verdict === 'losing') trends.push([`${dim.title}: ${k}`, s.verdict, ...segCells(s), nightsUp, tn.length ? money(tonightPnl) : ''])
        else if (tn.length && Math.abs(tonightPnl) >= 5) blips.push([`${dim.title}: ${k}`, tn.length, money(tonightPnl), s.n, money(s.pnlUsd), s.z.toFixed(1), s.verdict === 'too_early' ? 'too early' : 'even'])
      }
    }
    out.push(`### ${m === 'live' ? 'Live' : 'Paper'}: trends over all ${all.length} settled`, '', ...table(['Kind of play', 'Verdict', ...SEG_HEAD, 'Nights', 'Tonight'], trends.sort((a, b) => Math.abs(Number(b[9])) - Math.abs(Number(a[9])))), '')
    out.push(`### ${m === 'live' ? 'Live' : 'Paper'}: blips tonight (${last.length} settled)`, '', ...table(['Kind of play', 'Tonight', 'Tonight P&L', 'All trades', 'All P&L', 'z', 'Record'], blips.sort((a, b) => Math.abs(parseFloat(String(b[2]).replace(/[$+]/g, ''))) - Math.abs(parseFloat(String(a[2]).replace(/[$+]/g, ''))))), '')
  }

  // 4. Is our chance honest?
  out.push('## Our chance against what happened', '')
  out.push('Each band is the chance the bot traded on; won is how often those trades won. Lower than the band means our number runs hot.', '')
  for (const m of ['live', 'paper'] as const) {
    const all = input.tickets.filter((t) => mode(t) === m && done(t) && tagsOf(t).ourP != null && dayOf(t) <= day)
    const bands = [[0, 0.5], [0.5, 0.6], [0.6, 0.7], [0.7, 0.8], [0.8, 0.9], [0.9, 1.01]] as const
    out.push(`### ${m === 'live' ? 'Live' : 'Paper'}`, '', ...table(['Our chance', 'Trades', 'Average ours', 'Won', 'Average price', 'P&L', 'Last 7 nights won'], bands.map(([lo, hi]) => {
      const ts = all.filter((t) => { const p = tagsOf(t).ourP!; return p >= lo && p < hi })
      if (!ts.length) return null
      const r7 = ts.filter((t) => last7.includes(dayOf(t)))
      const won = (xs: NightTicket[]): string => xs.length ? `${pct(xs.filter((t) => (t.pnlUsd ?? 0) > 0).length / xs.length)} of ${xs.length}` : ''
      return [`${Math.round(lo * 100)} to ${Math.min(100, Math.round(hi * 100))}%`, ts.length, pct(sum(ts, (t) => tagsOf(t).ourP!) / ts.length), won(ts), `${(sum(ts, price) / ts.length).toFixed(0)}c`, money(sum(ts, (t) => t.pnlUsd ?? 0)), won(r7)]
    }).filter((r): r is (string | number)[] => r !== null)), '')
  }

  out.push(...smallWinsSection(input.tickets.filter((t) => isLive(t) && done(t) && dayOf(t) <= day), day, dayOf))

  // Our number against the market's, on every play passed over and settled.
  const seen =seenPlays(Object.entries(input.missed).filter(([d]) => d <= day).flatMap(([, rs]) => rs), input.results, input.lines)
  if (seen.length) {
    out.push('## Our number against the market', '')
    out.push(`Every play the bots looked at and passed over, once per quarter, ${seen.length} settled so far. Brier is the squared miss; whichever is lower was closer to what happened. Buy all is what taking every one at the market's price would have made a contract after the fee. Plays on one game settle together, so read the Games column as the real sample.`, '')
    out.push(...sbsTable(groupBy(seen, (x) => `${x.sport} ${x.phase} ${x.lane}`)), '')
    out.push('**Where our number and the market disagree, live**', '', ...sbsTable(groupBy(seen.filter((x) => x.phase === 'live'), (x) => `${x.lane === 'PROP' ? 'Props' : 'Game lines'}, ${gapBucket(x)}`)), '')
  }

  out.push(...propQuarterSection(input.tickets.filter((t) => dayOf(t) <= day), Object.entries(input.missed).filter(([d]) => d <= day).flatMap(([, rs]) => rs), input.results))

  // 5. What went wrong tonight.
  out.push('## Errors and problems tonight', '')
  const neg = tonight.filter((t) => traded(t) && t.evCents < 0)
  if (neg.length) out.push(`Bought at a negative EV: ${neg.length} trades, ${counts(neg.map((t) => `${mode(t)} ${t.botName}`)).map(([k, n]) => `${k} ${n}`).join(', ')}, for ${money(sum(neg.filter(done), (t) => t.pnlUsd ?? 0))} settled.`, '')
  const rejected = tonight.filter((t) => t.status === 'rejected')
  const errs = counts(tonight.filter((t) => t.error).map((t) => `${mode(t)} ${t.status}: ${normal(t.error!)}`))
  out.push(`Rejected by a venue: ${rejected.length}.`, '', ...table(['Ticket error', 'Count'], errs.slice(0, 15)), '')
  const stuck = input.tickets.filter((t) => traded(t) && t.pnlUsd === null && dayOf(t) < day && !['settled', 'exited', 'cancelled'].includes(t.status))
  if (stuck.length) out.push(`Still open from earlier nights: ${stuck.length}, ${stuck.slice(0, 8).map((t) => `${dayOf(t)} ${mode(t)} ${t.botName} "${t.title}"${t.priceSource && t.priceSource !== t.venue && t.venue === 'paper' ? ` (paper priced off ${t.priceSource})` : ''}`).join('; ')}.`, '')
  // A play that reached a bot with no contract at all is a feed or matching
  // error, never a pass (2026-12-10: 210 NFL consensus picks in three nights).
  const noContract = input.skips.filter((s) => tradingDay(s.at) === day && s.gate === 'no_venue' && s.detail === 'no contract on this signal')
  if (noContract.length) out.push(`Plays that reached a bot with no contract (an error to fix): ${noContract.length}, ${counts(noContract.map((s) => s.botId)).map(([k, n]) => `${k} ${n}`).join(', ')}.`, '')
  const notes = input.notes.filter((n) => tradingDay(n.at) === day)
  if (notes.length) out.push('Settings changed tonight:', '', ...notes.map((n) => `* ${n.text}`), '')

  // 6. What the bots passed over.
  out.push('## What the bots passed over', '')
  const skipsOn = (d: string): NightSkip[] => input.skips.filter((s) => tradingDay(s.at) === d)
  const prior = last7.filter((d) => d < day)
  const gates = counts(skipsOn(day).map((s) => s.gate))
  out.push(...table(['Gate', 'Tonight', `Average of the ${prior.length} nights before`], gates.map(([g, n]) => [g, n, prior.length ? (sum(prior, (d) => skipsOn(d).filter((s) => s.gate === g).length) / prior.length).toFixed(0) : ''])), '')
  const mt = uniquePlays(input.missed[day] ?? [])
  if (mt.length) {
    out.push('### Passed over plays, graded against how they settled', '')
    out.push('Each play once per gate, bought at the price the market showed when the bot passed, after Kalshi\'s fee. Flat is $5 a play. A gate that saved money shows a loss here; a gate that cost money shows a profit.', '')
    const byGate = new Map<string, NightMissed[]>()
    for (const m of mt) byGate.set(m.gate, [...(byGate.get(m.gate) ?? []), m])
    const gradedRows = [...byGate.entries()].map(([g, rs]) => { const x = grade(rs, input.results, input.lines); return [g, rs.length, x.n, x.n ? pct(x.won / x.n) : '', x.n ? `${x.avgPriceC.toFixed(0)}c` : '', x.n ? pct(x.avgOurP) : '', x.n ? `${x.pnlPerContractC.toFixed(1)}c` : '', x.n ? money(x.flatUsd) : ''] })
    out.push(...table(['Gate', 'Plays', 'Settled', 'Won', 'Average price', 'Our chance', 'Per contract', 'Flat $5'], gradedRows.sort((a, b) => Number(b[1]) - Number(a[1]))), '')
    const tradedTonight = tonight.filter(done)
    if (tradedTonight.length) {
      const perC = sum(tradedTonight, (t) => t.pnlUsd ?? 0) / Math.max(1, sum(tradedTonight, (t) => t.filledContracts)) * 100
      out.push(`For comparison, what was traded tonight made ${perC.toFixed(1)}c a contract.`, '')
    }
    // The same grading across every night on record, so one night's gate
    // result is read against the rest.
    const allMissed = Object.entries(input.missed).filter(([d]) => d <= day).flatMap(([, rs]) => uniquePlays(rs))
    const byGateAll = new Map<string, NightMissed[]>()
    for (const m of allMissed) byGateAll.set(m.gate, [...(byGateAll.get(m.gate) ?? []), m])
    const days = Object.keys(input.missed).filter((d) => d <= day).length
    out.push(`### The same, over all ${days} nights on record`, '')
    out.push(...table(['Gate', 'Plays', 'Settled', 'Won', 'Average price', 'Our chance', 'Per contract', 'Flat $5'], [...byGateAll.entries()].map(([g, rs]) => { const x = grade(rs, input.results, input.lines); return [g, rs.length, x.n, x.n ? pct(x.won / x.n) : '', x.n ? `${x.avgPriceC.toFixed(0)}c` : '', x.n ? pct(x.avgOurP) : '', x.n ? `${x.pnlPerContractC.toFixed(1)}c` : '', x.n ? money(x.flatUsd) : ''] }).sort((a, b) => Number(b[1]) - Number(a[1]))), '')
  }

  // 7. Novig.
  out.push('## Novig', '')
  const onNovig = tonight.filter((t) => t.venue === 'novig')
  const pricedNovig = tonight.filter((t) => t.priceSource === 'novig' && t.venue !== 'novig')
  out.push(`Live trades on Novig tonight: ${onNovig.length}${onNovig.length ? `, ${tally(onNovig).settled} settled for ${money(tally(onNovig).pnlUsd)}` : ''}. Paper tickets priced off Novig: ${pricedNovig.length}.`, '')
  const compared = tonight.flatMap((t) => (t.audit ?? []).filter((a) => a.startsWith('compared ')).map((a) => ({ t, line: a })))
  if (compared.length) {
    let novigBetter = 0
    for (const { line } of compared) {
      const ev = (v: string): number | null => { const m = new RegExp(`${v} [\\d.]+c ev (-?[\\d.]+)c`).exec(line); return m ? Number(m[1]) : null }
      const k = ev('kalshi'), n = ev('novig')
      if (k !== null && n !== null && n > k) novigBetter++
    }
    out.push(`Trades that compared both venues: ${compared.length}; Novig paid more EV on ${novigBetter}.`, '')
  } else out.push('No trade tonight carries a "compared" line (written from beta.8 on), so which venue was cheaper on each trade is not on record for this night.', '')
  const novigWhy = counts(skipsOn(day).filter((s) => s.gate === 'no_venue').flatMap((s) => s.detail.split(', ').filter((r) => r.startsWith('novig:')).map((r) => normal(r))))
  out.push('Why Novig was passed over on plays no venue took:', '', ...table(['Novig reason', 'Count'], novigWhy), '')
  const routed = counts(tonight.filter(traded).flatMap((t) => (t.audit ?? []).filter((a) => a.startsWith('route ')).map((a) => a.split(' ')[1]!)))
  out.push(`Trades routed by venue: ${routed.map(([v, n]) => `${v} ${n}`).join(', ') || 'none'}.`, '')

  // 8. The arb scanner.
  out.push('## Arb scanner', '')
  const scans = input.arbs.filter((a) => a.type === 'scan')
  const arbs = input.arbs.filter((a) => a.type === 'arb')
  if (!scans.length) out.push('No scans on record for this night.', '')
  else {
    const closest = scans.flatMap((s) => (s.closest as { label: string; costC: number; live: boolean }[] | undefined) ?? [])
    const best = closest.sort((a, b) => a.costC - b.costC)[0]
    const errored = scans.filter((s) => ((s.errors as string[] | undefined) ?? []).length).length
    out.push(`${scans.length} scans, about ${Math.round(sum(scans, (s) => Number(s.compared ?? 0)) / scans.length)} pairs each; ${arbs.length} arb sightings, ${arbs.filter((a) => a.confirmed).length} confirmed on the live books. ${errored} scans had a read error.${best ? ` Closest pair: ${best.label} at ${best.costC.toFixed(2)}c${best.live ? ', in play' : ''}.` : ''}`, '')
    if (arbs.length) {
      const byKey = counts(arbs.map((a) => `${(a as { game?: string }).game ?? ''} ${(a as { label?: string }).label ?? ''}`))
      out.push(...table(['Pair', 'Scans seen'], byKey.slice(0, 10)), '')
    }
  }

  // 9. In game moneylines.
  out.push('## In game moneylines', '')
  for (const m of ['live', 'paper'] as const) {
    const ml = input.tickets.filter((t) => mode(t) === m && done(t) && tagsOf(t).lane === 'MONEYLINE' && tagsOf(t).phase === 'live' && dayOf(t) <= day)
    if (!ml.length) continue
    const all = segment('all', ml)
    out.push(`### ${m === 'live' ? 'Live' : 'Paper'}: ${ml.length} settled, ${money(all.pnlUsd)}, won ${pct(all.winRate)} against ${pct(all.breakeven)} breakeven, z ${all.z.toFixed(1)}`, '')
    for (const id of ['sport', 'quarter', 'score', 'favorite', 'price', 'chance', 'edge', 'timeLeft', 'bot']) {
      const dim = DIMENSIONS.find((d) => d.id === id)!
      const groups = new Map<string, NightTicket[]>()
      for (const t of ml) { const k = dim.of(t); if (k) groups.set(k, [...(groups.get(k) ?? []), t]) }
      if (groups.size < 2) continue
      out.push(`**${dim.title}**`, '', ...table(['Kind', ...SEG_HEAD], [...groups.entries()].map(([k, ts]) => [k, ...segCells(segment(k, ts))]).sort((a, b) => Number(b[1]) - Number(a[1]))), '')
    }
  }
  const mlSeen = seen.filter((x) => x.lane === 'MONEYLINE' && x.phase === 'live')
  if (mlSeen.length) {
    out.push('**Every in game moneyline seen, by quarter, favorite or underdog**', '', 'Whether the market prices the leader and the trailing team fairly once the game is on, whatever the bots did.', '')
    out.push(...sbsTable(groupBy(mlSeen, (x) => `${x.sport} ${x.quarter} ${x.p >= 0.5 ? 'favorite' : 'underdog'}`)), '')
    const band = (p: number): string => p < 0.2 ? 'a. under 20c' : p < 0.35 ? 'b. 20 to 34c' : p < 0.5 ? 'c. 35 to 49c' : p < 0.65 ? 'd. 50 to 64c' : p < 0.8 ? 'e. 65 to 79c' : 'f. 80c and up'
    out.push(...sbsTable(groupBy(mlSeen, (x) => `${x.sport} ${band(x.p)}`)), '')
  }
  const mlMissed = Object.entries(input.missed).filter(([d]) => d <= day).flatMap(([, rs]) => uniquePlays(rs)).filter((m) => m.play.lane === 'MONEYLINE' && m.play.phase === 'live')
  if (mlMissed.length) {
    const byGate = new Map<string, NightMissed[]>()
    for (const m of mlMissed) byGate.set(m.gate, [...(byGate.get(m.gate) ?? []), m])
    out.push('**In game moneylines passed over, all nights, graded**', '', ...table(['Gate', 'Plays', 'Settled', 'Won', 'Average price', 'Our chance', 'Per contract', 'Flat $5'], [...byGate.entries()].map(([g, rs]) => { const x = grade(rs, input.results, input.lines); return [g, rs.length, x.n, x.n ? pct(x.won / x.n) : '', x.n ? `${x.avgPriceC.toFixed(0)}c` : '', x.n ? pct(x.avgOurP) : '', x.n ? `${x.pnlPerContractC.toFixed(1)}c` : '', x.n ? money(x.flatUsd) : ''] }).sort((a, b) => Number(b[1]) - Number(a[1]))), '')
  }
  return out.join('\n')
}
