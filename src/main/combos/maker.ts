// The combo maker (shared/maker.ts): answers other traders' combo requests on
// Kalshi with a two sided quote, confirms a taken quote inside Kalshi's 3
// second window when the legs have not moved and the caps still hold, and
// records each fill in the ledger as a ticket of its own.
//
// Off every time the app starts; on only by the trader's own switch on the
// Maker screen. The kill switch turns it off and pulls every quote.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { fillPosition } from '@shared/combos'
import { tradingDay } from '@shared/day'
import { sideMid } from '@shared/marketfirst'
import { booksMoved, checkQuote, comboKind, gameOf, isSportsLeg, linkSkip, pickBaseMargin, summarizeByMargin, summarizeFills, systemChanceC, type MakerFill, MAKER_MAX_AGE_MS, MAKER_SKIP_WORDS, makerFeeC, makerLink, makerQuote, makerRisk, marginFor, quoteSkip, readMakerSettings, summarizeChecks, type MakerBook, type MakerEvent, type MakerSettings, type MakerSkip, type MakerState, type QuoteCheck, type RfqLeg } from '@shared/maker'
import type { KalshiStream, StreamRfq } from '../data/kalshiStream'
import type { Supervisor } from '../bots/supervisor'
import { heldContract, isOpen, ledger, type Ticket } from '../store/ledger'
import { comboOpposes, type Position } from '../rules/stance'
import { settingsStore } from '../store/settings'
import { terms } from '../store/terms'
import type { KalshiVenue } from '../venues/kalshi'
import type { ComboPicker } from './picker'

export const MAKER_ID = 'combo-maker'
export const MAKER_NAME = 'Combo maker'
const LOOP_MS = 1000
const RFQ_EVERY_MS = 2500
const QUOTE_LIFE_MS = 30_000
const LINKS_EVERY_MS = 10 * 60_000
const MAX_LIVE_QUOTES = 6
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

interface Live { quoteId: string; rfqId: string; creatorId: string; market: string; legs: RfqLeg[]; books: MakerBook[]; fairC: number; systemC: number | null; checkedLegs: number; feeC: number; marginC: number; baseC: number; yesBidC: number; noBidC: number; worstUsd: number; games: string[]; at: number; rfqAt: number; title: string }
type Rfq = StreamRfq
const CHECK_AFTER_MS = 60_000

export class ComboMaker {
  private on = false
  private onSince: number | null = null
  private running = false
  private me = ''
  private live = new Map<string, Live>()
  private seenRfqs = new Set<string>()
  // Taken quotes already answered, so one is never confirmed twice.
  private handled = new Set<string>()
  // Quotes confirmed whose fills are not yet tickets: still counted against
  // every cap, and kept counted if their fills never show.
  private pending = new Map<string, Live>()
  private links = new Map<string, number>()
  private linksAt = 0
  private rfqAt = 0
  private events: MakerEvent[] = []
  private counts = { seen: 0, quoted: 0, accepted: 0, confirmed: 0, filled: 0 }
  private problem: string | null = null

  private unsubs: (() => void)[] = []

  constructor(private readonly supervisor: Supervisor, private readonly picker: ComboPicker, private readonly stream: KalshiStream, private readonly onChange: () => void) {}
  private get kalshi(): KalshiVenue { return this.supervisor.venues.kalshi as KalshiVenue }

  // ── Settings, kept on this computer ───────────────────────────────────
  private file = (): string => join(app.getPath('userData'), 'maker.json')
  // Read from disk at most once a second (2026-12-10: it was read for every
  // request, hundreds a second); a change saved here takes effect at once, an
  // edit to the file by hand within a second.
  private settingsCache: { at: number; s: MakerSettings } | null = null
  settings(): MakerSettings {
    if (this.settingsCache && Date.now() - this.settingsCache.at < 1000) return this.settingsCache.s
    let s: MakerSettings
    try { s = readMakerSettings(existsSync(this.file()) ? JSON.parse(readFileSync(this.file(), 'utf8')) : {}) } catch { s = readMakerSettings({}) }
    this.settingsCache = { at: Date.now(), s }
    return s
  }
  saveSettings(v: unknown): MakerSettings {
    const s = readMakerSettings(v)
    writeFileSync(this.file(), JSON.stringify(s, null, 1))
    this.settingsCache = { at: Date.now(), s }
    this.note('on', 'Settings saved', `${s.marginC}c margin, $${s.maxFillUsd} a fill, $${s.maxOpenUsd} open, $${s.maxGameUsd} a game`)
    return s
  }

