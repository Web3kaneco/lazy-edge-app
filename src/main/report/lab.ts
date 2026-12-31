// The strategy lab (2026-12-03: "many strategies all at once, and then
// how to decide when to deploy each one"): every in-game NBA moneyline
// strategy replayed on Kalshi's minute prices for both teams over the whole
// season, at the real ask and bid with both fees, beside the score feed's quarter times
// and score. Pure: scripts/seasonData.ts collects the games.
//
// The bar a strategy must clear before it goes to paper is set here, so the
// daily report and any later bot read the same rule: enough games, two
// standard errors above even, and profitable in both halves of the season.
// On 2026-12-03 a 70 game streak read z 2.3 and the season read -0.5.
import { kalshiFee } from '../rules/fees'
import { FEES } from '@shared/ruleset'

export interface LabCandle { ts: number; ask: number; bid: number; bidHi: number }
// [unix s, period, away score, home score, game clock seconds left in the
// period] for every play with a clock time.
export type LabPlay = [number, number, number, number, number]
export interface LabGameInput {
  g: string
  day: string
  won: [number, number]
  q1: number; q2: number; q3: number; q4: number
  plays: LabPlay[]
  away: LabCandle[]
  home: LabCandle[]
}
// period and clockS: the game clock as of the last play, so a rule reads only
// what was known at that minute.
interface Tick { ts: number; s: [LabCandle, LabCandle]; sc: [number, number]; run: [number, number]; period: number; clockS: number }
// end: the last play's clock time, the game's final whistle near enough.
export interface LabGame extends Omit<LabGameInput, 'plays' | 'away' | 'home'> { tl: Tick[]; preFav: 0 | 1; end: number }
export interface LabTrade { pnl: number; cost: number }

export const STAKE_USD = 5
export const BAR = { games: 150, z: 2 }
const taker = (p: number): number => kalshiFee(p)
const maker = (p: number): number => kalshiFee(p, 1, false, FEES.kalshiMakerRate)
const ok = (p: number): boolean => p > 0.01 && p < 0.99
const up = (a: number, x: number): number => Math.min(0.99, Math.ceil(a * (1 + x) * 100 - 1e-9) / 100)

// One minute timeline: each side's last candle carried forward, the score as
// of that minute and each side's points since the other last scored.
export function buildGame(g: LabGameInput): LabGame | null {
  if (g.away.length < 60 || g.home.length < 60) return null
  const ts = [...new Set([...g.away, ...g.home].map((c) => c.ts))].sort((a, b) => a - b)
  const ia = new Map(g.away.map((c) => [c.ts, c])), ib = new Map(g.home.map((c) => [c.ts, c]))
  let la: LabCandle | null = null, lb: LabCandle | null = null, pi = 0
  let sc: [number, number] = [0, 0]
  let period = 0, clockS = 720
  const run: [number, number] = [0, 0]
  const tl: Tick[] = []
  for (const t of ts) {
    la = ia.get(t) ?? la; lb = ib.get(t) ?? lb
    while (pi < g.plays.length && g.plays[pi]![0] <= t) {
      const [, p, a, h, c] = g.plays[pi]!
      if (a > sc[0]) { run[0] += a - sc[0]; run[1] = 0 }
      if (h > sc[1]) { run[1] += h - sc[1]; run[0] = 0 }
      sc = [a, h]; period = p; clockS = c ?? clockS; pi++
    }
    if (la && lb) tl.push({ ts: t, s: [la, lb], sc: [...sc], run: [...run], period, clockS })
  }
  if (!tl.length) return null
  const pre = tl.filter((x) => x.ts <= g.q1).pop() ?? tl[0]!
  const p0 = ok(pre.s[0].ask) && ok(pre.s[1].ask) ? (pre.s[0].ask + 1 - pre.s[1].ask) / 2 : 0.5
  const { plays: _p, away: _a, home: _h, ...rest } = g
  return { ...rest, tl, preFav: p0 >= 0.5 ? 0 : 1, end: g.plays.length ? g.plays[g.plays.length - 1]![0] : tl[tl.length - 1]!.ts }
}

const buy = (side: 0 | 1, ask: number) => ({ side, n: STAKE_USD / ask, ask, cost: STAKE_USD })
type Pos = ReturnType<typeof buy>
const settle = (G: LabGame, p: Pos): number => p.n * (G.won[p.side] - p.ask) - p.n * taker(p.ask)
const sold = (p: Pos, at: number, asMaker: boolean): number => p.n * (at - p.ask) - p.n * (taker(p.ask) + (asMaker ? maker(at) : taker(at)))
const margin = (x: Tick, s: 0 | 1): number => x.sc[s] - x.sc[s === 0 ? 1 : 0]
const SIDES = [0, 1] as const

