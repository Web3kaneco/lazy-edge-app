// npm run nightly -- [day] [data folder]
//
// Writes reports/nightly/<day>.md from the app's own records on this
// computer: the ledger, the passed over plays and the arb scans. Kalshi's
// public market reads settle the passed over plays; nothing else leaves this
// computer, and nothing is placed or changed. The day defaults to last night's
// trading day; the folder to %APPDATA%\Lazy Edge.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tradingDay } from '@shared/day'
import { buildGame, labSection } from '../src/main/report/lab'
import { seasonGames } from './seasonData'
import { missedContract, nightlyReport, type GameLines, type NightArbLine, type NightMissed, type NightNote, type NightSkip, type NightTicket } from '../src/main/report/nightly'

const day = process.argv[2] && /^\d{4}-\d{2}-\d{2}$/.test(process.argv[2]) ? process.argv[2] : tradingDay(Date.now() - 86_400_000)
const root = process.argv[3] ?? process.env.LAZY_EDGE_DATA ?? join(process.env.APPDATA ?? '', 'Lazy Edge')
const outDir = resolve(process.cwd(), 'reports', 'nightly')
mkdirSync(outDir, { recursive: true })

function lines<T>(path: string): T[] {
  if (!existsSync(path)) return []
  const out: T[] = []
  for (const l of readFileSync(path, 'utf8').split('\n')) { if (!l) continue; try { out.push(JSON.parse(l)) } catch { /* a torn line */ } }
  return out
}
const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort() : [])

const latest = new Map<string, NightTicket>()
const skips: NightSkip[] = []
const notes: NightNote[] = []
for (const f of files(join(root, 'ledger'))) {
  for (const e of lines<{ type: string; ticket?: NightTicket } & NightSkip & NightNote>(join(root, 'ledger', f))) {
    if (e.type === 'ticket' && e.ticket) latest.set(e.ticket.id, e.ticket)
    else if (e.type === 'skip') skips.push({ at: e.at, botId: e.botId, gate: e.gate, detail: e.detail })
    else if (e.type === 'note') notes.push({ at: e.at, botId: e.botId, text: e.text })
  }
}
const missed: Record<string, NightMissed[]> = {}
for (const f of files(join(root, 'missed'))) missed[f.slice(0, 10)] = lines<NightMissed & { type?: string }>(join(root, 'missed', f)).filter((r) => r.type !== 'combo' && r.play)
// Arb files are by UTC day: the trading day runs into the next UTC date.
const next = new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
const arbs = [day, next].flatMap((d) => lines<NightArbLine>(join(root, 'arbs', `${d}.jsonl`))).filter((a) => tradingDay(Date.parse(a.at)) === day)