  state(): MakerState {
    this.rollSkips()
    this.loadChecks()
    const skips = (Object.entries(this.skipCounts) as [MakerSkip, number][]).sort((a, b) => b[1] - a[1]).map(([reason, n]) => ({ reason, words: MAKER_SKIP_WORDS[reason], n }))
    const fills: MakerFill[] = ledger.tickets(30).filter((t) => t.botId === MAKER_ID && t.filledContracts > 0).sort((a, b) => b.createdAt - a.createdAt).map((t) => ({
      at: t.createdAt, title: t.title, kind: comboKind(t.legs ?? []), side: t.side, contracts: t.filledContracts, priceC: t.avgFillC ?? t.limitPriceC, costUsd: t.costUsd, feeUsd: t.feeUsd, pnlUsd: t.pnlUsd
    }))
    return { on: this.on, onSince: this.onSince, settings: this.settings(), counts: { ...this.counts }, liveQuotes: this.live.size, openUsd: this.openUsd(), events: this.events.slice(0, 80), problem: this.problem, live: this.stream.rfqsLive(), checks: summarizeChecks(this.checks), skips, fills: fills.slice(0, 40), fillGroups: summarizeFills(fills), marginTest: summarizeByMargin(this.checks) }
  }

  // Lazy Edge's own chance for each Kalshi contract the engine's board prices,
  // either side: the system's look at a request before it is quoted.
  // Built once per board the engine publishes, not once per request.
  private chancesOf: { board: unknown; map: Map<string, number> } | null = null
  private legChances(): Map<string, number> {
    if (this.chancesOf?.board === this.supervisor.state.board) return this.chancesOf.map
    const out = new Map<string, number>()
    this.chancesOf = { board: this.supervisor.state.board, map: out }
    for (const s of this.supervisor.state.board) {
      if (s.sport !== 'NBA' && s.sport !== 'NFL') continue
      const p = s.rawP ?? s.ourP
      if (p === null || p === undefined || !(p > 0 && p < 1)) continue
      for (const q of s.quotes) {
        if (q.venue !== 'kalshi' || !q.contract) continue
        out.set(`${q.contract}:${q.side}`, p)
        out.set(`${q.contract}:${q.side === 'yes' ? 'no' : 'yes'}`, 1 - p)
      }
    }
    return out
  }

  // ── Why requests go unquoted, counted for the day and kept on disk ─────
  private skipDay = ''
  private skipCounts: Partial<Record<MakerSkip, number>> = {}
  private skipsSavedAt = 0
  private skipFile = (day: string): string => join(app.getPath('userData'), 'maker', `${day}-skips.json`)
  private rollSkips(): void {
    const day = tradingDay(Date.now())
    if (day === this.skipDay) return
    this.skipDay = day
    this.skipCounts = {}
    try { if (existsSync(this.skipFile(day))) this.skipCounts = JSON.parse(readFileSync(this.skipFile(day), 'utf8')).skips ?? {} } catch { /* a fresh count */ }
  }
  private skip(reason: MakerSkip, title?: string, detail?: string): void {
    this.rollSkips()
    this.skipCounts[reason] = (this.skipCounts[reason] ?? 0) + 1
    if (title && detail) this.note('skipped', title, `Not quoted: ${detail}.`)
  }
  private saveSkips(force = false): void {
    if (!force && Date.now() - this.skipsSavedAt < 60_000) return
    this.skipsSavedAt = Date.now()
    try {
      mkdirSync(join(app.getPath('userData'), 'maker'), { recursive: true })
      writeFileSync(this.skipFile(this.skipDay), JSON.stringify({ day: this.skipDay, savedAt: new Date().toISOString(), skips: this.skipCounts }, null, 1))
    } catch { /* counted again next minute */ }
  }