// The first minute in [from, to) where a side meets cond: buy it, hold it.
function firstHold(G: LabGame, cond: (x: Tick, s: 0 | 1) => boolean, from = G.q1, to = G.q4): LabTrade[] {
  for (const x of G.tl) {
    if (x.ts < from || x.ts >= to) continue
    for (const s of SIDES) if (ok(x.s[s].ask) && cond(x, s)) { const p = buy(s, x.s[s].ask); return [{ pnl: settle(G, p), cost: p.cost }] }
  }
  return []
}
// Buy the underdog; at entry +X sell (a resting sell, maker) and buy the other
// side at its ask; repeat until Q4, then hold to the end or sell at the bid.
function flip(G: LabGame, x: number, holdEnd: boolean): LabTrade[] {
  const out: LabTrade[] = []
  let pos: Pos | null = null, target = 0
  for (const t of G.tl) {
    if (t.ts < G.q1) continue
    if (pos && t.s[pos.side].bidHi >= target) {
      out.push({ pnl: sold(pos, target, true), cost: pos.cost })
      const o = (1 - pos.side) as 0 | 1
      pos = null
      if (t.ts < G.q4) { const a = t.s[o].ask; if (ok(a) && a >= 0.15 && a <= 0.8) { pos = buy(o, a); target = up(a, x) } }
      continue
    }
    if (!pos && !out.length && t.ts < G.q4) for (const s of SIDES) { const a = t.s[s].ask; if (ok(a) && a >= 0.2 && a <= 0.49) { pos = buy(s, a); target = up(a, x); break } }
    if (pos && !holdEnd && t.ts >= G.q4) { out.push({ pnl: sold(pos, t.s[pos.side].bid, false), cost: pos.cost }); pos = null; break }
  }
  if (pos) out.push({ pnl: settle(G, pos), cost: pos.cost })
  return out
}
// Buy the underdog; if the other side later costs little enough that both pay
// under maxSum after fees, buy as many of it and hold both.
function lock(G: LabGame, maxSum: number): LabTrade[] {
  let pos: Pos | null = null
  for (const t of G.tl) {
    if (t.ts < G.q1) continue
    if (!pos) { if (t.ts >= G.q4) return []; for (const s of SIDES) { const a = t.s[s].ask; if (ok(a) && a >= 0.2 && a <= 0.49) { pos = buy(s, a); break } } continue }
    const a = t.s[1 - pos.side]!.ask
    if (ok(a) && pos.ask + a + taker(pos.ask) + taker(a) <= maxSum) return [{ pnl: pos.n * (1 - pos.ask - a - taker(pos.ask) - taker(a)), cost: pos.cost + pos.n * a }]
  }
  return pos ? [{ pnl: settle(G, pos), cost: pos.cost }] : []
}
// A run of `pts` unanswered points: fade buys the side run on, ride the side
// on the run. Once a quarter per side; hold, or sell at +X.
function runs(G: LabGame, pts: number, mode: 'fade' | 'ride', x = 0): LabTrade[] {
  const out: LabTrade[] = []
  const used = new Set<string>()
  G.tl.forEach((t, i) => {
    if (t.ts < G.q1 || t.ts >= G.q4) return
    const q = t.ts < G.q2 ? 1 : t.ts < G.q3 ? 2 : 3
    for (const hot of SIDES) {
      if (t.run[hot] < pts) continue
      const s = (mode === 'fade' ? 1 - hot : hot) as 0 | 1
      const a = t.s[s].ask
      if (!ok(a) || a < 0.08 || a > 0.85 || used.has(`${s}${q}`)) continue
      used.add(`${s}${q}`)
      const p = buy(s, a)
      const target = x > 0 ? up(a, x) : 0
      const hit = x > 0 && G.tl.slice(i + 1).some((y) => y.s[s].bidHi >= target)
      out.push({ pnl: hit ? sold(p, target, true) : settle(G, p), cost: p.cost })
    }
  })
  return out
}
// A buy resting at the bid instead of taking the ask: placed the first minute
// cond holds, filled at its price (as a maker) the first later minute the ask
// comes down to it, cancelled after waitMin minutes unfilled. Then held.
function restingBuy(G: LabGame, cond: (x: Tick, s: 0 | 1) => boolean, waitMin = 10): LabTrade[] {
  for (let i = 0; i < G.tl.length; i++) {
    const x = G.tl[i]!
    if (x.ts < G.q1 || x.ts >= G.q4) continue
    for (const s of SIDES) {
      if (!ok(x.s[s].ask) || !ok(x.s[s].bid) || !cond(x, s)) continue
      const b = x.s[s].bid
      const fill = G.tl.slice(i + 1).find((y) => y.ts - x.ts <= waitMin * 60 && y.s[s].ask <= b)
      if (!fill) return []
      const n = STAKE_USD / b
      return [{ pnl: n * (G.won[s] - b) - n * maker(b), cost: STAKE_USD }]
    }
  }
  return []
}
// Before the tip, at the last price: the side bought held to the end.
function pregame(G: LabGame, pick: 'favorite' | 'underdog'): LabTrade[] {
  const x = G.tl.filter((t) => t.ts <= G.q1).pop()
  if (!x) return []
  const s = (pick === 'favorite' ? G.preFav : 1 - G.preFav) as 0 | 1
  if (!ok(x.s[s].ask)) return []
  const p = buy(s, x.s[s].ask)
  return [{ pnl: settle(G, p), cost: p.cost }]
}
// The leader late: in the fourth quarter with `secs` or less on the game
// clock (or overtime), the side at lo to hi with a lead of `lead` or more.
function closer(G: LabGame, lo: number, hi: number, lead: number, secs: number): LabTrade[] {
  return firstHold(G, (x, s) => x.period >= 4 && x.clockS <= secs && margin(x, s) >= lead && band(lo, hi)(x, s), G.q4, Infinity)
}
const band = (lo: number, hi: number) => (x: Tick, s: 0 | 1): boolean => x.s[s].ask >= lo && x.s[s].ask <= hi

