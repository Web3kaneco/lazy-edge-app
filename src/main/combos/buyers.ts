// The maker's record of its buyers (shared/buyers.ts): how often each asks for
// one parlay today, counted live, and once a day which of the busy ones have
// been beating Kalshi's prices, graded from the request log. The grade reads
// public results only, 100 markets a call and two calls a second, so it never
// crowds the bots. Files: buyers/<day>.json and buyers/list.json.
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { createGunzip } from 'node:zlib'
import { app } from 'electron'
import { tradingDay } from '@shared/day'
import { buyerRecords, buyerSkip, gradable, gradeNight, isHiddenBuyer, isSharp, MIN_A_NIGHT, type AskedParlay, type BuyerNight, type BuyerRecord, type BuyerRules, type BuyerSkip, type BuyersView } from '@shared/buyers'
import type { StreamRfq } from '../data/kalshiStream'
import type { KalshiVenue } from '../venues/kalshi'

const FIRST_MS = 5 * 60_000
const EVERY_MS = 10 * 60_000
const CALL_GAP_MS = 500
// Parlays run days ahead, so a day is graded the day after and again, for
// good, once five days old.
const FINAL_DAYS = 5
const KEEP_DAYS = 30
// About 3,400 requests a minute repeat; a parlay asked for once or twice and
// then left ten minutes is forgotten, and the list never passes this.
const ASKS_MAX = 150_000
const IDLE_MS = 10 * 60_000
const DAY_MS = 86_400_000

interface DayFile { day: string; final: boolean; people: Record<string, BuyerNight> }
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const ageDays = (day: string, today: string): number => Math.round((Date.parse(today) - Date.parse(day)) / DAY_MS)

export class BuyerBook {
  private timer: ReturnType<typeof setInterval> | null = null
  private first: ReturnType<typeof setTimeout> | null = null
  private busy = false
  private days = new Map<string, DayFile>()
  private sharp = new Map<string, BuyerRecord>()
  private blocked = new Set<string>()
  private allowed = new Set<string>()
  private asks = new Map<string, { id: string; n: number; at: number; legs: string }>()
  private often: { at: number; rows: { id: string; n: number; legs: string }[] } = { at: 0, rows: [] }
  private today = ''
  private hidden = 0
  private asked = 0
  private problem: string | null = null

  constructor(private readonly kalshi: () => Pick<KalshiVenue, 'settlements'>, private readonly gapMs = CALL_GAP_MS) { this.load() }

  private dir = (): string => join(app.getPath('userData'), 'buyers')
  private save(name: string, v: unknown): void {
    mkdirSync(this.dir(), { recursive: true })
    const f = join(this.dir(), name)
    writeFileSync(`${f}.tmp`, JSON.stringify(v))
    renameSync(`${f}.tmp`, f)
  }
  private load(): void {
    try {
      if (!existsSync(this.dir())) return
      for (const f of readdirSync(this.dir()).filter((x) => /^\d{4}-\d\d-\d\d\.json$/.test(x)).sort().slice(-KEEP_DAYS)) {
        try { const d = JSON.parse(readFileSync(join(this.dir(), f), 'utf8')) as DayFile; if (d.day && d.people) this.days.set(d.day, d) } catch { /* graded again */ }
      }
      const list = join(this.dir(), 'list.json')
      if (existsSync(list)) {
        const l = JSON.parse(readFileSync(list, 'utf8')) as { blocked?: string[]; allowed?: string[] }
        this.blocked = new Set(l.blocked ?? []); this.allowed = new Set(l.allowed ?? [])
      }
    } catch (err) { this.problem = `The buyer list could not be read: ${(err as Error).message.slice(0, 120)}` }
    this.rank()
  }
  private rank(): void {
    const today = tradingDay(Date.now())
    const recent = [...this.days.values()].filter((d) => ageDays(d.day, today) <= KEEP_DAYS)
    this.sharp = new Map(buyerRecords(recent.map((d) => d.people)).filter(isSharp).map((r) => [r.id, r]))
  }

  start(): void {
    if (this.timer) return
    this.first = setTimeout(() => void this.gradeNext(), FIRST_MS)
    this.timer = setInterval(() => void this.gradeNext(), EVERY_MS)
  }
  stop(): void {
    if (this.first) clearTimeout(this.first)
    if (this.timer) clearInterval(this.timer)
    this.first = this.timer = null
  }

  // Every sports request, hundreds a second, so this only counts.
  saw(r: Pick<StreamRfq, 'creatorId' | 'market' | 'legs'>, now = Date.now()): void {
    const day = tradingDay(now)
    if (day !== this.today) { this.today = day; this.asks.clear(); this.often = { at: 0, rows: [] }; this.hidden = 0; this.asked = 0 }
    this.asked++
    if (isHiddenBuyer(r.creatorId)) { this.hidden++; return }
    const key = `${r.creatorId}|${r.market}`
    const x = this.asks.get(key)
    if (x) {
      x.n++; x.at = now
      if (!x.legs && x.n >= 5) x.legs = r.legs.map((l) => `${l.side === 'no' ? 'NO ' : ''}${l.contract}`).join(' + ')
      return
    }
    if (this.asks.size >= ASKS_MAX) this.forget(now)
    this.asks.set(key, { id: r.creatorId, n: 1, at: now, legs: '' })
  }
  // Down to four fifths full in one go, so the list is not walked again for
  // every request that follows: the idle ones asked once or twice, then any
  // asked once or twice, then the oldest.
  private forget(now: number): void {
    const room = ASKS_MAX * 0.8
    const drop = (may: (x: { n: number; at: number }) => boolean): void => {
      for (const [k, x] of this.asks) { if (this.asks.size <= room) return; if (may(x)) this.asks.delete(k) }
    }
    drop((x) => x.n <= 2 && now - x.at > IDLE_MS); drop((x) => x.n <= 2); drop(() => true)
  }