  private note(kind: MakerEvent['kind'], title: string, detail: string): void {
    this.events.unshift({ at: Date.now(), kind, title, detail })
    if (this.events.length > 300) this.events.length = 300
    if (['accepted', 'confirmed', 'declined', 'filled', 'error'].includes(kind)) this.supervisor.log(MAKER_ID, MAKER_NAME, title, `maker_${kind}`, detail)
    this.changed()
  }
  // The screen is sent the maker's state at most once a second. Each send
  // rebuilds the whole state (fills, checks, the margin test), and a note came
  // for every request skipped, hundreds a second (2026-12-10: about half the
  // app's main thread).
  private changeTimer: ReturnType<typeof setTimeout> | null = null
  private changed(): void {
    if (this.changeTimer) return
    this.changeTimer = setTimeout(() => { this.changeTimer = null; this.onChange() }, 1000)
  }

  // ── On and off ──────────────────────────────────────────────────────
  async start(): Promise<MakerState> {
    if (this.on) return this.state()
    if (!this.kalshi.configured()) throw new Error('Add a Kalshi key in Settings, Keys first.')
    if (settingsStore.account().killSwitch) throw new Error('The kill switch is on.')
    terms.require()
    this.me = await this.kalshi.commsId()
    this.on = true
    this.onSince = Date.now()
    this.problem = null
    // Requests and takes the moment Kalshi sends them; prices in memory.
    this.stream.start()
    this.unsubs = [this.stream.onRfq((r) => this.queueRfq(r)), this.stream.onAccept((a) => this.onAccepted(a.quoteId, a.side))]
    void this.picker.linkMap().then((m) => { this.links = m; this.linksAt = Date.now() }).catch(() => {})
    const s = this.settings()
    this.note('on', 'Maker on', `Quoting live from your Kalshi account: ${s.marginC}c under fair each side, at most $${s.maxFillUsd} a fill, $${s.maxOpenUsd} open, $${s.maxGameUsd} a game.`)
    if (!this.running) void this.loop()
    return this.state()
  }

  async stop(why = 'by hand'): Promise<MakerState> {
    const was = this.on
    this.on = false
    this.onSince = null
    for (const u of this.unsubs) u()
    this.unsubs = []
    await this.pullAll()
    if (this.skipDay) this.saveSkips(true)
    if (was) this.note('off', 'Maker off', why)
    return this.state()
  }

  private async pullAll(): Promise<void> {
    for (const [id, q] of [...this.live]) {
      await this.kalshi.deleteQuote(q.rfqId, q.quoteId).catch(() => {})
      this.live.delete(id)
    }
    // Any open quote of ours Kalshi still lists, from this run or an earlier one.
    for (const q of await this.kalshi.myQuotes('open').catch(() => [])) await this.kalshi.deleteQuote(q.rfqId, q.id).catch(() => {})
  }

  // ── The loop ────────────────────────────────────────────────────────
  private async loop(): Promise<void> {
    this.running = true
    try {
      while (this.on) {
        const started = Date.now()
        try {
          if (settingsStore.account().killSwitch) { await this.stop('the kill switch is on'); break }
          // Kalshi's list of taken quotes, read only while a quote of ours is
          // out to be taken: the confirm window is 3 seconds, so each second
          // then, and no call at all when nothing is out (2026-12-08: fewer
          // calls on the account the bots share).
          if (this.live.size) await this.checkAccepted()
          await this.expireQuotes()
          // The list read backs up the websocket: often when it is quiet,
          // now and then when requests arrive live.
          const every = this.stream.rfqsLive() ? 15_000 : RFQ_EVERY_MS
          if (Date.now() - this.rfqAt >= every) { this.rfqAt = Date.now(); await this.answerRfqs() }
          this.saveSkips()
          this.problem = null
        } catch (err) {
          this.problem = (err as Error).message.slice(0, 200)
        }
        await wait(Math.max(100, LOOP_MS - (Date.now() - started)))
      }
    } finally {
      this.running = false
    }
  }

