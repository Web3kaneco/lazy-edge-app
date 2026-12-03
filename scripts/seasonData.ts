// The season the strategy lab replays, kept up to date in
// reports/nightly/season: every settled Kalshi NBA game market, ESPN's play
// times and score, and Kalshi's minute prices for both teams. Public reads
// only; each run fetches only what is new since the last.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LabCandle, LabGameInput, LabPlay } from '../src/main/report/lab'

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
async function get<T>(url: string, tries = 5): Promise<T | null> {
  for (let a = 0; a < tries; a++) {
    await pause(a ? 2000 * a : 220)
    try {
      const res = await fetch(url)
      if (res.status === 429 || res.status >= 500) continue
      return res.ok ? await res.json() as T : null
    } catch { /* try again */ }
  }
  return null
}
const MONTHS = 'JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC'
const dateOf = (code: string): string | null => {
  const m = /^(\d{2})([A-Z]{3})(\d{2})/.exec(code)
  return m ? `20${m[1]}-${String(MONTHS.indexOf(m[2]!) / 3 + 1).padStart(2, '0')}-${m[3]}` : null
}
// ESPN's team codes where Kalshi's differ.
const ALIAS: Record<string, string> = { NY: 'NYK', GS: 'GSW', SA: 'SAS', NO: 'NOP', UTAH: 'UTA', WSH: 'WAS' }

interface KEvent { event: string; code: string; day: string; close: string; markets: { ticker: string; team: string; result: 'yes' | 'no' }[] }
interface KGame { g: string; day: string; away: string; home: string; won: [number, number]; close: string }
type Raw = { events?: { event_ticker: string; markets?: { ticker: string; result?: string; close_time: string }[] }[]; cursor?: string }

