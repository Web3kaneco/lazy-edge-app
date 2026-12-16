// The speed lane (shared/speed.ts). The tracker reads the feed's in-game
// player stats every few seconds and Kalshi's live prices from the websocket,
// and records every prop rung a player crosses: when it happened, when we saw
// it, and when Kalshi's price got there. Read only, on whenever the app runs
// with a Kalshi key.
//
// The fast lane buys a crossed rung Kalshi still offers under the trader's
// price, once the feed has shown it on enough reads. Off every time the app
// starts; on only by the trader's switch on the Speed screen. The kill switch
// turns it off.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { tradingDay } from '@shared/day'
import { crossings, kalshiDecidedAt, nbaReads, nflReads, readSpeedSettings, scoreboard, type Crossing, type SpeedEvent, type SpeedSettings, type SpeedState, type StatRead } from '@shared/speed'
import type { Supervisor } from '../bots/supervisor'
import { lazyedge } from '../data/lazyedge'
import { LazyEdgeNbaStream } from '../data/lazyedgeStream'
import type { KalshiStream } from '../data/kalshiStream'
import { keepSample } from '../store/samples'
import { isOpen, ledger, type Ticket } from '../store/ledger'
import { settingsStore } from '../store/settings'
import { terms } from '../store/terms'
import type { KalshiVenue } from '../venues/kalshi'

export const SPEED_ID = 'speed-lane'
export const SPEED_NAME = 'Speed lane'
const READ_MS = 3000
const IDLE_READ_MS = 60_000
const RESOLVE_MS = 30_000
// Reads a score sets off come at most this often.
const MIN_GAP_MS = 500

interface Waiting { c: Crossing; event: SpeedEvent; reads: number }

export class SpeedLane {
  private tracking = false
  private laneOn = false
  private last = new Map<string, number>()
  private waiting = new Map<string, Waiting>()
  private events: SpeedEvent[] = []
  private lastReadAt: number | null = null
  private feedProblem: string | null = null
  private bought = new Set<string>()
  // Lazy Edge's NBA scores: a new one wakes the tracker for a read at once.
  private scores = new LazyEdgeNbaStream()
  private wakeFn: (() => void) | null = null
  private scoreAt: number | null = null

  constructor(private readonly supervisor: Supervisor, private readonly stream: KalshiStream, private readonly onChange: () => void) {}
  private get kalshi(): KalshiVenue { return this.supervisor.venues.kalshi as KalshiVenue }

  // ── Settings and the day's record, on this computer ──────────────────
  private settingsFile = (): string => join(app.getPath('userData'), 'speed.json')
  settings(): SpeedSettings {
    try { return readSpeedSettings(existsSync(this.settingsFile()) ? JSON.parse(readFileSync(this.settingsFile(), 'utf8')) : {}) } catch { return readSpeedSettings({}) }
  }
  saveSettings(v: unknown): SpeedSettings {
    const s = readSpeedSettings(v)
    writeFileSync(this.settingsFile(), JSON.stringify(s, null, 1))
    return s
  }
  private dayFile = (day = tradingDay(Date.now())): string => join(app.getPath('userData'), 'speed', `${day}.jsonl`)
  private readDay(day = tradingDay(Date.now())): SpeedEvent[] {
    try { return existsSync(this.dayFile(day)) ? readFileSync(this.dayFile(day), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as SpeedEvent) : [] } catch { return [] }
  }
  private write(e: SpeedEvent): void {
    try { mkdirSync(join(app.getPath('userData'), 'speed'), { recursive: true }); appendFileSync(this.dayFile(), `${JSON.stringify(e)}\n`) } catch { /* the screen still shows it */ }
  }

  // Whether the fast lane is buying now, for the menu. Reads only: unlike
  // state() it never starts the tracker.
  isLaneOn(): boolean { return this.laneOn }

  state(days = 7): SpeedState {
    const all: SpeedEvent[] = []
    for (let i = 0; i < days; i++) all.push(...this.readDay(tradingDay(Date.now() - i * 86_400_000)))
    return {
      tracking: this.tracking, laneOn: this.laneOn, settings: this.settings(),
      stream: { connected: this.stream.connected(), lastMessageAt: this.stream.lastMessageAt, problem: this.stream.problem, notice: this.stream.notice, threaded: this.stream.threaded },
      scores: { connected: this.scores.connected(), lastScoreAt: this.scores.lastScoreAt, problem: this.scores.problem },
      feedProblem: this.feedProblem, lastReadAt: this.lastReadAt, nightUsd: this.nightUsd(),
      events: [...this.events, ...all.filter((e) => !this.events.some((x) => x.ticker === e.ticker && x.seenAt === e.seenAt))].sort((a, b) => b.seenAt - a.seenAt).slice(0, 150),
      board: scoreboard(all)
    }
  }

  private nightUsd(): number {
    const day = tradingDay(Date.now())
    return Math.round(ledger.active(2).filter((t) => t.botId === SPEED_ID && tradingDay(t.createdAt) === day).reduce((s, t) => s + t.costUsd, 0) * 100) / 100
  }