  // What the other bots and our own combos hold on NFL and NBA games, real
  // money only, Novig bets read as their Kalshi twin. A combo held YES counts
  // each of its legs. The maker's own fills are left out: a market maker holds
  // both ways by design.
  private heldCache: { at: number; lines: Position[] } = { at: 0, lines: [] }
  private heldLines(): Position[] {
    // Read again at most once a second: requests come by the thousand.
    if (Date.now() - this.heldCache.at < 1000) return this.heldCache.lines
    const out: Position[] = []
    for (const t of ledger.active(30)) {
      if (t.botId === MAKER_ID || t.venue === 'paper' || !isOpen(t) || !(t.filledContracts > 0)) continue
      if (t.legs?.length) { if (t.side === 'yes') for (const l of t.legs) out.push({ contract: l.contract, side: l.side }); continue }
      out.push({ contract: heldContract(t), side: t.side })
    }
    this.heldCache = { at: Date.now(), lines: out.filter((p) => isSportsLeg(p.contract)) }
    return this.heldCache.lines
  }
  // The held bet a combo would go against, holding the side given, or null.
  private ownBet(legs: RfqLeg[], hold: 'yes' | 'no'): string | null {
    return comboOpposes(legs, hold, this.heldLines())
  }

  private openTickets(): Ticket[] {
    return ledger.active(30).filter((t) => t.botId === MAKER_ID && isOpen(t) && t.filledContracts > 0)
  }
  // Filled positions plus quotes confirmed and waiting for their fills.
  private openUsd(): number {
    const pending = [...this.pending.values()].reduce((s, q) => s + q.worstUsd, 0)
    return Math.round((this.openTickets().reduce((s, t) => s + t.costUsd, 0) + pending) * 100) / 100
  }
  private liveUsd(): number { return [...this.live.values()].reduce((a, x) => a + x.worstUsd, 0) }
  // Confirmed quotes whose fills are not yet tickets, which the account's own
  // open limit cannot see in the ledger yet.
  private pendingUsd(): number { return [...this.pending.values()].reduce((a, x) => a + x.worstUsd, 0) }
  // One game's exposure: every fill, waiting fill and live quote with any leg on it.
  private gameUsd(game: string, without?: string): number {
    const filled = this.openTickets().filter((t) => (t.legs ?? []).some((l) => gameOf(l.contract) === game)).reduce((s, t) => s + t.costUsd, 0)
    const held = [...this.live.values(), ...this.pending.values()].filter((q) => q.quoteId !== without && q.games.includes(game)).reduce((s, q) => s + q.worstUsd, 0)
    return filled + held
  }
  // The first game a further amount would take past its cap, or null.
  private gameOver(games: string[], usd: number, cap: number, without?: string): string | null {
    return games.find((g) => this.gameUsd(g, without) + usd > cap) ?? null
  }

  // A leg's book from the live prices in memory when Kalshi has sent one,
  // otherwise read. A NO leg reads the YES book the other way.
  private bookNow(l: RfqLeg): MakerBook | null {
    const t = this.stream.top(l.contract)
    if (!t || t.bidC === null || t.askC === null || !(t.askC > t.bidC || t.askC === t.bidC)) return null
    const bid = l.side === 'yes' ? t.bidC : 100 - t.askC
    const ask = l.side === 'yes' ? t.askC : 100 - t.bidC
    if (!(bid > 0 && ask < 100)) return null
    return { mid: (bid + ask) / 200, spreadC: Math.round((ask - bid) * 100) / 100 }
  }
  private async books(legs: RfqLeg[]): Promise<(MakerBook | null)[]> {
    return Promise.all(legs.map(async (l) => this.bookNow(l) ?? sideMid(await this.kalshi.quote(l.contract, l.side).catch(() => null))))
  }
  // Read fresh from Kalshi, never from memory: the last check before money
  // moves on a confirm.
  private async freshBooks(legs: RfqLeg[]): Promise<(MakerBook | null)[]> {
    return Promise.all(legs.map(async (l) => sideMid(await this.kalshi.quote(l.contract, l.side).catch(() => null))))
  }