export async function seasonGames(dir: string, since: string, log: (s: string) => void = () => {}): Promise<LabGameInput[]> {
  for (const d of ['candles', 'espn']) mkdirSync(join(dir, d), { recursive: true })
  const evPath = join(dir, 'events.json'), gamesPath = join(dir, 'games.json')
  const events: KEvent[] = existsSync(evPath) ? JSON.parse(readFileSync(evPath, 'utf8')) : []
  const known = new Set(events.map((e) => e.event))
  const newest = events.map((e) => e.day).sort().pop() ?? since
  // Kalshi lists the newest first: read pages until they reach what is known.
  let cursor = ''
  for (let page = 0; page < 40; page++) {
    const b = await get<Raw>(`https://api.elections.kalshi.com/trade-api/v2/events?series_ticker=KXNBAGAME&status=settled&limit=200&with_nested_markets=true${cursor ? `&cursor=${cursor}` : ''}`)
    if (!b?.events?.length) break
    for (const e of b.events) {
      const code = e.event_ticker.split('-')[1] ?? ''
      const day = dateOf(code)
      const ms = (e.markets ?? []).filter((m) => m.result === 'yes' || m.result === 'no')
      if (!day || day < since || ms.length !== 2 || known.has(e.event_ticker)) continue
      known.add(e.event_ticker)
      events.push({ event: e.event_ticker, code, day, close: ms[0]!.close_time, markets: ms.map((m) => ({ ticker: m.ticker, team: m.ticker.split('-').pop()!, result: m.result as 'yes' | 'no' })) })
    }
    const oldest = b.events.map((e) => dateOf(e.event_ticker.split('-')[1] ?? '') ?? '9').sort()[0]!
    cursor = b.cursor ?? ''
    if (!cursor || oldest < since || oldest < newest) break
  }
  writeFileSync(evPath, JSON.stringify(events))

  const games: KGame[] = existsSync(gamesPath) ? JSON.parse(readFileSync(gamesPath, 'utf8')) : []
  const have = new Set(games.map((g) => `${g.day}|${g.away}`))
  const todo = [...new Set(events.filter((e) => !e.markets.some((m) => have.has(`${e.day}|${m.ticker}`))).map((e) => e.day))].sort()
  for (const day of todo) {
    type Sb = { events?: { id: string; competitions?: { competitors?: { homeAway: string; team?: { abbreviation?: string } }[] }[] }[] }
    const sb = await get<Sb>(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${day.replace(/-/g, '')}`)
    for (const ev of sb?.events ?? []) {
      const c = ev.competitions?.[0]?.competitors ?? []
      const team = (side: string): string => { const a = c.find((x) => x.homeAway === side)?.team?.abbreviation ?? ''; return ALIAS[a] ?? a }
      const away = team('away'), home = team('home')
      const ke = events.find((e) => e.day === day && e.code.slice(7) === away + home)
      const am = ke?.markets.find((m) => m.team === away), hm = ke?.markets.find((m) => m.team === home)
      if (ke && am && hm && !have.has(`${day}|${am.ticker}`)) {
        games.push({ g: ev.id, day, away: am.ticker, home: hm.ticker, won: [am.result === 'yes' ? 1 : 0, hm.result === 'yes' ? 1 : 0], close: ke.close })
        have.add(`${day}|${am.ticker}`)
      }
    }
  }
  writeFileSync(gamesPath, JSON.stringify(games))

  const out: LabGameInput[] = []
  let fetched = 0
  for (const G of games) {
    const ef = join(dir, 'espn', `${G.g}.json`)
    let plays: LabPlay[] | null = existsSync(ef) ? JSON.parse(readFileSync(ef, 'utf8')).plays : null
    // Files written before the game clock was kept are read again.
    if (!plays || (plays.length && plays[0]!.length < 5)) {
      type Sum = { plays?: { wallclock?: string; period?: { number?: number }; clock?: { displayValue?: string }; awayScore?: string; homeScore?: string }[] }
      const b = await get<Sum>(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${G.g}`)
      if (!b) continue
      const clock = (v = ''): number => { const [m, s] = v.includes(':') ? v.split(':') : ['0', v]; return Number(m) * 60 + (Number(s) || 0) }
      plays = (b.plays ?? []).filter((p) => p.wallclock).map((p) => [Math.floor(Date.parse(p.wallclock!) / 1000), p.period?.number ?? 0, Number(p.awayScore) || 0, Number(p.homeScore) || 0, clock(p.clock?.displayValue)] as LabPlay)
      writeFileSync(ef, JSON.stringify({ plays }))
    }
    const q: Record<number, number> = {}
    for (const [t, p] of plays) if (p >= 1 && p <= 4 && !q[p]) q[p] = t
    if (!q[1] || !q[2] || !q[3] || !q[4]) continue
    const candles = async (ticker: string): Promise<LabCandle[]> => {
      const f = join(dir, 'candles', `${ticker}.json`)
      if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'))
      const s = q[1]! - 15 * 60, e = Math.floor(Date.parse(G.close) / 1000) + 60
      type C = { candlesticks?: { end_period_ts: number; yes_ask?: { close_dollars?: string }; yes_bid?: { close_dollars?: string; high_dollars?: string } }[] }
      const b = await get<C>(`https://api.elections.kalshi.com/trade-api/v2/series/KXNBAGAME/markets/${ticker}/candlesticks?start_ts=${s}&end_ts=${e}&period_interval=1`)
      const cs = (b?.candlesticks ?? []).map((c) => ({ ts: c.end_period_ts, ask: Number(c.yes_ask?.close_dollars), bid: Number(c.yes_bid?.close_dollars), bidHi: Number(c.yes_bid?.high_dollars) }))
      if (b) { writeFileSync(f, JSON.stringify(cs)); fetched++ }
      return cs
    }
    out.push({ g: G.g, day: G.day, won: G.won as [number, number], q1: q[1]!, q2: q[2]!, q3: q[3]!, q4: q[4]!, plays, away: await candles(G.away), home: await candles(G.home) })
  }
  log(`season: ${events.length} Kalshi games, ${out.length} ready, ${fetched} price files read`)
  return out
}
