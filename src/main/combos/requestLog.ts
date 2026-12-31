// Every NFL and NBA combo request on Kalshi, written down whether or not the
// maker is on (2026-12-09: "use the data to find better parlays
// for us ... how can we recognize that"; 2026-12-10: "track everything this is
// the data we need to make everything better"). Each line says who asked, the
// legs, the size, and each leg's Kalshi mid at that moment, so a request can be
// graded after the games against what its legs cost: which kinds of parlays
// and which requesters hit more often than their price (scripts/grade-requests.cjs).
// Read only; it places nothing.
import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { app } from 'electron'
import { tradingDay } from '@shared/day'
import { isSportsLeg } from '@shared/maker'
import type { Crowd } from '@shared/legrade'
import type { KalshiStream, StreamRfq } from '../data/kalshiStream'
import type { KalshiVenue } from '../venues/kalshi'

const FLUSH_MS = 5000
// When Kalshi's websocket is not sending requests, Kalshi's open request list
// is read this often instead.
const POLL_MS = 2500
const REPEAT_MS = 30 * 60_000
// 2026-12-10: about 6,000 lines an hour after the repeats, 60 MB a day; the
// old 5,000 an hour dropped requests at the busiest times.
// 250 a minute fills 250,000 by late evening; this covers a whole trading day.
const DAY_CAP = 400_000
// Spread evenly, a minute at a time: on 2026-12-10 an hourly cap of 15,000
// filled in three minutes after a restart, leaving the rest of the hour
// unwritten.
const MINUTE_CAP = 250
// Every combo's count of different requesters, kept whole even when a line is
// capped, so a slip copied by thousands is seen at its real size. Combos asked
// by two or fewer, untouched for 30 minutes, are dropped to keep it small;
// the 1,000 most asked are written every 5 minutes to requests/<day>-popular.json.
const POPULAR_EVERY_MS = 5 * 60_000
const POPULAR_KEEP = 1000
// Legs the live stream has no price for (most player props) are
// read from Kalshi in batches of 100, each price kept a minute. A line waits
// at most this long for them, then is written with what it has.
const PRICE_EVERY_MS = 2000
const PRICE_KEEP_MS = 60_000
const PRICE_WAIT_MS = 20_000
// Days before yesterday are kept compressed (about a tenth the size).
const RAW_DAYS = 2

// The most different requesters counted per leg and per game; past it the
// count reads as at least this many.
const LEG_PEOPLE_CAP = 50_000
const GAME_PEOPLE_CAP = 300_000
// KXNFLPASSYDS-99JAN10MINNE-MINGPLAYER8-250 is game 99JAN10MINNE.
const gameOf = (contract: string): string => contract.split('-')[1] ?? contract
const legsKey = (legs: { contract: string; side: string }[]): string => legs.map((l) => `${l.contract}:${l.side}`).sort().join('+')

interface Waiting { at: number; row: Record<string, unknown>; legs: [string, 'yes' | 'no', number | null][] }