  // Requests come one at a time through here, from the websocket the moment
  // Kalshi sends them, or from the list read when the websocket is quiet.
  private answering: Promise<void> = Promise.resolve()
  private queueRfq(r: Rfq): void {
    if (!this.on || this.seenRfqs.has(r.id) || r.creatorId === this.me) return
    this.seenRfqs.add(r.id)
    this.answering = this.answering.then(() => this.answerOne(r)).catch((err) => { this.problem = (err as Error).message.slice(0, 200) })
  }

  private async answerRfqs(): Promise<void> {
    // Newest first, and only ones still young enough to be taken.
    const rfqs = (await this.kalshi.openRfqs()).filter((r) => Date.now() - r.createdAt <= MAKER_MAX_AGE_MS).sort((a, b) => b.createdAt - a.createdAt)
    for (const r of rfqs) this.queueRfq(r)
    // Forget requests long gone so the set stays small.
    if (this.seenRfqs.size > 20_000) this.seenRfqs = new Set([...this.seenRfqs].slice(-5000))
  }

  private async answerOne(r: Rfq): Promise<void> {
    if (!this.on) return
    this.counts.seen++
    // Every sports request is also written down by combos/requestLog.ts,
    // maker on or off.
    if (Date.now() - r.createdAt > MAKER_MAX_AGE_MS) return this.skip('too_old')
    if (this.live.size >= MAX_LIVE_QUOTES) return this.skip('six_out')
    if (Date.now() - this.linksAt > LINKS_EVERY_MS) {
      this.linksAt = Date.now()
      void this.picker.linkMap().then((m) => { this.links = m }).catch(() => {})
    }
    const s = this.settings()
    const title = r.legs.map((l) => `${l.side === 'no' ? 'NO ' : ''}${l.contract}`).join(' + ') || r.market
    const link = makerLink(r.legs, r.allowedMisses, this.links, s)
    // Requests it could never quote (not a combo, the wrong number of legs, a
    // leg off one NFL or NBA game, a player prop) are counted without a line
    // in the log.
    if ('skip' in link) { const why = linkSkip(link.skip); return why === 'not_sports' || why === 'leg_count' || why === 'player_prop' ? this.skip(why) : this.skip(why, title, link.skip) }
    // Never against ourselves, either side: whoever takes the quote picks the
    // side we end up holding.
    const own = this.ownBet(r.legs, 'no') ?? this.ownBet(r.legs, 'yes')
    if (own) return this.skip('own_bet', title, `it would bet against ${own}, which we hold`)
    const books = await this.books(r.legs)
    if (books.some((b) => b === null)) return this.skip('no_book', title, 'a leg has no two sided book')
    const baseC = pickBaseMargin(s)
    const marginC = marginFor(s, r.legs.length, baseC)
    const chances = this.legChances()
    const system = systemChanceC(books as MakerBook[], r.legs.map((l) => chances.get(`${l.contract}:${l.side}`) ?? null), link.lift)
    const q = makerQuote(books as MakerBook[], link.lift, marginC, system?.systemC ?? null, link.kind === 'big_parlay' ? s.bigMarginPct : null)
    if ('skip' in q) return this.skip(quoteSkip(q.skip), title, q.skip)
    const risk = makerRisk(q, r.contracts, r.targetUsd)
    if (!risk) return this.skip('no_size', title, 'the request names no size')
    if (risk.worstUsd > s.maxFillUsd) return this.skip('fill_cap', title, `it could risk $${risk.worstUsd.toFixed(2)}, over the $${s.maxFillUsd} a fill`)
    if (this.openUsd() + this.liveUsd() + risk.worstUsd > s.maxOpenUsd) return this.skip('open_cap', title, `open and quoted would pass the $${s.maxOpenUsd} limit`)
    const account = this.supervisor.accountBlock(this.pendingUsd() + this.liveUsd() + risk.worstUsd)
    if (account) return this.skip('account', title, account)
    const games = [...new Set(r.legs.map((l) => gameOf(l.contract)))]
    const over = this.gameOver(games, risk.worstUsd, s.maxGameUsd)
    if (over) return this.skip('game_cap', title, `${over} would pass the $${s.maxGameUsd} a game`)
    try {
      const quoteId = await this.kalshi.createQuote(r.id, q.yesBid, q.noBid)
      const live: Live = { quoteId, rfqId: r.id, creatorId: r.creatorId, market: r.market, legs: r.legs, books: books as MakerBook[], fairC: q.fairC, systemC: q.systemC, checkedLegs: system?.checked ?? 0, feeC: q.feeC, marginC, baseC, yesBidC: q.yesBidC, noBidC: q.noBidC, worstUsd: risk.worstUsd, games, at: Date.now(), rfqAt: r.createdAt, title }
      this.live.set(quoteId, live)
      this.counts.quoted++
      this.scheduleCheck(live)
      this.note('quoted', title, `Fair ${q.fairC.toFixed(1)}c (${link.kind === 'same_game' ? `link ${link.lift.toFixed(2)}` : link.kind === 'big_parlay' ? `big parlay, ${r.legs.length} games, ${s.bigMarginPct}% of fair` : 'different games'}): a buyer of YES pays ${(100 - q.noBidC).toFixed(1)}c, of NO ${(100 - q.yesBidC).toFixed(1)}c. ${q.systemC === null ? 'LazyEdge prices none of its legs.' : `LazyEdge says ${q.systemC.toFixed(1)}c on ${system!.checked} of ${r.legs.length} legs${Math.abs(q.systemC - q.fairC) >= 0.5 ? `, so the ${q.systemC > q.fairC ? 'NO' : 'YES'} side is bid lower` : ''}.`} Kalshi's fee about ${q.feeC.toFixed(2)}c comes off, and the ${marginC}c margin is kept. Up ${((live.at - r.createdAt) / 1000).toFixed(1)}s after the request. Risks up to $${risk.worstUsd.toFixed(2)}.`)
    } catch (err) {
      this.note('error', title, `Quote refused: ${(err as Error).message.slice(0, 160)}`)
    }
  }