// Kalshi's settled side for every passed over contract, kept between runs.
const cachePath = join(outDir, 'kalshi-results.json')
const results: Record<string, 'yes' | 'no'> = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {}
const MONTHS = 'JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC'
// 99FEB02 in a ticker is the game's date; one after the report day cannot have settled.
const gameDate = (ticker: string): string | null => {
  const m = /-(\d{2})([A-Z]{3})(\d{2})/.exec(ticker)
  if (!m) return null
  const mo = MONTHS.indexOf(m[2]!) / 3 + 1
  return mo > 0 ? `20${m[1]}-${String(mo).padStart(2, '0')}-${m[3]}` : null
}
const want = new Set<string>()
for (const [d, rs] of Object.entries(missed)) if (d <= day) for (const r of rs) { const c = missedContract(r); if (c && !results[c.contract] && (gameDate(c.contract) ?? '9') <= day) want.add(c.contract) }
const todo = [...want]
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
for (let i = 0; i < todo.length; i += 100) {
  const batch = todo.slice(i, i + 100)
  try {
    // Kalshi's public reads allow a few a second; a 429 waits and tries again.
    let res: Response | null = null
    for (let attempt = 0; attempt < 5; attempt++) {
      await pause(attempt ? 2000 * attempt : 300)
      res = await fetch(`https://api.elections.kalshi.com/trade-api/v2/markets?limit=200&tickers=${batch.map(encodeURIComponent).join(',')}`)
      if (res.status !== 429) break
    }
    if (!res || !res.ok) { console.error(`Kalshi ${res?.status} on results batch ${i / 100 + 1}`); continue }
    const body = await res.json() as { markets?: { ticker: string; result?: string }[] }
    for (const m of body.markets ?? []) { const r = String(m.result ?? '').toLowerCase(); if (r === 'yes' || r === 'no') results[m.ticker] = r }
  } catch (err) { console.error(`results batch ${i / 100 + 1}: ${(err as Error).message}`) }
  if (i && i % 2000 === 0) console.error(`  results ${i} of ${todo.length}`)
}
// An NBA moneyline passed over names only away or home. Its game's Kalshi
// code comes from any other Kalshi ticker seen on that game, and the two
// team markets from Kalshi's event read.
const linesPath = join(outDir, 'kalshi-game-lines.json')
const gameLines: GameLines = existsSync(linesPath) ? JSON.parse(readFileSync(linesPath, 'utf8')) : {}
const codeOf = new Map<string, string>()
const noteCode = (gameId: string, ticker: string): void => { const m = /^KXNBA[A-Z]+-(\d{2}[A-Z]{3}\d{2}[A-Z]+)/.exec(ticker); if (m && !codeOf.has(gameId)) codeOf.set(gameId, m[1]!) }
for (const t of latest.values()) if (t.signalKey?.startsWith('nba:') && t.gameId) noteCode(t.gameId, t.contract)
const mlGames = new Set<string>()
for (const [d, rs] of Object.entries(missed)) if (d <= day) for (const r of rs) {
  const parts = r.signalKey.split(':')
  if (parts[0] !== 'nba') continue
  const kx = parts.find((p) => p.startsWith('KX'))
  if (kx) noteCode(parts[1]!, kx)
  else if (parts[2] === 'MONEYLINE') mlGames.add(parts[1]!)
}
for (const g of mlGames) {
  const code = codeOf.get(g)
  if (gameLines[g] || !code || (gameDate(`-${code}`) ?? '9') > day) continue
  try {
    await pause(300)
    const res = await fetch(`https://api.elections.kalshi.com/trade-api/v2/markets?event_ticker=KXNBAGAME-${code}`)
    if (!res.ok) continue
    const body = await res.json() as { markets?: { ticker: string; result?: string }[] }
    const teams = code.slice(7)
    const ms = body.markets ?? []
    const suffix = (t: string): string => t.split('-').pop() ?? ''
    const away = ms.find((m) => teams.startsWith(suffix(m.ticker)))
    const home = ms.find((m) => m !== away && teams.endsWith(suffix(m.ticker)))
    if (away && home) gameLines[g] = { away: away.ticker, home: home.ticker }
    for (const m of ms) { const r = String(m.result ?? '').toLowerCase(); if (r === 'yes' || r === 'no') results[m.ticker] = r }
  } catch { /* graded next run */ }
}
writeFileSync(linesPath, JSON.stringify(gameLines))
writeFileSync(cachePath, JSON.stringify(results))

let md = nightlyReport({ day, tickets: [...latest.values()], skips, notes, missed, arbs, results, lines: gameLines })

// The strategy lab over the regular season so far, up to the report's night.
const SEASON_START = '2026-10-20'
try {
  const inputs = await seasonGames(join(outDir, 'season'), SEASON_START, (s) => console.error(s))
  const games = inputs.filter((g) => g.day >= SEASON_START && g.day <= day).map(buildGame).filter((g): g is NonNullable<typeof g> => g !== null)
  md += `\n\n${labSection(games)}\n`
} catch (err) {
  md += `\n\n## Strategy lab\n\nNot run tonight: ${(err as Error).message}\n`
}
const outPath = join(outDir, `${day}.md`)
writeFileSync(outPath, md)
console.log(`${outPath}: ${latest.size} tickets, ${skips.length} skips, ${Object.values(missed).flat().length} passed over lines, ${todo.length} results read, ${Object.keys(results).length} cached`)