export const STRATEGIES: { name: string; run: (G: LabGame) => LabTrade[] }[] = [
  { name: 'Underdog 20-49c, first look Q1-Q3, hold', run: (G) => firstHold(G, band(0.2, 0.49)) },
  { name: 'Underdog 20-49c from Q3, hold', run: (G) => firstHold(G, band(0.2, 0.49), G.q3) },
  { name: 'Underdog 10-19c, hold', run: (G) => firstHold(G, band(0.1, 0.19)) },
  { name: 'Pregame underdog at 20-49c in game, hold', run: (G) => firstHold(G, (x, s) => s !== G.preFav && band(0.2, 0.49)(x, s)) },
  { name: 'Pregame favorite fallen to 20-49c, hold', run: (G) => firstHold(G, (x, s) => s === G.preFav && band(0.2, 0.49)(x, s)) },
  { name: 'Team down 10+ in Q1-Q3, hold', run: (G) => firstHold(G, (x, s) => margin(x, s) <= -10 && x.s[s].ask >= 0.05) },
  { name: 'Pregame favorite down 10+, hold', run: (G) => firstHold(G, (x, s) => s === G.preFav && margin(x, s) <= -10 && x.s[s].ask >= 0.05) },
  { name: 'Favorite 65-85c in Q1-Q3 (confident picks style), hold', run: (G) => firstHold(G, band(0.65, 0.85)) },
  { name: 'Flip at +10%, other side each time', run: (G) => flip(G, 0.1, true) },
  { name: 'Flip at +30%, other side each time', run: (G) => flip(G, 0.3, true) },
  { name: 'Flip at +50%, other side each time', run: (G) => flip(G, 0.5, true) },
  { name: 'Lock both sides under 95c', run: (G) => lock(G, 0.95) },
  { name: 'Fade a 10-0 run, hold', run: (G) => runs(G, 10, 'fade') },
  { name: 'Fade a 10-0 run, sell +20%', run: (G) => runs(G, 10, 'fade', 0.2) },
  { name: 'Ride a 10-0 run, hold', run: (G) => runs(G, 10, 'ride') },
  { name: 'Ride a 10-0 run, sell +10%', run: (G) => runs(G, 10, 'ride', 0.1) },
  { name: 'Underdog 20-49c, resting buy at the bid, hold', run: (G) => restingBuy(G, band(0.2, 0.49)) },
  { name: 'Favorite 65-85c, resting buy at the bid, hold', run: (G) => restingBuy(G, band(0.65, 0.85)) },
  { name: 'Pregame favorite at the tip, hold', run: (G) => pregame(G, 'favorite') },
  { name: 'Pregame underdog at the tip, hold', run: (G) => pregame(G, 'underdog') },
  { name: 'Leader 80-97c up 5+, last 4 minutes, hold', run: (G) => closer(G, 0.8, 0.97, 5, 240) },
  { name: 'Leader 85-97c up 8+, last 8 minutes, hold', run: (G) => closer(G, 0.85, 0.97, 8, 480) },
  { name: 'Leader 90-97c, any lead, Q4, hold', run: (G) => closer(G, 0.9, 0.97, 1, 720) }
]

