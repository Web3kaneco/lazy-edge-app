// The line tracker (shared/lines.ts): every 30 minutes before the games, each
// Kalshi rung for every NFL and NBA player prop, with Lazy Edge's chance at
// that rung, Kalshi's book and today's crowd, written to lines/<day>.jsonl.
// A rung is written again only when something moved, so the file stays small;
// scripts/lines.cjs grades the last row before each game. Read only.
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { tradingDay } from '@shared/day'
import type { Crowd } from '@shared/legrade'
import { leAtRung, nbaPropLines, nflPropRows, type LineRow, type NbaPropLine, type NflPropRow } from '@shared/lines'
import { initialKey, kalshiRungs, nameKey, NFL_PROP_SERIES } from '@shared/nflcombos'
import { lazyedge } from '../data/lazyedge'
import { nflMarketMaps } from '../data/normalize'
import { keepSample } from '../store/samples'
import type { KalshiVenue } from '../venues/kalshi'
import { nflGameCodeFrom } from './slips'

const EVERY_MS = 30 * 60_000
const FIRST_MS = 3 * 60_000
// Written again when Lazy Edge moves a point, Kalshi's mid a cent, or three
// hours pass.
const MOVE_P = 0.01
const MOVE_C = 1
const AGAIN_MS = 3 * 3_600_000

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export class LineTracker {
  private timer: ReturnType<typeof setInterval> | null = null
  private first: ReturnType<typeof setTimeout> | null = null
  private running = false
  private last = new Map<string, { at: number; le: number | null; midC: number | null }>()
  private day = ''
  status = { runs: 0, lastAt: 0, nflRungs: 0, nbaRungs: 0, written: 0, lastError: '' }

  constructor(private readonly kalshi: () => KalshiVenue, private readonly crowd: (legs: { contract: string; side: 'yes' | 'no' }[]) => Crowd | null) {}

  start(): void {
    if (this.timer) return
    this.first = setTimeout(() => void this.run(), FIRST_MS)
    this.timer = setInterval(() => void this.run(), EVERY_MS)
  }
  stop(): void {
    if (this.first) clearTimeout(this.first)
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  async run(): Promise<void> {
    if (this.running) return
    this.running = true
    const now = Date.now()
    const day = tradingDay(now)
    if (day !== this.day) { this.day = day; this.last.clear() }
    const rows: Omit<LineRow, 'bidC' | 'askC' | 'crowdYes' | 'crowdNo' | 'gamePeople'>[] = []
    try {
      rows.push(...await this.nfl(now))
      this.status.nflRungs = rows.length
      // Either sport's feed failing leaves the other's rows written.
      let nbaError = ''
      const nba = await this.nba(now).catch((err) => { nbaError = `NBA props: ${(err as Error).message.slice(0, 160)}`; return [] })
      this.status.nbaRungs = nba.length
      rows.push(...nba)
      // Kalshi's books, 100 rungs a read.
      const books = new Map<string, { bidC: number; askC: number }>()
      const tickers = [...new Set(rows.map((r) => r.ticker))]
      for (let i = 0; i < tickers.length; i += 100) {
        const got = await this.kalshi().tops(tickers.slice(i, i + 100)).catch(() => null)
        if (got) for (const [t, b] of got) books.set(t, b)
        await wait(150)
      }
      const out: string[] = []
      for (const r of rows) {
        const b = books.get(r.ticker) ?? null
        const midC = b ? (b.bidC + b.askC) / 2 : null
        const prev = this.last.get(r.ticker)
        const moved = !prev || now - prev.at > AGAIN_MS || (r.le !== null && (prev.le === null || Math.abs(r.le - prev.le) >= MOVE_P)) || (midC !== null && (prev.midC === null || Math.abs(midC - prev.midC) >= MOVE_C))
        if (!moved) continue
        const c = this.crowd([{ contract: r.ticker, side: 'yes' }])?.legs[0]
        out.push(JSON.stringify({ ...r, bidC: b?.bidC ?? null, askC: b?.askC ?? null, crowdYes: c?.people ?? 0, crowdNo: c?.otherSide ?? 0, gamePeople: c?.gamePeople ?? 0 } satisfies LineRow))
        this.last.set(r.ticker, { at: now, le: r.le, midC })
      }
      if (out.length) {
        const dir = join(app.getPath('userData'), 'lines')
        mkdirSync(dir, { recursive: true })
        appendFileSync(join(dir, `${day}.jsonl`), `${out.join('\n')}\n`)
      }
      this.status.written += out.length
      this.status.lastError = nbaError
    } catch (err) {
      this.status.lastError = (err as Error).message.slice(0, 200)
    } finally {
      this.status.runs++; this.status.lastAt = now
      // Kept where it can be looked at: from 10 to 30 December the NBA half
      // wrote nothing and nothing said so.
      keepSample('lines-read', this.status, now)
      this.running = false
    }
  }

  // Every NFL game still to kick off: Kalshi's rungs per stat, each matched to
  // the player's props row and read on its ladder.
  private async nfl(now: number): Promise<Omit<LineRow, 'bidC' | 'askC' | 'crowdYes' | 'crowdNo' | 'gamePeople'>[]> {
    const edges = await lazyedge.nflEdges().catch(() => null)
    if (!edges) return []
    const maps = nflMarketMaps(edges)
    const body = await lazyedge.nflProps().catch(() => null)
    if (!body) return []
    keepSample('nfl-props', body, now)
    const props = nflPropRows(body)
    const byGame = new Map<string, NflPropRow[]>()
    for (const p of props) byGame.set(p.game, [...(byGame.get(p.game) ?? []), p])
    const out: Omit<LineRow, 'bidC' | 'askC' | 'crowdYes' | 'crowdNo' | 'gamePeople'>[] = []
    for (const [game, rows] of byGame) {
      const code = nflGameCodeFrom(maps, game, now)
      if (!code) continue
      const kick = maps[game]?.kickoff ? Date.parse(String(maps[game]!.kickoff)) : NaN
      for (const [stat, series] of Object.entries(NFL_PROP_SERIES)) {
        const mine = rows.filter((r) => r.stat === stat)
        if (!mine.length) continue
        const markets = await this.kalshi().eventMarkets(`${series}-${code}`).catch(() => null)
        await wait(100)
        for (const k of kalshiRungs(`${series}-${code}`, markets)) {
          const row = mine.find((r) => nameKey(r.player) === nameKey(k.player)) ?? mine.find((r) => initialKey(r.player) === initialKey(k.player))
          if (!row) continue
          out.push({ at: now, sport: 'NFL', game, startsAt: Number.isFinite(kick) ? kick : null, player: row.player, stat, line: k.floor, ticker: k.ticker, le: leAtRung(row, k.floor), src: row.src, median: row.median })
        }
      }
    }
    return out
  }

  // Every NBA game still to tip (shared/lines.ts nbaPropLines). A line once
  // seen is kept until its tip: when the feed moves to another line, Kalshi's
  // price on the old one goes on being written, with no chance of ours.
  private nbaSeen = new Map<string, NbaPropLine>()
  private async nba(now: number): Promise<Omit<LineRow, 'bidC' | 'askC' | 'crowdYes' | 'crowdNo' | 'gamePeople'>[]> {
    const body = await lazyedge.nbaProps()
    const lines = nbaPropLines(body, now)
    const fresh = new Set(lines.map((l) => l.ticker))
    for (const [t, l] of this.nbaSeen) if (l.startsAt === null || l.startsAt <= now) this.nbaSeen.delete(t)
    const before = [...this.nbaSeen.values()].filter((l) => !fresh.has(l.ticker)).map((l) => ({ ...l, le: null, median: null, src: null }))
    for (const l of lines) this.nbaSeen.set(l.ticker, l)
    return [...lines, ...before].map((l) => ({ at: now, sport: 'NBA' as const, ...l }))
  }
}