  // ── The tracker ────────────────────────────────────────────────────
  startTracking(): void {
    if (this.tracking || !this.kalshi.configured()) return
    this.tracking = true
    this.stream.start()
    if (this.settings().nba) {
      this.scores.onScore((s) => { this.scoreAt ??= s.at; this.wakeFn?.() })
      this.scores.start()
    }
    void this.loop()
  }

  async laneStart(): Promise<SpeedState> {
    if (!this.kalshi.configured()) throw new Error('Add a Kalshi key in Settings, Keys first.')
    if (settingsStore.account().killSwitch) throw new Error('The kill switch is on.')
    terms.require()
    this.startTracking()
    this.laneOn = true
    this.supervisor.log(SPEED_ID, SPEED_NAME, 'Speed lane', 'lane_on', `On: buys a decided rung at ${this.settings().maxPriceC}c or less, $${this.settings().usdPerPlay} a play, $${this.settings().maxNightUsd} a night.`)
    this.onChange()
    return this.state()
  }
  laneStop(why = 'by hand'): SpeedState {
    if (this.laneOn) this.supervisor.log(SPEED_ID, SPEED_NAME, 'Speed lane', 'lane_off', why)
    this.laneOn = false
    this.onChange()
    return this.state()
  }

  private async loop(): Promise<void> {
    let quiet = 0
    while (this.tracking) {
      const started = Date.now()
      // A read a score set off is marked so, with when the score came in.
      const scoreAt = this.scoreAt
      this.scoreAt = null
      let live = 0
      try {
        live = await this.readOnce(scoreAt)
        this.feedProblem = null
      } catch (err) {
        this.feedProblem = (err as Error).message.slice(0, 200)
      }
      quiet = live ? 0 : quiet + 1
      // No player in a game for a while: read once a minute until one is,
      // or until a score wakes it.
      const every = quiet > 5 ? IDLE_READ_MS : READ_MS
      const left = Math.max(MIN_GAP_MS, every - (Date.now() - started))
      if (this.scoreAt !== null) { await new Promise((r) => setTimeout(r, Math.max(0, MIN_GAP_MS - (Date.now() - started)))); continue }
      await new Promise<void>((r) => {
        const timer = setTimeout(() => { this.wakeFn = null; r() }, left)
        this.wakeFn = () => {
          this.wakeFn = null
          clearTimeout(timer)
          setTimeout(r, Math.max(0, MIN_GAP_MS - (Date.now() - started)))
        }
      })
    }
  }

  private async readOnce(scoreAt: number | null = null): Promise<number> {
    if (this.laneOn && settingsStore.account().killSwitch) this.laneStop('the kill switch is on')
    const s = this.settings()
    const prefix = (p: string): string[] => this.stream.withPrefix(p)
    const reads: StatRead[] = []
    const [nba, nfl] = await Promise.all([
      // The engine's own read, shared (2026-12-12): at most 2.5s old, or one
      // begun after the score that woke this read.
      s.nba ? this.supervisor.nbaPropsShared(scoreAt === null ? 2_500 : 0, scoreAt ?? 0).catch((err) => { this.feedProblem = `NBA: ${(err as Error).message.slice(0, 120)}`; return null }) : null,
      s.nfl ? lazyedge.nflLiveProps().catch((err) => { this.feedProblem = `NFL: ${(err as Error).message.slice(0, 120)}`; return null }) : null
    ])
    const seenAt = Date.now()
    if (nba) reads.push(...nbaReads(nba, prefix))
    if (nfl) {
      const r = nflReads(nfl, prefix)
      if (r.length) keepSample('nfl-live-props', nfl, seenAt)
      reads.push(...r)
    }
    this.lastReadAt = seenAt
    for (const c of crossings(this.last, reads)) await this.crossed(c, seenAt, scoreAt)
    await this.confirm(reads)
    for (const r of reads) this.last.set(`${r.key}|${r.stat}`, r.value)
    if (reads.length) this.onChange()
    return reads.length
  }

  private async crossed(c: Crossing, seenAt: number, scoreAt: number | null): Promise<void> {
    const top = this.stream.top(c.ticker)
    const event: SpeedEvent = {
      sport: c.read.sport, ticker: c.ticker, player: c.read.player, stat: c.read.stat, threshold: c.threshold, value: c.read.value,
      sourceAt: c.read.sourceAt, seenAt, askAtSeen: top?.askC ?? null, sizeAtSeen: top?.askSize ?? null, kalshiAt: null, leadS: null,
      via: scoreAt !== null && c.read.sport === 'NBA' ? 'score' : 'poll', scoreAt: c.read.sport === 'NBA' ? scoreAt : null,
      lane: this.laneOn ? 'waiting for the feed to show it again' : 'lane off'
    }
    this.events.unshift(event)
    if (this.events.length > 200) this.events.length = 200
    // Kalshi's history 30 seconds on says when its price got there.
    setTimeout(() => this.resolve(event), RESOLVE_MS)
    if (this.laneOn) {
      const w: Waiting = { c, event, reads: 1 }
      if (this.settings().confirmReads <= 1) await this.tryBuy(w)
      else this.waiting.set(c.ticker, w)
    }
  }