  // A quote lives 30 seconds, and goes at once if a leg moves.
  private async expireQuotes(): Promise<void> {
    for (const [id, q] of [...this.live]) {
      const old = Date.now() - q.at > QUOTE_LIFE_MS
      const moved = !old && booksMoved(q.books, await this.books(q.legs))
      if (!old && !moved) continue
      await this.kalshi.deleteQuote(q.rfqId, q.quoteId).catch(() => {})
      this.live.delete(id)
      if (moved) this.note('pulled', q.title, 'Pulled: a leg moved since it was quoted.')
    }
  }

  // Kalshi gives a maker 3 seconds to confirm a taken combo quote. The
  // websocket says so at once; the loop's list read is the fallback. One at a
  // time, so a quote is never confirmed twice.
  private accepting: Promise<void> = Promise.resolve()
  private checkAccepted(): Promise<void> {
    this.accepting = this.accepting.then(async () => {
      for (const a of await this.kalshi.myQuotes('accepted')) await this.handleAccepted(a.id, a.acceptedSide, a.market)
    }).catch(() => {})
    return this.accepting
  }
  private onAccepted(quoteId: string, side: 'yes' | 'no' | null): void {
    this.accepting = this.accepting.then(() => this.handleAccepted(quoteId, side, '')).catch(() => {})
  }
  private async handleAccepted(quoteId: string, side: 'yes' | 'no' | null, market: string): Promise<void> {
    if (this.handled.has(quoteId)) return
    this.handled.add(quoteId)
    const q = this.live.get(quoteId)
    this.live.delete(quoteId)
    this.counts.accepted++
    if (!q) { this.note('declined', market || quoteId, 'Taken, but not a quote from this run; left unconfirmed.'); return }
    this.takenIds.add(quoteId)
    const why = await this.confirmBlock(q, side)
    if (why) { this.note('declined', q.title, `Taken but not confirmed: ${why}.`); await this.kalshi.deleteQuote(q.rfqId, q.quoteId).catch(() => {}); return }
    const at = Date.now()
    // Counted as held from here, so a second quote taken right after sees
    // this one against the caps.
    this.pending.set(q.quoteId, q)
    try {
      await this.kalshi.confirmQuote(q.rfqId, q.quoteId)
      this.counts.confirmed++
      this.note('confirmed', q.title, `Confirmed ${((Date.now() - at) / 1000).toFixed(1)}s after the take: the requester took ${side === 'no' ? 'YES at ' + (100 - q.noBidC).toFixed(1) + 'c, we hold NO' : side === 'yes' ? 'NO at ' + (100 - q.yesBidC).toFixed(1) + 'c, we hold YES' : 'it'}.`)
      void this.recordFills(q, at)
    } catch (err) {
      // A refused confirm may still have gone through: kept counted until
      // Kalshi's fills say otherwise, and the maker stops.
      this.note('error', q.title, `Confirm answer failed: ${(err as Error).message.slice(0, 160)}. Kept counted against the caps; the maker is turning off to be safe.`)
      void this.recordFills(q, at)
      await this.stop('a confirm answer failed')
    }
  }