export class RequestLog {
  private lines: string[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private poller: ReturnType<typeof setInterval> | null = null
  private pricer: ReturnType<typeof setInterval> | null = null
  private polling = false
  private pricing = false
  private seen = new Set<string>()
  private waiting: Waiting[] = []
  private prices = new Map<string, { at: number; bidC: number; askC: number }>()
  // Every sports request once, for the buyer list (combos/buyers.ts).
  onRequest: ((r: StreamRfq) => void) | null = null
  // How many sports requests were written today, and from where.
  count = { live: 0, polled: 0 }

  constructor(private readonly stream: KalshiStream, private readonly kalshi: () => KalshiVenue) {}

  start(): void {
    if (this.timer) return
    this.stream.onRfq((r) => this.add(r, 'live'))
    this.timer = setInterval(() => this.flush(), FLUSH_MS)
    this.poller = setInterval(() => void this.poll(), POLL_MS)
    this.pricer = setInterval(() => void this.price(), PRICE_EVERY_MS)
    void this.compressOld()
    void this.rebuild()
  }

  stop(): void {
    for (const w of this.waiting) this.lines.push(JSON.stringify({ ...w.row, legs: w.legs }))
    this.waiting = []
    this.flush()
    this.savePopular()
    for (const t of [this.timer, this.poller, this.pricer]) if (t) clearInterval(t)
    this.timer = null
    this.poller = null
    this.pricer = null
  }

  // What the reader is doing, written once a minute to requests/status.json,
  // so an empty log says why.
  private status = { polls: 0, lastPollAt: 0, lastPollRfqs: 0, rfqsRead: 0, sportsKept: 0, repeats: 0, capped: 0, written: 0, pricedLegs: 0, unpricedLegs: 0, priceReads: 0, popularTracked: 0, lastError: '' as string, savedAt: 0 }
  private async poll(): Promise<void> {
    if (this.polling || this.stream.rfqsLive() || !this.kalshi().configured()) return
    this.polling = true
    try {
      const rs = await this.kalshi().openRfqs()
      this.status.polls++; this.status.lastPollAt = Date.now(); this.status.lastPollRfqs = rs.length; this.status.rfqsRead += rs.length; this.status.lastError = ''
      for (const r of rs) this.add(r, 'polled')
    } catch (err) { this.status.lastError = (err as Error).message.slice(0, 200) }
    this.polling = false
    if (Date.now() - this.status.savedAt > 60_000) this.saveStatus()
  }
  private saveStatus(): void {
    this.status.savedAt = Date.now()
    try {
      mkdirSync(join(app.getPath('userData'), 'requests'), { recursive: true })
      writeFileSync(join(app.getPath('userData'), 'requests', 'status.json'), JSON.stringify({ ...this.status, at: new Date().toISOString(), live: this.count.live, polled: this.count.polled, streamLive: this.stream.rfqsLive(), waiting: this.waiting.length }, null, 1))
    } catch { /* next minute */ }
  }

  // A leg's mid in cents on the side asked for, from the live prices or a
  // recent batch read, or null.
  private midC(contract: string, side: 'yes' | 'no'): number | null {
    const live = this.stream.top(contract)
    const read = this.prices.get(contract)
    const t = live && live.bidC !== null && live.askC !== null && live.askC >= live.bidC ? { bidC: live.bidC, askC: live.askC } : read && Date.now() - read.at < PRICE_KEEP_MS ? read : null
    if (!t) return null
    const mid = Math.round(((t.bidC + t.askC) / 2) * 100) / 100
    return side === 'yes' ? mid : Math.round((100 - mid) * 100) / 100
  }

  // One line per requester and combo every 30 minutes, at most HOUR_CAP an
  // hour and DAY_CAP a day (2026-12-09: about 490,000 NFL and NBA requests came
  // in 75 minutes, nearly all the same few combos asked again and again).
  // Repeats and capped requests are counted, not written.
  private lastWritten = new Map<string, number>()
  private day = ''
  private written = 0
  private minute = 0
  private minuteWritten = 0
  private popular = new Map<string, { creators: Set<string>; requests: number; firstAt: number; lastAt: number; legs: [string, 'yes' | 'no'][] }>()
  private popularAt = 0
  // Today's crowd (2026-12-10: "the percentage we see coming in,
  // like tons of people taking this combo"): the different requesters asking
  // for any combo with each leg, and with any leg on each game, and the
  // market of each combo three or more have asked for, by its legs. Rebuilt
  // from today's file after a restart, so the counts survive an install.
  private legPeople = new Map<string, Set<string>>()
  private gamePeople = new Map<string, Set<string>>()
  private comboByLegs = new Map<string, string>()
  private crowdSince = 0
  private countPeople(creator: string, legs: { contract: string; side: 'yes' | 'no' }[]): void {
    const games = new Set<string>()
    for (const l of legs) {
      const k = `${l.contract}:${l.side}`
      let s = this.legPeople.get(k)
      if (!s) { s = new Set(); this.legPeople.set(k, s) }
      if (s.size < LEG_PEOPLE_CAP) s.add(creator)
      games.add(gameOf(l.contract))
    }
    for (const g of games) {
      let s = this.gamePeople.get(g)
      if (!s) { s = new Set(); this.gamePeople.set(g, s) }
      if (s.size < GAME_PEOPLE_CAP) s.add(creator)
    }
  }
  // Read by the Combos screen for each card it shows.
  crowd(legs: { contract: string; side: 'yes' | 'no' }[]): Crowd | null {
    if (!this.crowdSince) return null
    const market = this.comboByLegs.get(legsKey(legs))
    return {
      legs: legs.map((l) => ({
        people: this.legPeople.get(`${l.contract}:${l.side}`)?.size ?? 0,
        otherSide: this.legPeople.get(`${l.contract}:${l.side === 'yes' ? 'no' : 'yes'}`)?.size ?? 0,
        gamePeople: this.gamePeople.get(gameOf(l.contract))?.size ?? 0
      })),
      combo: market ? this.popular.get(market)?.creators.size ?? 0 : 0,
      since: this.crowdSince
    }
  }
  // Today's file read back once at start, a few thousand lines at a time so
  // the app stays responsive.
  private async rebuild(): Promise<void> {
    const day = tradingDay(Date.now())
    const file = join(app.getPath('userData'), 'requests', `${day}.jsonl`)
    this.crowdSince = Date.now()
    if (!existsSync(file)) return
    try {
      const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity })
      let n = 0
      for await (const line of rl) {
        if (tradingDay(Date.now()) !== day) break
        try {
          const r = JSON.parse(line) as { creator?: string; market?: string; legs?: [string, 'yes' | 'no', unknown][]; at?: number }
          if (!r.creator || !r.market || !Array.isArray(r.legs)) continue
          const legs = r.legs.map(([contract, side]) => ({ contract, side }))
          this.countPeople(r.creator, legs)
          this.countCombo(r.creator, r.market, legs, r.at ?? Date.now())
        } catch { /* a torn line */ }
        if (++n % 5000 === 0) await new Promise((res) => setImmediate(res))
      }
      this.crowdSince = Math.min(this.crowdSince, Date.parse(`${day}T09:00:00Z`))
    } catch { /* the live counts go on */ }
  }
  private add(r: StreamRfq, via: 'live' | 'polled'): void {
    if (r.legs.length < 2 || r.legs.length > 12 || !r.legs.every((l) => isSportsLeg(l.contract))) return
    if (this.seen.has(r.id)) return
    this.seen.add(r.id)
    this.onRequest?.(r)
    this.count[via]++
    this.status.sportsKept++
    const day = tradingDay(Date.now())
    if (day !== this.day) {
      if (this.day) { this.savePopular(); void this.compressOld(); this.legPeople.clear(); this.gamePeople.clear(); this.comboByLegs.clear(); this.popular.clear(); this.crowdSince = Date.now() }
      this.day = day; this.written = 0; this.lastWritten.clear()
    }
    this.tally(r)
    const minute = Math.floor(Date.now() / 60_000)
    if (minute !== this.minute) { this.minute = minute; this.minuteWritten = 0 }
    const key = `${r.creatorId}|${r.market}`
    const last = this.lastWritten.get(key)
    if (last !== undefined && Date.now() - last < REPEAT_MS) { this.status.repeats++; return }
    if (this.written >= DAY_CAP || this.minuteWritten >= MINUTE_CAP) { this.status.capped++; return }
    this.minuteWritten++
    this.lastWritten.set(key, Date.now())
    this.written++
    this.status.written++
    if (this.lastWritten.size > 200_000) for (const [k, at] of this.lastWritten) if (Date.now() - at > REPEAT_MS) this.lastWritten.delete(k)
    if (this.seen.size > 50_000) this.seen = new Set([...this.seen].slice(-20_000))
    const row = { at: Date.now(), via, id: r.id, creator: r.creatorId, market: r.market, createdAt: r.createdAt, contracts: r.contracts, targetUsd: r.targetUsd, misses: r.allowedMisses }
    const legs = r.legs.map((l) => [l.contract, l.side, this.midC(l.contract, l.side)] as [string, 'yes' | 'no', number | null])
    if (legs.every((l) => l[2] !== null)) { this.status.pricedLegs += legs.length; this.lines.push(JSON.stringify({ ...row, legs })) }
    else this.waiting.push({ at: Date.now(), row, legs })
  }

  // Kept lean: most combos are asked once, so a combo holds no leg list until
  // three different requesters have asked, and one asked by two or fewer is
  // dropped after 10 quiet minutes.
  private countCombo(creator: string, market: string, legs: { contract: string; side: 'yes' | 'no' }[], now: number): void {
    let p = this.popular.get(market)
    if (!p) { p = { creators: new Set<string>(), requests: 0, firstAt: now, lastAt: now, legs: [] }; this.popular.set(market, p) }
    p.requests++; p.lastAt = Math.max(p.lastAt, now)
    if (p.creators.size < 100_000) p.creators.add(creator)
    if (!p.legs.length && p.creators.size >= 3) {
      p.legs = legs.map((l) => [l.contract, l.side] as [string, 'yes' | 'no'])
      this.comboByLegs.set(legsKey(legs), market)
    }
  }
  private tally(r: StreamRfq): void {
    const now = Date.now()
    this.countCombo(r.creatorId, r.market, r.legs, now)
    this.countPeople(r.creatorId, r.legs)
    if (now - this.popularAt < POPULAR_EVERY_MS) return
    this.popularAt = now
    for (const [m, x] of this.popular) if (x.creators.size <= 2 && now - x.lastAt > 10 * 60_000) this.popular.delete(m)
    this.savePopular()
  }
  private savePopular(): void {
    if (!this.day) return
    try {
      const top = [...this.popular].filter(([, x]) => x.legs.length).sort((a, b) => b[1].creators.size - a[1].creators.size).slice(0, POPULAR_KEEP)
        .map(([market, x]) => ({ market, requesters: x.creators.size, requests: x.requests, firstAt: x.firstAt, lastAt: x.lastAt, legs: x.legs.map(([c, s]) => [c, s, this.midC(c, s)]) }))
      mkdirSync(join(app.getPath('userData'), 'requests'), { recursive: true })
      writeFileSync(join(app.getPath('userData'), 'requests', `${this.day}-popular.json`), JSON.stringify({ day: this.day, savedAt: new Date().toISOString(), tracked: this.popular.size, top }))
      this.status.popularTracked = this.popular.size
      // Each leg's crowd and each game's, for the line tracker (scripts/lines.cjs).
      const legs: Record<string, number> = {}
      for (const [k, s] of this.legPeople) if (s.size >= 3) legs[k] = s.size
      const games: Record<string, number> = {}
      for (const [g, s] of this.gamePeople) games[g] = s.size
      writeFileSync(join(app.getPath('userData'), 'requests', `${this.day}-crowd.json`), JSON.stringify({ day: this.day, savedAt: new Date().toISOString(), since: new Date(this.crowdSince).toISOString(), games, legs }))
    } catch { /* next time */ }
  }

  // The legs still without a price, read from Kalshi 100 at a time; lines
  // whose legs are all priced, or that waited long enough, are written.
  private async price(): Promise<void> {
    if (this.pricing || !this.waiting.length) return
    this.pricing = true
    try {
      const need = new Set<string>()
      for (const w of this.waiting) for (const l of w.legs) if (l[2] === null && !this.fresh(l[0])) need.add(l[0])
      const batch = [...need].slice(0, 100)
      if (batch.length) {
        const got = await this.kalshi().tops(batch).catch((err) => { this.status.lastError = `prices: ${(err as Error).message.slice(0, 160)}`; return null })
        this.status.priceReads++
        if (got) for (const [t, p] of got) this.prices.set(t, { at: Date.now(), ...p })
      }
      const still: Waiting[] = []
      for (const w of this.waiting) {
        for (const l of w.legs) if (l[2] === null) l[2] = this.midC(l[0], l[1])
        const done = w.legs.every((l) => l[2] !== null)
        if (done || Date.now() - w.at > PRICE_WAIT_MS) {
          for (const l of w.legs) { if (l[2] === null) this.status.unpricedLegs++; else this.status.pricedLegs++ }
          this.lines.push(JSON.stringify({ ...w.row, legs: w.legs }))
        } else still.push(w)
      }
      this.waiting = still
      if (this.prices.size > 50_000) for (const [t, p] of this.prices) if (Date.now() - p.at > PRICE_KEEP_MS) this.prices.delete(t)
    } finally { this.pricing = false }
  }
  private fresh(contract: string): boolean { const p = this.prices.get(contract); return !!p && Date.now() - p.at < PRICE_KEEP_MS }

  private flush(): void {
    if (Date.now() - this.status.savedAt > 60_000) this.saveStatus()
    if (!this.lines.length) return
    const lines = this.lines
    this.lines = []
    try {
      mkdirSync(join(app.getPath('userData'), 'requests'), { recursive: true })
      appendFileSync(join(app.getPath('userData'), 'requests', `${tradingDay(Date.now())}.jsonl`), `${lines.join('\n')}\n`)
    } catch { /* a record only */ }
  }

  // Days older than yesterday become <day>.jsonl.gz; the grader reads either.
  private async compressOld(): Promise<void> {
    try {
      const dir = join(app.getPath('userData'), 'requests')
      if (!existsSync(dir)) return
      const keep = new Set([0, 1].slice(0, RAW_DAYS).map((d) => tradingDay(Date.now() - d * 86_400_000)))
      for (const f of readdirSync(dir)) {
        const m = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(f)
        if (!m || keep.has(m[1]!) || existsSync(join(dir, `${f}.gz`))) continue
        await pipeline(createReadStream(join(dir, f)), createGzip(), createWriteStream(join(dir, `${f}.gz`)))
        unlinkSync(join(dir, f))
      }
    } catch { /* tried again at the next day */ }
  }
}