  // A crossing still shown on the next read is bought; one the feed takes
  // back is dropped.
  private async confirm(reads: StatRead[]): Promise<void> {
    for (const [ticker, w] of [...this.waiting]) {
      const r = reads.find((x) => x.key === w.c.read.key && x.stat === w.c.read.stat)
      if (!r) continue
      if (r.value < w.c.threshold) { w.event.lane = `skipped: the feed took it back (${r.value})`; this.waiting.delete(ticker); continue }
      w.reads++
      if (w.reads >= this.settings().confirmReads) { this.waiting.delete(ticker); await this.tryBuy(w) }
    }
  }

  private async tryBuy(w: Waiting): Promise<void> {
    const e = w.event
    const s = this.settings()
    const skip = (why: string): void => { e.lane = `skipped: ${why}` }
    if (!this.laneOn) return skip('lane off')
    if (settingsStore.account().killSwitch) return skip('kill switch on')
    if (this.bought.has(e.ticker) || ledger.active(2).some((t) => t.contract === e.ticker && isOpen(t))) return skip('already held')
    const top = this.stream.top(e.ticker)
    if (!top || top.askC === null) return skip('no ask on Kalshi')
    if (top.askC > s.maxPriceC) return skip(`ask ${top.askC}c, over ${s.maxPriceC}c`)
    const contracts = Math.floor((s.usdPerPlay * 100) / top.askC)
    if (contracts < 1) return skip('not one contract fits')
    const cost = (contracts * top.askC) / 100
    if (this.nightUsd() + cost > s.maxNightUsd) return skip(`the $${s.maxNightUsd} a night is used`)
    if (!terms.status().accepted) return skip('the terms need accepting')
    const block = this.supervisor.accountBlock(cost)
    if (block) return skip(block)
    this.bought.add(e.ticker)
    const at = Date.now()
    const res = await this.kalshi.buyNow({ contract: e.ticker, side: 'yes', contracts, priceC: top.askC, clientOrderId: `speed-${e.ticker.slice(-16)}-${at.toString(36)}` })
    if (!res.ok || res.filledContracts <= 0) { e.lane = res.ok ? `missed: nothing left at ${top.askC}c` : `refused: ${res.error?.slice(0, 80)}`; this.bought.delete(e.ticker); return }
    const avg = res.avgFillC ?? top.askC
    e.lane = `bought ${res.filledContracts} at ${avg}c, ${((at - e.seenAt) / 1000).toFixed(1)}s after we saw it`
    const day = tradingDay(at)
    const t: Ticket = {
      id: `${createHash('sha256').update(`${SPEED_ID}|${e.ticker}|${day}`).digest('hex').slice(0, 32)}-${at.toString(36)}`,
      botId: SPEED_ID, botName: SPEED_NAME, signalKey: `speed:${e.ticker}:yes`, gameId: e.ticker.split('-')[1] ?? e.ticker,
      title: `${e.player} ${e.threshold}+ ${e.stat} (had ${e.value})`, venue: 'kalshi', priceSource: 'kalshi', contract: e.ticker, side: 'yes',
      contracts, limitPriceC: top.askC, evCents: Math.round((100 - avg) * 10) / 10,
      costUsd: (res.filledContracts * avg) / 100, status: res.filledContracts < contracts ? 'partial' : 'filled', filledContracts: res.filledContracts, avgFillC: avg, feeUsd: res.feeUsd, pnlUsd: null, venueOrderId: res.venueOrderId,
      createdAt: at, updatedAt: at,
      why: `Decided rung: the feed showed ${e.value} ${e.stat} against ${e.threshold}+ on ${w.reads} reads; Kalshi asked ${top.askC}c.`,
      audit: [`seen ${new Date(e.seenAt).toISOString()}`, `source ${e.sourceAt ? new Date(e.sourceAt).toISOString() : 'not given'}`, `ask ${top.askC}c size ${top.askSize ?? '?'}`],
      error: null, exit: null
    }
    ledger.append({ type: 'ticket', ticket: t })
    this.supervisor.emit('ticket', t)
    this.supervisor.log(SPEED_ID, SPEED_NAME, t.title, 'filled', e.lane)
  }

  private resolve(e: SpeedEvent): void {
    const since = (e.sourceAt ?? e.seenAt) - 60_000
    e.kalshiAt = kalshiDecidedAt(this.stream.history(e.ticker), since)
    e.leadS = e.kalshiAt === null ? null : Math.round((e.kalshiAt - e.seenAt) / 100) / 10
    this.write(e)
    this.events = this.events.filter((x) => x !== e)
    this.onChange()
  }
}