  // A minute after a quote, the combo market's public trades say what became
  // of it: taken from us, lost on speed, lost on price, or not traded.
  private takenIds = new Set<string>()
  private checks: (QuoteCheck & { delayS: number; baseC?: number | null })[] = []
  // Today's checks read back from the day's log, so the price test survives a restart.
  private checksDay = ''
  private loadChecks(): void {
    const day = tradingDay(Date.now())
    if (day === this.checksDay) return
    this.checksDay = day
    try {
      const f = join(app.getPath('userData'), 'maker', `${day}.jsonl`)
      this.checks = existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } }).slice(-3000) : []
    } catch { this.checks = [] }
  }
  private scheduleCheck(q: Live): void {
    setTimeout(() => void (async () => {
      const trades = await this.kalshi.tradesSince(q.market, q.rfqAt - 5000).catch(() => null)
      if (!trades) return
      const c = { ...checkQuote({ rfqAt: q.rfqAt, quotedAt: q.at, yesBidC: q.yesBidC, noBidC: q.noBidC }, trades, this.takenIds.has(q.quoteId)), delayS: Math.round((q.at - q.rfqAt) / 100) / 10, baseC: q.baseC }
      this.loadChecks()
      this.checks.push(c)
      if (this.checks.length > 3000) this.checks.shift()
      // A taken quote's fee read again a minute on, after Kalshi's fee
      // adjustment has had its 5 seconds: a cent a contract, from its record.
      let feePerContractC: number | null = null
      if (c.outcome === 'taken') {
        const fills = await this.kalshi.fillsSince(q.market, q.rfqAt - 5000).catch(() => [])
        const n = fills.reduce((a, f) => a + f.contracts, 0)
        if (n > 0) feePerContractC = Math.round((fills.reduce((a, f) => a + f.feeUsd, 0) / n) * 10000) / 100
      }
      const row = { at: Date.now(), market: q.market, creatorId: q.creatorId, title: q.title, kind: comboKind(q.legs), legs: q.legs.length, fairC: q.fairC, systemC: q.systemC, checkedLegs: q.checkedLegs, feeC: q.feeC, marginC: q.marginC, yesBidC: q.yesBidC, noBidC: q.noBidC, rfqAt: q.rfqAt, quotedAt: q.at, feePerContractC, ...c }
      try { mkdirSync(join(app.getPath('userData'), 'maker'), { recursive: true }); appendFileSync(join(app.getPath('userData'), 'maker', `${tradingDay(Date.now())}.jsonl`), `${JSON.stringify(row)}\n`) } catch { /* the screen still shows it */ }
      if (c.outcome !== 'taken') this.note('checked', q.title, `${c.detail} Our quote went up ${c.delayS}s after the request.`)
      else this.changed()
    })(), CHECK_AFTER_MS)
  }

  private async confirmBlock(q: Live, side: 'yes' | 'no' | null): Promise<string | null> {
    if (!this.on) return 'the maker is off'
    // A bot may have bought into one of these games since the quote went up.
    this.heldCache.at = 0
    const own = side ? this.ownBet(q.legs, side) : this.ownBet(q.legs, 'no') ?? this.ownBet(q.legs, 'yes')
    if (own) return `it would bet against ${own}, which we hold`
    if (settingsStore.account().killSwitch) return 'the kill switch is on'
    if (!terms.status().accepted) return 'the terms need accepting'
    const account = this.supervisor.accountBlock(this.pendingUsd() + q.worstUsd)
    if (account) return account
    const s = this.settings()
    // Everything already held or waiting for fills, the other live quotes
    // left out: only fills, not offers, can make this one too much.
    if (this.openUsd() + q.worstUsd > s.maxOpenUsd) return `it would pass the $${s.maxOpenUsd} open limit`
    const over = this.gameOver(q.games, q.worstUsd, s.maxGameUsd, q.quoteId)
    if (over) return `${over} would pass the $${s.maxGameUsd} a game`
    if (booksMoved(q.books, await this.freshBooks(q.legs))) return 'a leg moved since it was quoted'
    return null
  }

  // The maker's fills, from Kalshi's own record, as tickets.
  private async recordFills(q: Live, at: number): Promise<void> {
    let rows: Awaited<ReturnType<KalshiVenue['fillsSince']>> = []
    for (let i = 0; i < 20; i++) {
      await wait(1500)
      rows = await this.kalshi.fillsSince(q.market, at).catch(() => [])
      if (rows.length) break
    }
    if (!rows.length) {
      // Still counted against the caps until the app restarts, and the maker
      // stops: an unseen fill is never treated as no fill.
      this.note('error', q.title, 'Confirmed, but no fill showed within 30 seconds; it stays counted against your caps and the maker is turning off. Check Kalshi.')
      await this.stop('a confirmed quote showed no fill')
      return
    }
    this.pending.delete(q.quoteId)
    const bySide = new Map<'yes' | 'no', { n: number; cost: number; fee: number }>()
    for (const f of rows) {
      const side = fillPosition(f.action, f.side)
      if (!side) continue
      const px = side === 'no' ? f.noC : f.yesC
      const g = bySide.get(side) ?? { n: 0, cost: 0, fee: 0 }
      bySide.set(side, { n: g.n + f.contracts, cost: g.cost + f.contracts * px, fee: g.fee + f.feeUsd })
    }
    const now = Date.now()
    for (const [side, g] of bySide) {
      const key = `maker:${q.legs.map((l) => `${l.contract}:${l.side}`).sort().join('+')}`
      const t: Ticket = {
        id: `${createHash('sha256').update(`${MAKER_ID}|${key}|${q.quoteId}|${side}|${tradingDay(now)}`).digest('hex').slice(0, 32)}-${now.toString(36)}`,
        botId: MAKER_ID, botName: MAKER_NAME, signalKey: key, gameId: `combo:${q.games.join('+')}`, title: `Made: ${side === 'no' ? 'NO on ' : ''}${q.title}`,
        venue: 'kalshi', priceSource: 'kalshi', contract: q.market, side,
        contracts: g.n, limitPriceC: Math.round(side === 'no' ? q.noBidC : q.yesBidC), evCents: 0,
        costUsd: g.cost / 100, status: 'filled', filledContracts: g.n, avgFillC: Math.round((g.cost / g.n) * 100) / 100, feeUsd: Math.round(g.fee * 10000) / 10000, pnlUsd: null, venueOrderId: null,
        createdAt: now, updatedAt: now,
        why: `Made by the combo maker: fair ${q.fairC.toFixed(1)}c${q.systemC === null ? '' : `, LazyEdge ${q.systemC.toFixed(1)}c on ${q.checkedLegs} of ${q.legs.length} legs`}, fee about ${q.feeC.toFixed(2)}c, margin ${q.marginC}c, quoted YES ${q.yesBidC}c and NO ${q.noBidC}c`,
        audit: [`quote ${q.quoteId} on request ${q.rfqId}`, ...q.legs.map((l, i) => `leg ${l.side.toUpperCase()} ${l.contract} mid ${(q.books[i]!.mid * 100).toFixed(1)}c`)],
        error: null, exit: null,
        legs: q.legs.map((l) => ({ contract: l.contract, side: l.side, gameId: gameOf(l.contract) }))
      }
      ledger.append({ type: 'ticket', ticket: t })
      this.supervisor.emit('ticket', t)
      this.counts.filled++
      this.note('filled', q.title, `Filled ${g.n} ${side.toUpperCase()} at ${(g.cost / g.n).toFixed(1)}c, $${(g.cost / 100).toFixed(2)}.`)
    }
  }
}