export interface LabScore { name: string; games: number; trades: number; won: number; worstUsd: number; pnlUsd: number; perGame: number; roi: number; z: number; firstHalf: number; secondHalf: number; last30: number; verdict: 'passes the bar' | 'losing' | 'even' | 'too early' }
// One strategy over the games, judged per game (a game's trades settle
// together), with the season split at its middle day.
export function score(name: string, run: (G: LabGame) => LabTrade[], games: LabGame[]): LabScore | null {
  const per = games.map((G) => { const t = run(G); return { G, n: t.length, won: t.filter((x) => x.pnl > 0).length, worst: Math.min(0, ...t.map((x) => x.pnl)), pnl: t.reduce((s, x) => s + x.pnl, 0), cost: t.reduce((s, x) => s + x.cost, 0) } }).filter((x) => x.n)
  const n = per.length
  if (n < 10) return null
  const tot = per.reduce((s, x) => s + x.pnl, 0), cost = per.reduce((s, x) => s + x.cost, 0)
  const mean = tot / n
  const sd = Math.sqrt(per.reduce((s, x) => s + (x.pnl - mean) ** 2, 0) / (n - 1))
  const z = sd > 0 ? mean / (sd / Math.sqrt(n)) : 0
  const days = [...new Set(per.map((x) => x.G.day))].sort()
  const mid = days[Math.floor(days.length / 2)]!
  const firstHalf = per.filter((x) => x.G.day < mid).reduce((s, x) => s + x.pnl, 0)
  const secondHalf = tot - firstHalf
  const last30 = per.slice().sort((a, b) => a.G.day.localeCompare(b.G.day)).slice(-30).reduce((s, x) => s + x.pnl, 0)
  const verdict = n < BAR.games ? 'too early' : z >= BAR.z && firstHalf > 0 && secondHalf > 0 ? 'passes the bar' : z <= -BAR.z ? 'losing' : 'even'
  return { name, games: n, trades: per.reduce((s, x) => s + x.n, 0), won: per.reduce((s, x) => s + x.won, 0), worstUsd: Math.min(...per.map((x) => x.worst)), pnlUsd: tot, perGame: mean, roi: cost ? tot / cost : 0, z, firstHalf, secondHalf, last30, verdict }
}

const usd = (v: number, d = 0): string => `${v < 0 ? '-' : '+'}$${Math.abs(v).toFixed(d)}`
export function labSection(games: LabGame[]): string {
  const days = games.map((g) => g.day).sort()
  const scores = STRATEGIES.map((s) => score(s.name, s.run, games)).filter((s): s is LabScore => s !== null).sort((a, b) => b.perGame - a.perGame)
  const passing = scores.filter((s) => s.verdict === 'passes the bar')
  const out = ['## Strategy lab: in game NBA moneylines, whole season', '']
  out.push(`${games.length} regular season games, ${days[0] ?? ''} to ${days[days.length - 1] ?? ''}, replayed on Kalshi's minute prices for both teams at $${STAKE_USD} an entry, the real ask in and the bid or a resting sell out, both fees paid. The bar for paper is ${BAR.games} games, z of ${BAR.z} or more, and profit in both halves of the season. ${passing.length ? `Passing it now: ${passing.map((s) => s.name).join('; ')}.` : 'Nothing passes it.'}`, '')
  out.push('| Strategy | Games | Trades | Won | Worst trade | P&L | Per game | ROI | z | First half / second half | Last 30 games | Verdict |', '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const s of scores) out.push(`| ${s.name} | ${s.games} | ${s.trades} | ${s.won} | ${usd(s.worstUsd, 2)} | ${usd(s.pnlUsd)} | ${usd(s.perGame, 2)} | ${(s.roi * 100).toFixed(1)}% | ${s.z.toFixed(1)} | ${usd(s.firstHalf)} / ${usd(s.secondHalf)} | ${usd(s.last30)} | ${s.verdict} |`)
  return out.join('\n')
}