  skip(id: string, market: string, s: BuyerRules): BuyerSkip | null {
    return buyerSkip(id, { blocked: this.blocked.has(id), allowed: this.allowed.has(id), sharp: this.sharp.has(id), asks: this.asks.get(`${id}|${market}`)?.n ?? 0 }, s)
  }

  // Set by hand on the screen: never sell to this buyer, always, or by the rules.
  mark(id: string, how: 'block' | 'allow' | 'rules'): void {
    if (!/^[0-9a-zA-Z_-]{8,128}$/.test(id) || isHiddenBuyer(id)) throw new Error('That is not a buyer the app can block by ID.')
    this.blocked.delete(id); this.allowed.delete(id)
    if (how === 'block') this.blocked.add(id)
    if (how === 'allow') this.allowed.add(id)
    this.save('list.json', { blocked: [...this.blocked], allowed: [...this.allowed] })
  }

  view(s: BuyerRules): BuyersView {
    // Picked out at most every five seconds: the screen asks once a second.
    if (Date.now() - this.often.at > 5000) this.often = { at: Date.now(), rows: [...this.asks.values()].filter((x) => x.n >= 5).sort((a, b) => b.n - a.n) }
    const often = this.often.rows
    return {
      hidden: this.hidden, asked: this.asked,
      sharps: [...this.sharp.values()].sort((a, b) => b.score - a.score).slice(0, 50).map((r) => ({ ...r, allowed: this.allowed.has(r.id) })),
      blocked: [...this.blocked],
      repeats: often.slice(0, 10).map((x) => ({ id: x.id, asks: x.n, legs: x.legs, blocked: this.blocked.has(x.id), allowed: this.allowed.has(x.id) })),
      overLimit: s.repeatLimit > 0 ? often.filter((x) => x.n > s.repeatLimit).length : 0,
      days: this.days.size, problem: this.problem
    }
  }

  // The newest day of requests not yet graded, one a turn.
  async gradeNext(now = Date.now()): Promise<string | null> {
    if (this.busy) return null
    this.busy = true
    try {
      const today = tradingDay(now)
      const dir = join(app.getPath('userData'), 'requests')
      if (!existsSync(dir)) return null
      const have = new Set(readdirSync(dir))
      const days = [...new Set([...have].flatMap((f) => f.match(/^(\d{4}-\d\d-\d\d)\.jsonl(?:\.gz)?$/)?.[1] ?? []))].sort().reverse()
      const day = days.find((d) => { const age = ageDays(d, today); const got = this.days.get(d); return age >= 1 && age <= KEEP_DAYS && (!got || (!got.final && age >= FINAL_DAYS)) })
      if (!day) return null
      // The plain file first: beside it a .gz may still be being written.
      const file = join(dir, have.has(`${day}.jsonl`) ? `${day}.jsonl` : `${day}.jsonl.gz`)
      const people = await this.gradeDay(file)
      const d: DayFile = { day, final: ageDays(day, today) >= FINAL_DAYS, people }
      this.save(`${day}.json`, d)
      this.days.set(day, d)
      this.rank()
      this.problem = null
      return day
    } catch (err) {
      this.problem = `Grading buyers failed and is tried again in ten minutes: ${(err as Error).message.slice(0, 120)}`
      return null
    } finally { this.busy = false }
  }

  private async read(file: string, each: (r: AskedParlay) => void): Promise<void> {
    const raw = createReadStream(file)
    const input = file.endsWith('.gz') ? raw.pipe(createGunzip()) : raw
    raw.on('error', (e) => { if (input !== raw) input.destroy(e) })
    let n = 0
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      try { each(JSON.parse(line) as AskedParlay) } catch { /* a torn line */ }
      // Room for the bots between reads.
      if (++n % 1000 === 0) await new Promise((res) => setImmediate(res))
    }
  }
  private async gradeDay(file: string): Promise<Record<string, BuyerNight>> {
    const count = new Map<string, number>()
    await this.read(file, (r) => { if (gradable(r)) count.set(r.creator, (count.get(r.creator) ?? 0) + 1) })
    const rows: AskedParlay[] = []
    await this.read(file, (r) => { if ((count.get(r.creator) ?? 0) >= MIN_A_NIGHT && gradable(r)) rows.push({ creator: r.creator, market: r.market, legs: r.legs }) })
    const need = [...new Set(rows.flatMap((r) => r.legs.map(([c]) => c)))]
    const results = new Map<string, unknown>()
    for (let i = 0; i < need.length; i += 100) {
      for (const [t, v] of await this.kalshi().settlements(need.slice(i, i + 100))) results.set(t, v)
      await wait(this.gapMs)
    }
    return gradeNight(rows, results)
  }
}
