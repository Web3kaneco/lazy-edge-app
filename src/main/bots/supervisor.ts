// Every bot, one loop. Pull the board, requote each candidate from the live
// book, run each enabled bot's gates, place, then reconcile fills and
// settlements against the venue's own record. Runs only while the app is
// open (decision 14).
import { app } from 'electron'
import { EventEmitter } from 'node:events'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { ladderPrefix, newestBoxAt, propAges, type PropAges } from '@shared/proprungs'
import type { KalshiStream } from '../data/kalshiStream'
import type { ContractSide } from '@shared/signal'
import { join } from 'node:path'
import { checkLock, dayPct, rollDay, type LockDay, type LockState } from '@shared/profitlock'
import { acceptSideFor, apiTicketPicks, bestQuote, comboRfqContracts, fillMatches, fillPosition, pickCombo, type ComboLeg, type ComboPick, type QuoteReading } from '@shared/combos'
import { createHash } from 'node:crypto'
import { kalshiFee } from '../rules/fees'
import { tradingDay } from '@shared/day'
import { addExitFill, bidFromOtherAsk, exitFee, followExitDue, newExit, nothingHeld, runExitDue, paperExitFill, positionPnl, timeExitDue, withOrderTotals, type CashOutResult, type TicketExit } from '@shared/exits'
import { isLimitGate, type HeldBack, type LimitGate } from '@shared/limits'
import { takeWords } from '@shared/reasons'
import { rulesOf } from '@shared/review'
import type { AccountSettings, BotSettings, VenueId } from '@shared/schema'
import { playTags, type BotVerdict, type Signal, type VenueQuote } from '@shared/signal'
import { trendBook, trendOf, type TrendRecord, type TrendVerdict } from '@shared/trends'
import { REAL_VENUES, usableVenues, type NovigReading, type RealVenue } from '@shared/venues'
import { kalshiGameCode, kalshiRungs, nameKey, rankSlips, type KalshiRung, type Ranked } from '@shared/nflcombos'
import { v2Read, v2Verdict } from '@shared/combov2'
import { isMeasured, mainLines, mixedPicks } from '@shared/mixedcombos'
import { nbaPropLegs, nflBoardLegs, type PickLeg } from '@shared/parlays'
import { sideMid } from '@shared/marketfirst'
import { calibrate, onApiNumber, recordShift, withHonest, type Calibration } from '@shared/honest'
import { nflGameCodeFrom, ruledSlips } from '../combos/slips'
import { screen, type Candidate } from '../ai/agent'
import { accuracy } from './accuracy'
import { ai } from '../ai/registry'
import { lazyedge, NotSignedInError, PlanInactiveError } from '../data/lazyedge'
import { matchupOf, mlbEdges, nflBoardPhase, nflComebacks, nflInfoToKalshi, nbaLiveEdges, nbaRunSignals, nbaPicks, nbaProps, nbaRowProblem, nbaSpreadLadder, nflBoardRows, nflHotPlays, nflMarketMaps, type NflMarketMap, type Normalized } from '../data/normalize'
import { evaluate, preGates, type GateContext, type TradeDecision, type VenueState } from '../rules/gates'
import { kalshiTwin, type Position } from '../rules/stance'
import { heldContract, isOpen, ledger, type Ticket } from '../store/ledger'
import { missed } from '../store/missed'
import { candidates } from '../store/candidates'
import type { SeenBook } from '@shared/candidates'
import { keepSample } from '../store/samples'
import { PlayTrail } from './trail'
import { settingsStore } from '../store/settings'
import { terms } from '../store/terms'
import { KalshiVenue } from '../venues/kalshi'
import { NovigClient, novigEnvironment, novigProblem, type NovigEnvironment } from '../venues/novig'
import { NovigVenue } from '../venues/novigVenue'
import { attachNovigQuotes } from '../data/nbanovig'
import { attachNovigGameQuotes } from '../data/novigLines'
import { gameCodesFrom, scanArbs } from '../data/arbScan'
import { logArbScan } from '../store/arbLog'
import { openTrades, type OpenTrade, type VenuePosition } from '@shared/opentrades'
import { fillNflMoneylines, mapNflHotLines, mapNflHotProps, nflLadderEvents, nflPropEvents } from '../data/nflkalshi'
import { addEvenRungs, evenEvents, mapNbaProps, nbaGameCodes, nbaPropEvents } from '../data/nbakalshi'
import { PaperVenue } from '../venues/paper'
import { PolymarketVenue } from '../venues/polymarket'
import type { Venue } from '../venues/types'

const BOARD_EVERY_MS = 5 * 60_000 // pregame boards move slowly; live plays are polled every cycle
// One spread ladder call per live NBA game; every 30s keeps a full slate well
// inside the basic tier's 60 requests a minute.
const NBA_LADDER_EVERY_MS = 30_000
// Every three minutes (one was ten Novig rate limit refusals on 3 Dec), and
// quiet for ten after Novig refuses a read.
const ARB_SCAN_EVERY_MS = 3 * 60_000
const ARB_QUIET_MS = 10 * 60_000
// In game props are refused on a box line over 30s old (shared/proprungs.ts).
// On 2026-12-10 no in game prop traded all night, every one stale: the slate
// was read only inside the bot cycle and cached 30s, so a slow cycle and the
// cache together used up the limit. It is now read on its own timer, every 5s
// while an NBA game is live (12 reads a minute), every 30s otherwise.
// From 2026-12-12 every 3s while live (20 reads a minute).
const PROPS_TICK_MS = 3_000
const NBA_PROPS_EVERY_MS = 30_000
function anyNbaLive(body: unknown): boolean {
  return Array.isArray(body) && body.some((g: any) => g?.is_pregame === false && !g?.is_final)
}
// A bot that trades NBA props (alone or as combo legs) runs on each new box.
const tradesNbaProps = (b: BotSettings): boolean => b.market.sports.includes('NBA') && (b.market.lanes.includes('PROP') || b.market.lanes.includes('COMBO')) && b.market.phase !== 'pregame'
// A box kick never starts sooner than this after the last cycle began.
const BOX_KICK_MIN_GAP_MS = 2_000
// The Kalshi stream counts as live while a message came in this recently.
const STREAM_QUIET_MS = 15_000
// How far back a comeback run is counted.
const RUN_WINDOW_MS = 180_000
// The breath between a cycle that ran late and the next one.
const OVERRUN_GAP_MS = 1_000
// A switched off bot runs only as a Board preview, so once a minute at most:
// 18 previews every 10s cycle slowed the live bots' reads (2026-12-10).
const PREVIEW_RUN_EVERY_MS = 60_000
// NFL slips priced each pass, the likeliest first (2026-11-21).
const NFL_SLIPS_PRICED = 20
// A feed only switched off bots read, for the Board's preview.
const PREVIEW_EVERY_MS = 5 * 60_000
const LOCK_EVERY_MS = 30_000
// Quotes a paper or dry run bot may ask for and never take, across the app,
// in any hour; and how long a combo waits for makers to answer.
const PAPER_RFQ_PER_HOUR = 6
const COMBO_QUOTE_WAIT_S = 5
const LIVE_RFQ_PER_HOUR = 20

interface CycleTiming { venuesMs: number; feedMs: number; botsMs: number; tailMs: number; bots: Record<string, number>; props: PropAges | null }

// How a combo quote reads, once a live fill has confirmed it, and whether
// live combos were switched off by a fill that did not match.
interface ComboPricing { confirmed: QuoteReading | null; disabled: string | null }
const comboFile = (): string => join(app.getPath('userData'), 'combo-pricing.json')
export function readComboPricing(): ComboPricing {
  try { return existsSync(comboFile()) ? { confirmed: null, disabled: null, ...JSON.parse(readFileSync(comboFile(), 'utf8')) } : { confirmed: null, disabled: null } } catch { return { confirmed: null, disabled: 'the combo pricing file could not be read' } }
}
function writeComboPricing(p: ComboPricing): void {
  writeFileSync(comboFile(), JSON.stringify(p))
}

// The profit lock's record of the day, kept on disk so a restart keeps the
// day's start and high.
const lockFile = (): string => join(app.getPath('userData'), 'profitlock.json')
function readLockDay(): LockDay | null {
  try { return existsSync(lockFile()) ? JSON.parse(readFileSync(lockFile(), 'utf8')) as LockDay : null } catch { return null }
}
function writeLockDay(d: LockDay): void {
  try { writeFileSync(lockFile(), JSON.stringify(d)) } catch { /* the next reading writes it again */ }
}
const RECONCILE_EVERY_MS = 30_000
// Book reads run in parallel but are spaced to stay inside Kalshi's basic
// tier of 20 reads a second, shared with everything else the app reads.
const REQUOTE_CONCURRENCY = 6
const REQUOTE_SPACING_MS = 70
// Gates that only restate a bot's own settings. The Board shows them live;
// writing one ledger line per spread rung for them was 96% of the ledger.
const SETTINGS_GATES = new Set(['sport_not_enabled', 'lane_not_enabled', 'phase_not_enabled', 'label_not_enabled', 'label_never_traded', 'not_measured', 'no_trigger', 'quarter_not_enabled', 'pick_only', 'not_our_pick', 'prop_not_top', 'prop_side_off', 'prop_line', 'pregame_wait', 'start_unknown'])
// A bot is due a little early rather than a whole cycle late when the timer
// and its Poll every line up.
const POLL_SLACK_MS = 2000

export interface DecisionLogEntry {
  at: number
  botId: string
  botName: string
  title: string
  outcome: string
  detail: string
}

export interface SupervisorState {
  running: boolean
  lastCycleAt: number | null
  lastError: string | null
  signals: number
  refused: { source: string; reason: string; count: number }[]
  venues: Partial<Record<VenueId, VenueState & { configured: boolean }>>
  recent: DecisionLogEntry[]
  board: Signal[]
  // signal key -> what each bot whose market covers it would do this cycle.
  verdicts: Record<string, BotVerdict[]>
}

// What the money limits look like right now, for the Dashboard.
export interface LimitsState {
  // Open cost of live orders, the same sum the account exposure gate reads.
  openLiveUsd: number
  capUsd: number
  liveBots: number
  // Plays a limit held back today, one per bot and gate, most first.
  held: HeldBack[]
}

const today = tradingDay
// What filled, at the price it filled. A live order counts at its full
// ordered cost while it can still fill, and at this once it is done.
const filledCost = (filled: number, avgFillC: number | null, limitPriceC: number): number => (filled * (avgFillC ?? limitPriceC)) / 100
const openCost = (ts: Ticket[]): number => ts.filter((t) => isOpen(t) && t.status !== 'dry_run').reduce((s, t) => s + t.costUsd, 0)

// A run exit carries the side held, its deficit when bought and the points
// that sell it; any other exit is left as it is.
function withRun(exit: TicketExit, bot: BotSettings, signal: Signal): TicketExit {
  if (exit.mode !== 'run' || signal.team?.lead == null) return exit
  return { ...exit, run: { home: signal.signalType === 'BUY_HOME', down: -signal.team.lead, within: bot.exit.runWithin, stop: bot.exit.runStop } }
}

export class Supervisor extends EventEmitter {
  private timer: NodeJS.Timeout | null = null
  private busy = false
  // What the running cycle is doing, so one stuck on a call that never
  // answers says where (2026-12-08: the bots went quiet at 6:56 PM while the
  // maker kept going).
  private cycleStartedAt = 0
  private step = ''
  private stuckNoted = false
  private lastBoardAt = 0
  private lastReconcileAt = 0
  private boardCache: Normalized = { signals: [], refused: [] }
  // game_id -> the game as /v1/nfl/edges publishes it: the Kalshi tickers
  // from nfl_market_map, its kickoff and its status.
  private nflMaps: Record<string, NflMarketMap> = {}
  private nbaLadders = new Map<string, { at: number; rungs: unknown }>()
  private nbaPropsCache: { at: number; startedAt: number; body: unknown } | null = null
  // Feeds only switched off bots read, kept between their slower fetches.
  private previewFeeds = new Map<string, { at: number; n: Normalized }>()
  // Ticket id -> settlement passes spent waiting to read an exit's last fills.
  private settleTries = new Map<string, number>()
  private rfqTimes: number[] = []
  private liveRfqTimes: number[] = []
  // Combo key -> when it was last asked about.
  private comboTried = new Map<string, number>()
  private lastLockAt = 0
  private lockDay: LockDay | null = null
  private lockNowPct: number | null = null
  private skipSeen = new Set<string>()
  private guide = ''
  // One book read per signal per cycle, shared by every bot that looks at it.
  private requoting = new Map<string, Promise<Signal>>()
  private requoted = new Map<string, Signal>()
  // Kalshi's recent prices, edge ages and player counts (bots/trail.ts).
  private trail = new PlayTrail()
  private lastBookReadAt = 0
  private skipDay = today()
  // botId|gate -> the signals a money or pace limit held back today.
  private held = new Map<string, Set<string>>()
  private heldDay = ''
  private verdicts: Record<string, BotVerdict[]> = {}
  // Bot id (":preview" for a bot that is off) -> when its gates last ran.
  private lastRun = new Map<string, number>()
  readonly venues: Record<VenueId, Venue>
  // Novig is read for Home only until it becomes a venue bots trade on.
  readonly novig = new NovigClient()
  private novigRead: Omit<NovigReading, 'configured' | 'environment'> & { env: NovigEnvironment | null } = { kind: null, balanceUsd: null, subaccounts: 0, error: null, at: null, env: null }
  private novigReading: Promise<void> | null = null
  private openCache: { at: number; trades: OpenTrade[] } | null = null
  private novigPropsCache: { at: number; rows: unknown } | null = null
  private novigGamesCache: Partial<Record<'NBA' | 'NFL', { at: number; rows: unknown }>> = {}
  state: SupervisorState = { running: false, lastCycleAt: null, lastError: null, signals: 0, refused: [], venues: {}, recent: [], board: [], verdicts: {} }

  constructor() {
    super()
    this.venues = {
      // Paper rereads the real book at the moment it places.
      paper: new PaperVenue(() => this.paperState(), async (venue, contract, side) => {
        await this.bookSlot()
        return this.venues[venue].quote(contract, side)
      }),
      kalshi: new KalshiVenue(() => settingsStore.account().venues.kalshi.environment),
      polymarket: new PolymarketVenue(() => settingsStore.account().venues.polymarket.accountType),
      novig: new NovigVenue(this.novig)
    }
  }

  // Everything but the board, which is large and only the Board screen needs.
  // The limits are worked out fresh, so a cap saved on Account shows at once.
  publicState(): Omit<SupervisorState, 'board' | 'verdicts'> & { novig: NovigReading; limits: LimitsState; profitLock: LockState } {
    const { board: _b, verdicts: _v, ...rest } = this.state
    // Which venues have a key is known before the first cycle, so the Bots
    // screen can grey out a venue with no key while the engine is stopped.
    const venues = Object.fromEntries((Object.keys(this.venues) as VenueId[]).map((id) => [id, {
      balanceUsd: this.state.venues[id]?.balanceUsd ?? null,
      equityUsd: this.state.venues[id]?.equityUsd ?? null,
      configured: this.venues[id].configured()
    }]))
    return { ...rest, venues, novig: this.novigState(), limits: this.limits(), profitLock: this.lockState() }
  }

  // The last Novig reading, dropped when the key or environment changed since.
  private novigState(): NovigReading {
    const env = novigEnvironment()
    const configured = this.novig.configured()
    const r = configured && this.novigRead.env === env ? this.novigRead : { kind: null, balanceUsd: null, subaccounts: 0, error: null, at: null }
    const pause = (this.venues.novig as NovigVenue).paused()
    return { configured, environment: env, kind: r.kind, balanceUsd: r.balanceUsd, subaccounts: r.subaccounts, error: r.error, at: r.at, pausedUntil: pause?.until ?? null, pauseWhy: pause?.why ?? null }
  }

  // From the Novig card, once the location check has been refreshed: the
  // next live order may go to Novig again.
  resumeNovig(): NovigReading {
    ;(this.venues.novig as NovigVenue).resume()
    this.log('novig', 'Novig', 'Novig', 'novig_resumed','Novig is back for live bots; the next order there checks the location again.')
    return this.novigState()
  }

  // Reads Novig at most once a minute, or at once when asked (a key saved).
  // Never throws: a failure is kept, in plain words, for the card.
  async readNovig(force = false): Promise<void> {
    if (!this.novig.configured()) { this.novigRead = { kind: null, balanceUsd: null, subaccounts: 0, error: null, at: null, env: null }; return }
    if (!force && this.novigRead.at && Date.now() - this.novigRead.at < 60_000 && this.novigRead.env === novigEnvironment()) return
    if (this.novigReading) return this.novigReading
    const env = novigEnvironment()
    this.novigReading = (async () => {
      try {
        const a = await this.novig.account()
        this.novigRead = { kind: a.kind, balanceUsd: a.balanceUsd, subaccounts: a.subaccounts.length, error: null, at: Date.now(), env }
      } catch (err) {
        this.novigRead = { ...this.novigRead, error: novigProblem(err, env), at: Date.now(), env }
      } finally {
        this.novigReading = null
      }
    })()
    return this.novigReading
  }

  // Every open trade with money in it: Kalshi's own positions, named from the
  // ledger where a bot of ours made them, then open paper trades. Kept 15
  // seconds so Home can ask after every cycle without loading Kalshi.
  async openTrades(): Promise<{ trades: OpenTrade[]; error: string | null }> {
    if (this.openCache && Date.now() - this.openCache.at < 15_000) return { trades: this.openCache.trades, error: null }
    const tickets = ledger.active(60)
    let error: string | null = null
    const positions: VenuePosition[] = await (this.venues.kalshi as KalshiVenue).positions().catch((err): VenuePosition[] => {
      error = `Kalshi's positions could not be read: ${(err as Error).message.slice(0, 160)}`
      return []
    })
    positions.push(...await (this.venues.novig as NovigVenue).positions().catch((err) => {
      error = [error, `Novig's positions could not be read: ${(err as Error).message.slice(0, 160)}`].filter(Boolean).join(' ')
      return []
    }))
    const trades = openTrades(positions, tickets)
    if (!error) this.openCache = { at: Date.now(), trades }
    return { trades, error }
  }

  private limits(): LimitsState {
    const account = settingsStore.account()
    const bots = settingsStore.bots()
    const names = new Map(bots.map((b) => [b.id, b.name]))
    this.rollHeld()
    const held = [...this.held].map(([k, signals]) => {
      const [botId, gate] = k.split('|') as [string, LimitGate]
      return { gate, botId, botName: names.get(botId) ?? 'A deleted bot', plays: signals.size }
    }).sort((a, b) => b.plays - a.plays)
    return {
      openLiveUsd: openCost(ledger.active(2).filter((t) => t.venue !== 'paper')),
      capUsd: account.accountMaxOpenExposureUsd,
      liveBots: bots.filter((b) => b.enabled && b.mode === 'live').length,
      held
    }
  }

  // The day's held back plays, rebuilt from the ledger on a new day or a
  // restart, so the count is the day's and not the session's.
  private rollHeld(): void {
    if (this.heldDay === today()) return
    this.heldDay = today()
    this.held.clear()
    // Ledger files are cut at midnight UTC, so a trading day spans two.
    for (const e of ledger.events(2)) {
      if (e.type === 'skip' && today(e.at) === this.heldDay && isLimitGate(e.gate)) this.addHeld(e.botId, e.gate, e.signalKey)
    }
  }

  private addHeld(botId: string, gate: string, signalKey: string): void {
    const k = `${botId}|${gate}`
    let s = this.held.get(k)
    if (!s) this.held.set(k, (s = new Set()))
    s.add(signalKey)
  }

  start(): void {
    if (this.timer) return
    this.state.running = true
    // Live prices for the price check, if the speed lane has not opened it.
    this.stream?.start()
    void this.cycle(true)
    this.timer = setInterval(() => void this.cycle(), this.cadenceMs())
    this.propsTimer = setInterval(() => { this.readProps().catch(() => { /* counted; the cycle refuses props on an old slate */ }) }, PROPS_TICK_MS)
    this.emitState()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.propsTimer) clearInterval(this.propsTimer)
    this.propsTimer = null
    this.state.running = false
    this.emitState()
  }

  // Cadence follows the fastest enabled bot, never faster than ten seconds.
  private cadenceMs(): number {
    const bots = settingsStore.bots().filter((b) => b.enabled)
    return Math.max(10, Math.min(...bots.map((b) => b.pollS), 60)) * 1000
  }

  restartTimer(): void {
    if (!this.timer) return
    clearInterval(this.timer)
    this.timer = setInterval(() => void this.cycle(), this.cadenceMs())
  }

  // The kill switch also pulls every live order still on the book, resting or
  // partly filled. A cycle already running rechecks it before every order
  // (place), so nothing goes out after this returns.
  async killSwitch(on: boolean): Promise<void> {
    const account = settingsStore.account()
    settingsStore.saveAccount({ ...account, killSwitch: on })
    if (!on) return this.emitState()
    for (const t of ledger.active(2)) {
      // A resting exit is an open order too. Once Kalshi reports it done, what
      // it sold is kept and the rest is placed again after the release.
      if (t.venue !== 'paper' && t.exit?.status === 'resting' && t.exit.orderId) {
        try {
          await this.venues[t.venue].cancel(t.exit.orderId, t.contract)
          // It stays tracked until Kalshi reports it done, so whatever it sold
          // before the cancel is read from Kalshi, never guessed.
          const exit: TicketExit = { ...t.exit, killed: true }
          this.update(t, { exit })
          Object.assign(t, { exit })
        } catch (err) {
          this.log(t.botId, t.botName, t.title, 'cancel_failed', (err as Error).message)
        }
      }
      if ((t.status !== 'resting' && t.status !== 'partial') || !t.venueOrderId || t.venue === 'paper') continue
      try {
        await this.venues[t.venue].cancel(t.venueOrderId, t.contract)
        // Its final fills, so the position held is known exactly.
        const u = await this.venues[t.venue].status(t.venueOrderId, { contract: t.contract, side: t.side }).catch(() => null)
        const filled = u ? u.filledContracts : t.filledContracts
        const avgFillC = u?.avgFillC ?? t.avgFillC
        this.update(t, { status: filled > 0 ? 'partial' : 'cancelled', venueOrderId: null, filledContracts: filled, avgFillC, feeUsd: u?.feeUsd ?? t.feeUsd, costUsd: filledCost(filled, avgFillC, t.limitPriceC) })
      } catch (err) {
        this.log(t.botId, t.botName, t.title, 'cancel_failed', (err as Error).message)
      }
    }
    this.emitState()
  }

  // `force` runs every bot whether or not it is due, for a cycle the user asked for.
  // `boxKick` is a cycle started by a new box score: the prop bots run whether
  // or not they are due, other bots only when due, no previews, and the paper
  // bids, exits and profit lock wait for the regular cycle.
  async cycle(force = false, boxKick = false): Promise<void> {
    if (this.busy) { if (boxKick) this.kickPending = true; else this.checkStuck(); return }
    this.busy = true
    this.cycleStartedAt = Date.now()
    this.stuckNoted = false
    const timing: CycleTiming = { venuesMs: 0, feedMs: 0, botsMs: 0, tailMs: 0, bots: {}, props: null }
    try {
      const account = settingsStore.account()
      // Real money bots first, prop bots first among them, so a slow paper bot
      // never holds up a live order (12-11: two paper bots took 7s a cycle).
      const rank = (b: BotSettings): number => (b.mode === 'live' ? 0 : 2) + (tradesNbaProps(b) ? 0 : 1)
      const bots = settingsStore.bots().filter((b) => b.enabled).sort((a, b) => rank(a) - rank(b))
      // Balances first, so they show even when the data feed is down.
      this.step = 'reading venue balances'
      const venueStates = await this.readVenues()
      this.step = 'reading the LazyEdge guide'
      if (!this.guide) this.guide = await lazyedge.skill().catch(() => '')

      // Bots that are switched off still load their sports and are evaluated
      // as a preview, so the Board can show what they would take.
      const everyBot = settingsStore.bots()
      this.step = 'reading the LazyEdge feed'
      timing.venuesMs = Date.now() - this.cycleStartedAt
      const feedStart = Date.now()
      const fed = await this.feed(everyBot)
      // The honest chance (shared/honest.ts) before any gate reads a play: the
      // comeback record and the user's own record only ever lower our chance.
      const calib = this.calibration()
      const feed = { ...fed, signals: fed.signals.map((s) => withHonest(this.withStart(s), calib)) }
      this.state.signals = feed.signals.length
      this.state.refused = tally(feed.refused)
      // Read only, off to the side: never holds up a bot or an exit.
      this.maybeScanArbs(fed.signals)

      this.requoting.clear()
      this.requoted.clear()
      this.trail.prune(Date.now())
      this.trail.noteCounts(feed.signals, Date.now())
      const prev = this.state.verdicts
      this.verdicts = {}
      // Poll every is per bot. The engine cycles at the fastest bot's pace and
      // runs each bot once it is due; one not yet due keeps last time's
      // verdicts on the Board.
      const now = Date.now()
      const run = async (bot: BotSettings, preview: boolean): Promise<void> => {
        const key = preview ? `${bot.id}:preview` : bot.id
        const every = preview ? Math.max(bot.pollS * 1000, PREVIEW_RUN_EVERY_MS) : bot.pollS * 1000
        const kicked = boxKick && !preview && tradesNbaProps(bot)
        if ((boxKick && preview) || (!force && !kicked && now - (this.lastRun.get(key) ?? 0) < every - POLL_SLACK_MS)) {
          for (const [k, list] of Object.entries(prev)) {
            const kept = list.filter((v) => v.botId === bot.id)
            if (kept.length) (this.verdicts[k] ??= []).push(...kept)
          }
          return
        }
        this.lastRun.set(key, now)
        this.step = `${preview ? 'previewing' : 'running'} ${bot.name}`
        const botStart = Date.now()
        // One bot's fault never stops the others or the exits below.
        try {
          await this.runBot(bot, account, feed.signals, venueStates, preview)
        } catch (err) {
          if (err instanceof NotSignedInError || err instanceof PlanInactiveError) throw err
          if (!preview) this.log(bot.id, bot.name, 'this cycle', 'bot_error', (err as Error).message.slice(0, 200))
        }
        timing.bots[`${preview ? 'preview ' : ''}${bot.name}`] = Date.now() - botStart
      }
      timing.feedMs = Date.now() - feedStart
      // The prop numbers' age as the bots read them, not after they ran.
      timing.props = propAges(feed.signals, Date.now())
      for (const bot of bots) await run(bot, false)
      for (const bot of everyBot.filter((b) => !b.enabled)) await run(bot, true)
      timing.botsMs = Date.now() - feedStart - timing.feedMs
      const tailStart = Date.now()
      // The board shows the live price wherever a bot read the book this cycle.
      // It is grouped by game on screen, so it carries the whole slate.
      this.state.board = feed.signals.slice(0, 3000).map((s) => this.requoted.get(s.key) ?? s)
      this.state.verdicts = this.verdicts

      if (boxKick) { this.boxKicks++; timing.tailMs = 0; this.state.lastError = null; return }
      // Paper bids every cycle, so one fills the moment the ask comes down.
      this.step = 'paper bids'
      await this.paperBids()
      // Exits every cycle, so a mark exit sells while the bid is still there.
      this.step = 'exits'
      await this.manageExits()
      this.step = 'the profit lock'
      await this.checkProfitLock()
      if (Date.now() - this.lastReconcileAt > RECONCILE_EVERY_MS) {
        this.lastReconcileAt = Date.now()
        this.step = 'checking orders against the venues'
        await this.reconcile()
      }
      accuracy.maybeRun(this.venues.kalshi as KalshiVenue, () => ledger.tickets(30))
      timing.tailMs = Date.now() - tailStart
      this.state.lastError = null
    } catch (err) {
      this.state.lastError = err instanceof NotSignedInError || err instanceof PlanInactiveError
        ? err.message
        : `Cycle failed: ${(err as Error).message}`
    } finally {
      this.state.lastCycleAt = Date.now()
      this.noteCycle(timing, boxKick)
      this.busy = false
      this.step = ''
      this.emitState()
      // A box that landed while this cycle ran gets its own run now.
      if (this.kickPending && this.timer) { this.kickPending = false; setImmediate(() => void this.cycle(false, true)) }
      // A cycle that ran past the engine's pace starts the next one a second
      // after it ends (2026-12-12): before, the timer's tick that fell inside
      // it was dropped, and a 14s cycle on a 10s pace looked every 20s.
      else if (!boxKick && this.timer && Date.now() - this.cycleStartedAt > this.cadenceMs()) setTimeout(() => { if (this.timer && !this.busy) void this.cycle() }, OVERRUN_GAP_MS)
    }
  }

  // A new box score landed: run the prop bots now, or right after the cycle
  // that is running. Only while the engine runs and a prop bot is on.
  private kickPending = false
  private boxKicks = 0
  private boxSeen = new Map<string, number>()
  private noteBoxes(body: unknown): void {
    let landed = false
    for (const [game, at] of newestBoxAt(body)) {
      if (at > (this.boxSeen.get(game) ?? 0)) { if (this.boxSeen.has(game)) landed = true; this.boxSeen.set(game, at) }
    }
    if (!landed || !this.timer || !settingsStore.bots().some((b) => b.enabled && tradesNbaProps(b))) return
    if (this.busy) { this.kickPending = true; return }
    if (Date.now() - this.cycleStartedAt < BOX_KICK_MIN_GAP_MS) { this.kickPending = true; setTimeout(() => { if (this.kickPending && !this.busy && this.timer) { this.kickPending = false; void this.cycle(false, true) } }, BOX_KICK_MIN_GAP_MS); return }
    void this.cycle(false, true)
  }

  // A cycle running over two minutes is stuck on a call that never answered:
  // said on the Dashboard with where, and once in the ledger. It is not
  // started again over the top, so no order is ever placed twice.
  // The NBA props slate on its own timer (2026-12-11), so a slow cycle never
  // ages the numbers a prop bot reads: every PROPS_TICK_MS while a game is
  // live, every NBA_PROPS_EVERY_MS otherwise, and only while an enabled bot
  // trades NBA props. The cycle reads whatever this last fetched.
  // Each live NBA game's home lead over the last 10 minutes, from the edge
  // feed (2026-12-12): how much of a deficit a team has cut lately, and the
  // score the run exit reads.
  private leads = new Map<string, { at: number; homeLead: number }[]>()
  private noteLeads(body: unknown, now: number): void {
    const day = tradingDay(now)
    const lines: string[] = []
    for (const r of Array.isArray(body) ? (body as any[]) : []) {
      const h = Number(r?.home_score), a = Number(r?.away_score)
      if (!r?.game_id || !Number.isFinite(h) || !Number.isFinite(a) || String(r.clock ?? '') === 'PRE') continue
      const gid = String(r.game_id)
      const list = this.leads.get(gid) ?? []
      if (!list.length || list[list.length - 1]!.homeLead !== h - a || now - list[list.length - 1]!.at > 30_000) list.push({ at: now, homeLead: h - a })
      while (list.length && now - list[0]!.at > 600_000) list.shift()
      this.leads.set(gid, list)
      // The comeback spots, for grading entries and exits over the nights.
      if (r.comeback_cover_prob != null || (Number(r.period) >= 3 && Math.abs(h - a) >= 3)) {
        lines.push(JSON.stringify({ at: now, gameId: gid, period: r.period ?? null, clock: r.clock ?? null, homeLead: h - a, mid: r.kalshi_implied ?? null, ourHome: r.our_prob ?? null, trailing: r.comeback_trailing_team ?? null, deficit: r.comeback_deficit ?? null, coverP: r.comeback_cover_prob ?? null, winP: r.comeback_win_prob ?? null, bucket: r.comeback_bucket ?? null, tier: r.comeback_tier ?? null, momentum: r.momentum_state ?? null, velocity: r.edge_velocity ?? null, homeTicker: r.kalshi_home_ticker ?? null, awayTicker: r.kalshi_away_ticker ?? null, runPtsHome: this.runPts(gid, true, now), runPtsAway: this.runPts(gid, false, now) }))
      }
    }
    if (!lines.length) return
    try {
      const dir = join(app.getPath('userData'), 'runs')
      mkdirSync(dir, { recursive: true })
      appendFileSync(join(dir, `${day}.jsonl`), lines.join('\n') + '\n')
    } catch { /* a record only */ }
  }
  // Points of its deficit a team cut in the last 3 minutes (negative when the
  // gap grew); null without 2 minutes of score behind it.
  private runPts(gameId: string, home: boolean, now: number): number | null {
    const list = this.leads.get(gameId)
    if (!list?.length) return null
    const then = list.find((x) => now - x.at <= RUN_WINDOW_MS)
    if (!then || now - then.at < 120_000) return null
    const d = list[list.length - 1]!.homeLead - then.homeLead
    return home ? d : -d
  }

  private propsTimer: NodeJS.Timeout | null = null
  private propsInFlight: { startedAt: number; p: Promise<unknown> } | null = null
  private propsReads = { n: 0, failed: 0, ms: 0 }
  private async readProps(force = false): Promise<void> {
    if (this.propsInFlight) { await this.propsInFlight.p; return }
    const wanted = settingsStore.bots().some((b) => b.enabled && b.market.sports.includes('NBA') && (b.market.lanes.includes('PROP') || b.market.lanes.includes('COMBO')))
    if (!wanted && !force) return
    const now = Date.now()
    const every = anyNbaLive(this.nbaPropsCache?.body) ? PROPS_TICK_MS : NBA_PROPS_EVERY_MS
    if (!force && this.nbaPropsCache && now - this.nbaPropsCache.at < every - 500) return
    await this.fetchProps(!force)
  }

  // The one reader of /v1/nba/props (2026-12-12). The engine and the speed
  // lane each read it every 3s before, about 40 calls a minute for the same
  // rows, and a score that woke the lane never reached the prop bots. Now a
  // read in flight is shared, and every read checks for a new box score.
  private fetchProps(noteBoxes = true): Promise<unknown> {
    if (this.propsInFlight) return this.propsInFlight.p
    const t0 = Date.now()
    const p = (async () => {
      try {
        const body = await lazyedge.nbaProps()
        this.nbaPropsCache = { at: Date.now(), startedAt: t0, body }
        keepSample('nba-props', body, Date.now())
        if (noteBoxes) this.noteBoxes(body)
        return body
      } catch (err) {
        this.propsReads.failed++
        if (!(err instanceof NotSignedInError || err instanceof PlanInactiveError)) keepSample('nba-props-error', { error: (err as Error).message }, Date.now())
        throw err
      } finally {
        this.propsReads.n++
        this.propsReads.ms += Date.now() - t0
        this.propsInFlight = null
      }
    })()
    this.propsInFlight = { startedAt: t0, p }
    return p
  }

  // The props rows for the speed lane: the engine's last read if it is at most
  // maxAgeMs old and began after notBefore (a score's time), else a read
  // already on its way that began after it, else a new one.
  async nbaPropsShared(maxAgeMs: number, notBefore = 0): Promise<unknown> {
    const c = this.nbaPropsCache
    if (c && Date.now() - c.at <= maxAgeMs && c.startedAt >= notBefore) return c.body
    const f = this.propsInFlight
    if (f && f.startedAt >= notBefore) return f.p
    if (f) await f.p.catch(() => null)
    return this.fetchProps()
  }

  // Where each cycle's time went, in speed/cycles-<day>.jsonl: every cycle
  // slower than the engine's pace, and one a minute otherwise, with how old
  // the in game prop numbers were (2026-12-11).
  private lastCycleLogAt = 0
  private noteCycle(t: CycleTiming, boxKick = false): void {
    const now = Date.now()
    const totalMs = now - this.cycleStartedAt
    // Every box kick is written, so the night shows how old each box was when
    // the prop bots read it.
    if (!boxKick && totalMs <= this.cadenceMs() && now - this.lastCycleLogAt < 60_000) return
    this.lastCycleLogAt = now
    const slowest = Object.entries(t.bots).sort((a, b) => b[1] - a[1]).slice(0, 5)
    try {
      const dir = join(app.getPath('userData'), 'speed')
      mkdirSync(dir, { recursive: true })
      appendFileSync(join(dir, `cycles-${tradingDay(now)}.jsonl`), `${JSON.stringify({ at: now, boxKick, boxKicks: this.boxKicks, totalMs, cadenceMs: this.cadenceMs(), venuesMs: t.venuesMs, feedMs: t.feedMs, botsMs: t.botsMs, tailMs: t.tailMs, slowest, props: t.props, propsSlateAgeS: this.nbaPropsCache ? Math.round((now - this.nbaPropsCache.at) / 1000) : null, propsReads: { ...this.propsReads, avgMs: this.propsReads.n ? Math.round(this.propsReads.ms / this.propsReads.n) : null }, streamReads: this.streamReads, webReads: this.webReads, novigReads: this.novigReads, novigMs: this.novigMs, error: this.state.lastError })}\n`)
    this.propsReads = { n: 0, failed: 0, ms: 0 }
    this.streamReads = 0
    this.webReads = 0
    this.novigReads = 0
    this.novigMs = 0
    } catch { /* timing is a record only */ }
  }

  private checkStuck(): void {
    const ms = Date.now() - this.cycleStartedAt
    if (!this.cycleStartedAt || ms < 120_000) return
    this.state.lastError = `The engine has been stuck for ${Math.round(ms / 60_000)} min at: ${this.step || 'starting a cycle'}. No bot can trade until it finishes; restarting the app clears it.`
    this.emitState()
    if (!this.stuckNoted) {
      this.stuckNoted = true
      ledger.append({ type: 'note', at: Date.now(), botId: null, text: `Engine stuck over 2 minutes at: ${this.step || 'starting a cycle'}` })
    }
  }

  // ── Arbitrage scan (read only) ───────────────────────────────────────
  // Once a minute, while a Novig key is saved, every NBA and NFL game the feed
  // carried is priced on both venues and any pair that pays $1 for less than
  // $1 after both fees is written to arbs/<day>.jsonl (data/arbScan.ts). It
  // places nothing and never waits in the cycle.
  private arbScanAt = 0
  private arbScanning = false
  private arbQuietUntil = 0
  private maybeScanArbs(signals: Signal[]): void {
    if (this.arbScanning || Date.now() - this.arbScanAt < ARB_SCAN_EVERY_MS || Date.now() < this.arbQuietUntil || !this.venues.novig.configured()) return
    const games = gameCodesFrom(signals)
    if (!games.length) return
    this.arbScanning = true
    this.arbScanAt = Date.now()
    const kalshi = this.venues.kalshi as KalshiVenue
    void scanArbs(games, {
      novigGames: (sport) => (sport === 'NBA' ? lazyedge.nbaNovig() : lazyedge.nflNovig()),
      novigProps: () => lazyedge.nbaNovigProps(),
      eventMarkets: (event) => kalshi.eventMarkets(event, ARB_SCAN_EVERY_MS / 2),
      kalshiBook: (ticker, side) => kalshi.quote(ticker, side),
      novigBook: (outcomeId) => this.venues.novig.quote(outcomeId, 'yes'),
      spacingMs: 400
    }).then((scan) => {
      // Novig said slow down: no scan for ten minutes, so the bots keep
      // their Novig reads.
      if (scan.rateLimited) this.arbQuietUntil = Date.now() + ARB_QUIET_MS
      logArbScan(scan)
      keepSample('arb-scan', { games: scan.games, compared: scan.compared, candidates: scan.candidates.length, confirmed: scan.candidates.filter((c) => c.confirmed).length, closest: scan.closest, errors: scan.errors })
    }).catch(() => undefined).finally(() => { this.arbScanning = false })
  }

  // ── Data ─────────────────────────────────────────────────────────────

  private async feed(bots: BotSettings[]): Promise<Normalized> {
    const now = Date.now()
    const sports = new Set(bots.flatMap((b) => b.market.sports))
    // With no bot enabled the board still loads, so the user can see it.
    const browsing = !sports.size
    if (browsing) { sports.add('NBA'); sports.add('NFL') }
    const out: Normalized = { signals: [], refused: [] }
    const add = (n: Normalized): void => { out.signals.push(...n.signals); out.refused.push(...n.refused) }
    // A feed that fails is shown as refused and the others still load, so an
    // NFL outage never stops NBA bots or the exits (the API audit, 2026-11-20).
    // Signed out or an inactive plan stops everything, as it must.
    const safely = async (source: string, fn: () => Promise<void>): Promise<void> => {
      try { await fn() } catch (err) {
        if (err instanceof NotSignedInError || err instanceof PlanInactiveError) throw err
        out.refused.push({ source, reason: (err as Error).message.slice(0, 80) })
      }
    }
    // A feed only switched off bots read is for the Board's preview, so it is
    // fetched every few minutes rather than every cycle: in November the MLB
    // starter alone, switched off, cost a call every ten seconds (the API
    // audit, 2026-11-20). A feed a bot that is on reads is fetched every cycle.
    const running = new Set(bots.filter((b) => b.enabled).flatMap((b) => b.market.sports))
    const feedFor = async (key: string, active: boolean, source: string, fn: () => Promise<void>): Promise<void> => {
      const kept = this.previewFeeds.get(key)
      if (!active && kept && now - kept.at < PREVIEW_EVERY_MS) { add(kept.n); return }
      const s0 = out.signals.length
      const r0 = out.refused.length
      await safely(source, fn)
      this.previewFeeds.set(key, { at: now, n: { signals: out.signals.slice(s0), refused: out.refused.slice(r0) } })
    }

    if (sports.has('NFL')) await feedFor('NFL', running.has('NFL'), 'nfl', async () => {
      if (now - this.lastBoardAt > BOARD_EVERY_MS) {
        const edges = await lazyedge.nflEdges()
        this.nflMaps = nflMarketMaps(edges)
        const games: any[] = Array.isArray(edges) ? edges : edges?.games ?? edges?.edges ?? []
        const board: Normalized = { signals: [], refused: [] }
        for (const g of games) {
          if (!g?.game_id || String(g.status ?? '').toUpperCase().includes('FINAL')) continue
          try {
            // {game_id, as_of, n_rows, rows}; rows carry no timestamp of their
            // own, so the board's as_of stands in until the live requote.
            const res = await lazyedge.nflBoard(String(g.game_id))
            keepSample(`nfl-board-${String(g.game_id)}`, res, now)
            const rows = (res?.rows ?? []).map((r: any) => ({ updated_at: res?.as_of, ...r }))
            const n = nflBoardRows(rows, now)
            const matchup = matchupOf(g)
            if (matchup) for (const s of n.signals) s.matchup = matchup
            board.signals.push(...n.signals); board.refused.push(...n.refused)
          } catch (err) {
            board.refused.push({ source: 'nfl.board', reason: (err as Error).message.slice(0, 80) })
          }
        }
        this.boardCache = board
        this.lastBoardAt = now
      }
      // Games the API's market map gives no moneyline ticker are matched to
      // Kalshi's own game markets (data/nflkalshi.ts), board and hot plays alike.
      const live = await lazyedge.nflLivePlays()
      keepSample('nfl-live-plays', live, now)
      // Every game in the air on every tick, for a bot that buys comebacks
      // (label COMEBACK, 2026-12-22); read only while one is on.
      const wantsComebacks = bots.some((b) => b.enabled && b.market.sports.includes('NFL') && (b.market.labels as string[]).includes('COMEBACK'))
      const state = wantsComebacks ? await lazyedge.nflLive() : null
      if (state) keepSample('nfl-live', state, now)
      const gameIds = [...Object.keys(this.nflMaps), ...this.boardCache.signals.map((s) => s.gameId), ...((live?.plays ?? []) as any[]).map((p) => String(p?.game_id ?? '')).filter(Boolean), ...(Array.isArray(state) ? state : []).map((g: any) => String(g?.game_id ?? '')).filter(Boolean)]
      add({ signals: [], refused: await this.matchNflMoneylines(gameIds) })
      // The board is cached for five minutes, so whether its game has kicked
      // off is worked out again every cycle.
      const unmatched: { source: string; reason: string }[] = []
      const matchedBoard = nflInfoToKalshi(this.boardCache.signals, this.nflMaps, unmatched).map((s) => ({ ...s, ...nflBoardPhase(this.nflMaps[s.gameId], now) }))
      add({ refused: [...this.boardCache.refused, ...unmatched], signals: matchedBoard })
      const hot = nflHotPlays(live, now, this.nflMaps)
      // Live player props have no contract from the API; each is matched to
      // its Kalshi market here, the way the slips' legs are.
      const rungs = new Map<string, KalshiRung[]>()
      for (const event of nflPropEvents(live, this.nflMaps)) {
        const markets = await (this.venues.kalshi as KalshiVenue).eventMarkets(event)
        if (markets) rungs.set(event, kalshiRungs(event, markets))
      }
      mapNflHotProps(live, hot, this.nflMaps, rungs)
      // In game totals and spreads at a line the market map does not name
      // take Kalshi's rung at that line from the game's full ladder.
      const ladders = new Map<string, unknown[]>()
      for (const event of nflLadderEvents(live, this.nflMaps)) {
        const markets = await (this.venues.kalshi as KalshiVenue).eventMarkets(event)
        if (markets) ladders.set(event, markets)
      }
      mapNflHotLines(live, hot, this.nflMaps, ladders)
      add(hot)
      if (state) add(nflComebacks(state, now, this.nflMaps))
    })
    if (sports.has('MLB')) await feedFor('MLB', running.has('MLB'), 'mlb', async () => { add(mlbEdges(await lazyedge.mlbEdges(), now)) })
    if (sports.has('NBA')) await feedFor('NBA', running.has('NBA'), 'nba', async () => {
      const live = await lazyedge.nbaLive()
      // Each game's scheduled tip, for the pregame window (agent guide: every
      // NBA edge row carries tip_time, UTC).
      for (const r of Array.isArray(live) ? live : []) {
        const tip = r?.tip_time ? Date.parse(String(r.tip_time)) : NaN
        if (r?.game_id && Number.isFinite(tip)) this.nbaTips.set(String(r.game_id), tip)
      }
      add(nbaLiveEdges(live, now))
      // Every game's score, for runs and the run exit, and the comeback spots
      // in runs/<day>.jsonl for grading (2026-12-12).
      this.noteLeads(live, now)
      if (bots.some((b) => b.entry.run && b.market.sports.includes('NBA'))) {
        const runs = nbaRunSignals(live, now)
        for (const s of runs.signals) s.runPts = this.runPts(s.gameId, s.signalType === 'BUY_HOME', now)
        add(runs)
      }
      // A bot that buys our pick reads /v1/nba/picks. If that cannot be read,
      // the picks are built from the live feed's own rows instead, and the
      // reason shows as refused. A pick on a contract the edge feed already
      // carries is that same signal, so it is not added twice.
      if (bots.some((b) => b.entry.basis === 'pick' && b.market.sports.includes('NBA'))) {
        let picks: Normalized
        try {
          picks = nbaPicks(await lazyedge.nbaPicks(), now)
        } catch (err) {
          out.refused.push({ source: 'nba.picks', reason: `${(err as Error).message.slice(0, 80)}; picks built from the live feed` })
          const built = nbaLiveEdges(live, now, true)
          picks = { refused: [], signals: built.signals.filter((s) => s.pickOnly) }
        }
        const have = new Set(out.signals.map((s) => s.key))
        add({ refused: picks.refused, signals: picks.signals.filter((s) => !have.has(s.key)) })
      }
      const wantSpreads = browsing || bots.some((b) => b.market.sports.includes('NBA') && b.market.lanes.includes('SPREAD'))
      for (const row of wantSpreads && Array.isArray(live) ? live : []) {
        // A stale game's ladder is priced off a stale margin; skip the call.
        if (!row?.game_id || nbaRowProblem(row)) continue
        const gid = String(row.game_id)
        let cached = this.nbaLadders.get(gid)
        if (!cached || now - cached.at > NBA_LADDER_EVERY_MS) {
          try {
            cached = { at: now, rungs: await lazyedge.nbaSpreadLadder(gid) }
            this.nbaLadders.set(gid, cached)
          } catch (err) {
            out.refused.push({ source: 'nba.spread', reason: (err as Error).message.slice(0, 80) })
            continue
          }
        }
        add(nbaSpreadLadder(row, cached.rungs, now))
      }
    })
    // Player props only load for a bot that trades the props lane: the slate
    // is several hundred rows, cached for 30s.
    const props = (b: BotSettings): boolean => b.market.sports.includes('NBA') && b.market.lanes.includes('PROP')
    if (sports.has('NBA') && bots.some(props)) await feedFor('NBA_PROP', bots.some((b) => b.enabled && props(b)), 'nba.props', async () => {
      // The props timer keeps the slate fresh; the cycle reads it here itself
      // only when the timer has not (just started, a switched off bot's
      // preview, or reads failing).
      if (!this.nbaPropsCache || now - this.nbaPropsCache.at > NBA_PROPS_EVERY_MS) {
        try {
          await this.readProps(true)
        } catch (err) {
          if (err instanceof NotSignedInError || err instanceof PlanInactiveError) throw err
          out.refused.push({ source: 'nba.props', reason: (err as Error).message.slice(0, 80) })
        }
      }
      if (this.nbaPropsCache) {
        const n = nbaProps(this.nbaPropsCache.body, this.nbaPropsCache.at)
        // Props the API gave no Kalshi contract take Kalshi's market for the
        // same player and line (data/nbakalshi.ts). The game codes come from
        // the NBA game tickers the other feeds carried this cycle.
        const codes = nbaGameCodes(out.signals)
        const rungs = new Map<string, KalshiRung[]>()
        for (const event of nbaPropEvents(n, codes)) {
          const markets = await (this.venues.kalshi as KalshiVenue).eventMarkets(event)
          // A settled rung is no longer a market.
          const open = (markets ?? []).filter((m: any) => !m?.status || ['active', 'open'].includes(String(m.status)))
          if (markets) rungs.set(event, kalshiRungs(event, open))
        }
        const matched = mapNbaProps(n, codes, rungs)
        // Near even rungs, read only while an enabled bot buys them
        // (shared/proprungs.ts): each off even prop's Kalshi ladder, its
        // prices no older than 15 seconds.
        let even: ReturnType<typeof addEvenRungs> | null = null
        if (bots.some((b) => b.enabled && props(b) && b.market.propLine === 'even')) {
          const ladders = new Map<string, readonly unknown[]>()
          for (const event of evenEvents(n)) {
            const markets = await (this.venues.kalshi as KalshiVenue).eventMarkets(event, 15_000)
            if (markets) ladders.set(event, markets)
          }
          even = addEvenRungs(n, ladders)
        }
        // Novig's price for the same prop, beside Kalshi's, once the bots have
        // a Novig trading key: the route buys wherever it is cheaper after fees.
        if (this.venues.novig.configured()) {
          try {
            if (!this.novigPropsCache || now - this.novigPropsCache.at > 15_000) this.novigPropsCache = { at: now, rows: await lazyedge.nbaNovigProps() }
            const added = attachNovigQuotes(n.signals, this.novigPropsCache.rows)
            keepSample('nba-novig-read', { rows: Array.isArray(this.novigPropsCache.rows) ? this.novigPropsCache.rows.length : 0, attached: added }, now)
          } catch (err) {
            out.refused.push({ source: 'nba.novig', reason: (err as Error).message.slice(0, 80) })
          }
        }
        // What the reader made of the reply, beside the reply itself
        // (2026-11-27: a night of NBA games with no prop reaching any bot).
        const why: Record<string, number> = {}
        for (const r of n.refused) why[r.reason.replace(/^.* has no /, 'player has no ').replace(/line at [\d.]+/, 'line at that number')] = (why[r.reason.replace(/^.* has no /, 'player has no ').replace(/line at [\d.]+/, 'line at that number')] ?? 0) + 1
        keepSample('nba-props-read', { signals: n.signals.length, matchedToKalshi: matched, games: codes.size, refused: why, ...(even ? { nearEven: even } : {}) }, now)
        add(n)
      }
    })
    if (sports.has('WC')) {
      // Not wired yet: shown as refused so the gap is visible rather than
      // silently trading nothing.
      out.refused.push({ source: 'wc', reason: 'normaliser pending' })
    }
    // Novig's price on the same game lines, beside Kalshi's, read only for a
    // live bot that ticks Novig and trades that sport's game lines: a paper
    // bot prices off Kalshi alone (rules/gates.ts route).
    if (this.venues.novig.configured()) {
      for (const sport of ['NBA', 'NFL'] as const) {
        const wanted = bots.some((b) => b.enabled && b.mode === 'live' && b.market.venues.includes('novig') && b.market.sports.includes(sport) && b.market.lanes.some((l) => l === 'MONEYLINE' || l === 'SPREAD' || l === 'TOTAL'))
        if (!wanted || !out.signals.some((s) => s.sport === sport && (s.lane === 'MONEYLINE' || s.lane === 'SPREAD' || s.lane === 'TOTAL'))) continue
        try {
          const kept = this.novigGamesCache[sport]
          const rows = kept && now - kept.at <= 15_000 ? kept.rows : await (sport === 'NBA' ? lazyedge.nbaNovig() : lazyedge.nflNovig())
          if (!kept || now - kept.at > 15_000) this.novigGamesCache[sport] = { at: now, rows }
          const added = attachNovigGameQuotes(out.signals, rows, sport)
          keepSample(`${sport.toLowerCase()}-novig-games-read`, { games: Array.isArray(rows) ? rows.length : 0, attached: added }, now)
        } catch (err) {
          if (err instanceof NotSignedInError || err instanceof PlanInactiveError) throw err
          out.refused.push({ source: `${sport.toLowerCase()}.novig`, reason: (err as Error).message.slice(0, 80) })
        }
      }
    }
    return out
  }

  // The board's price is when it was published, not when the book last
  // moved. Every candidate is requoted from the live book before the gates
  // run, and its edge is recomputed at the price that can actually be paid.
  // Kalshi's live prices over its websocket (data/kalshiStream.ts): every NBA
  // and NFL market, sent on each change, so a connected top is about a second
  // fresh. Before 2026-12-12 every play's book was read again over the web,
  // 70ms apart, and two paper bots spent 7s a cycle on it.
  private stream: KalshiStream | null = null
  private streamReads = 0
  private webReads = 0
  private novigReads = 0
  private novigMs = 0
  setStream(s: KalshiStream): void { this.stream = s }
  private streamQuote(contract: string, side: ContractSide): { ask: number | null; askSize: number | null; bid: number | null } | null {
    const s = this.stream
    // Live only while messages are arriving: a quiet socket is not trusted.
    if (!s || !s.connected() || s.lastMessageAt === null || Date.now() - s.lastMessageAt > STREAM_QUIET_MS) return null
    const top = s.top(contract)
    if (!top || (top.askC === null && top.bidC === null)) return null
    if (side === 'yes') return { ask: top.askC === null ? null : top.askC / 100, askSize: top.askSize, bid: top.bidC === null ? null : top.bidC / 100 }
    return { ask: top.bidC === null ? null : (100 - top.bidC) / 100, askSize: top.bidSize ?? null, bid: top.askC === null ? null : (100 - top.askC) / 100 }
  }

  // `kalshiOnly` is a paper bot's read: paper prices off Kalshi, never Novig
  // (gates.ts route), so a Novig book is not read for it and its feed price is
  // left out of the edge (2026-12-18: NBA In Game Data, paper, spent 15s of
  // every cycle reading about 60 Novig books it could not use).
  private async requote(signal: Signal, streamOnly = false, kalshiOnly = false): Promise<Signal> {
    const quotes: VenueQuote[] = []
    const unread = new Set<VenueQuote>()
    for (const q of signal.quotes) {
      const live = q.venue === 'kalshi' ? this.streamQuote(q.contract, q.side) : null
      if (live) { this.streamReads++; quotes.push({ ...q, ask: live.ask, askSize: live.askSize, bid: live.bid, priceAgeS: 0, feeRate: null }); continue }
      // A preview of a bot that is off never reads a book over the web: it
      // keeps the feed's price (12-16: two previews took 100s a cycle).
      if (streamOnly) { quotes.push(q); continue }
      if (kalshiOnly && q.venue === 'novig') { quotes.push(q); unread.add(q); continue }
      const startedAt = Date.now()
      try {
        const venue = this.venues[q.venue]
        if (q.venue !== 'novig') await this.bookSlot()
        this.webReads++
        if (q.venue === 'novig') this.novigReads++
        // A Kalshi read seeds the price stream, so the next cycle finds this
        // market there until Kalshi sends a change.
        const stream = this.stream
        const fresh = q.venue === 'kalshi' && stream?.connected()
          ? await (async () => {
            const started = Date.now()
            const both = await (venue as KalshiVenue).quoteBoth(q.contract)
            const c = (x: number | null): number | null => (x === null ? null : Math.round(x * 10000) / 100)
            stream.seed(q.contract, { bidC: c(both.yes.bid ?? null), askC: c(both.yes.ask), askSize: both.yes.askSize, bidSize: both.no.askSize }, started)
            return both[q.side]
          })()
          : await venue.quote(q.contract, q.side)
        const feeRate = q.venue === 'polymarket' ? await (venue as PolymarketVenue).feeRate(q.contract) : fresh?.feeRate ?? null
        quotes.push(fresh ? { ...q, ask: fresh.ask, askSize: fresh.askSize, bid: fresh.bid ?? null, priceAgeS: fresh.priceAgeS, feeRate } : { ...q, priceAgeS: null })
      } catch {
        quotes.push({ ...q, priceAgeS: null }) // unreadable book is stale, never trusted
      } finally {
        if (q.venue === 'novig') this.novigMs += Date.now() - startedAt
      }
    }
    const edges = quotes.filter((q) => !unread.has(q) && q.ask !== null && signal.ourP !== null).map((q) => (signal.ourP! - q.ask!) * 100)
    const next = { ...signal, quotes, edgePp: edges.length ? Math.max(...edges) : null, bookReadAt: Date.now() }
    return { ...next, trail: this.trail.read(next, Date.now()) }
  }

  private async readVenues(): Promise<Partial<Record<VenueId, VenueState>>> {
    const out: Partial<Record<VenueId, VenueState>> = {}
    for (const id of Object.keys(this.venues) as VenueId[]) {
      const v = this.venues[id]
      out[id] = await v.state()
      this.state.venues[id] = { ...out[id]!, configured: v.configured() }
    }
    // In the background: a slow Novig never holds up a cycle.
    void this.readNovig()
    return out
  }

  // The moneyline tickers the API's NFL market map leaves out, from Kalshi's
  // list of open NFL game markets. The list is kept ten minutes by the venue,
  // so a cycle that needs nothing new costs nothing.
  private async matchNflMoneylines(gameIds: string[]): Promise<{ source: string; reason: string }[]> {
    // A finished game has no open market to find, so it is not looked for.
    const need = [...new Set(gameIds)].filter((id) => !(this.nflMaps[id]?.kalshi_moneyline_home && this.nflMaps[id]?.kalshi_moneyline_away)
      && !String(this.nflMaps[id]?.status ?? '').toUpperCase().includes('FINAL'))
    if (!need.length) return []
    const markets = await (this.venues.kalshi as KalshiVenue).openSeriesMarkets('KXNFLGAME')
    if (!markets) return [{ source: 'nfl.kalshi-match', reason: "Kalshi's list of NFL game markets could not be read" }]
    const r = fillNflMoneylines(this.nflMaps, need, markets)
    this.nflMaps = r.maps
    return r.refused
  }

  // ── Bots ─────────────────────────────────────────────────────────────

  // A preview runs every gate for a bot that is switched off and records what
  // it would do. It never logs a skip, calls an agent, or places anything.
  //
  // Three passes, so trade timing does not depend on slate size: the gates
  // that need no price, then every surviving book read at once, then the full
  // gates at the live price, best edge first.
  private async runBot(bot: BotSettings, account: AccountSettings, signals: Signal[], venues: Partial<Record<VenueId, VenueState>>, preview: boolean): Promise<void> {
    // Open tickets of any age, or a position held past two days is forgotten:
    // bought again, and missing from the exposure caps.
    const tickets = ledger.active(2)
    const mine = tickets.filter((t) => t.botId === bot.id)
    const openKeys = new Set(mine.filter(isOpen).flatMap((t) => [t.signalKey, t.contract, heldContract(t)]))
    // Real money picks other bots hold, read fresh for each bot: bots run one
    // after another, so a pick bought earlier in this cycle is already here.
    const othersHoldLive = new Map(tickets.filter((t) => t.botId !== bot.id && t.venue !== 'paper' && t.status !== 'dry_run' && isOpen(t)).map((t) => [t.signalKey, t.botName] as const))
    const asIf = preview ? { ...bot, enabled: true } : bot
    const verdict = (s: Signal, outcome: BotVerdict['outcome'], gate: string | null, detail: string, reason?: string): void => {
      ;(this.verdicts[s.key] ??= []).push({ botId: bot.id, botName: bot.name, enabled: !preview, outcome, gate, detail, ...(reason ? { reason } : {}) })
    }
    const skip = (s: Signal, gate: string, detail: string): void => {
      verdict(s, 'skip', gate, detail)
      if (!preview) this.skip(bot, s, gate, detail)
    }

    const survivors: Signal[] = []
    // A combos only bot that buys the API's own combos takes no single play,
    // so it reads none: its skips would only say why it did not buy what it
    // never buys (2026-11-21).
    const apiCombosOnly = bot.combo.source !== 'built' && bot.combo.only && bot.market.lanes.includes('COMBO')
    // A bot on the API's own number reads it before every check (2026-12-17).
    const view = (s: Signal): Signal => (bot.entry.number === 'api' ? onApiNumber(s) : s)
    for (const shared of apiCombosOnly ? [] : signals) {
      const raw = view(shared)
      if (!bot.market.sports.includes(raw.sport) || !bot.market.lanes.includes(raw.lane)) continue
      if (bot.market.phase !== 'both' && bot.market.phase !== raw.phase) continue
      // A pick signal is not a play for a bot that trades on the edge, any more
      // than another sport is.
      // A comeback run play is only for a bot set to buy runs, and such a bot
      // buys nothing else; neither is a missed play for the other.
      if (Boolean(raw.runOnly) !== Boolean(bot.entry.run)) continue
      if (raw.pickOnly && bot.entry.basis !== 'pick') { if (!preview) missed.note(bot.id, raw, 'pick_only', 'our pick, for bots that buy our pick; this bot trades on the edge'); continue }
      if (!raw.quotes.length) { skip(raw, 'no_venue', 'no contract on this signal'); continue }
      // A bot that may add (guards.add) sends a held market through the gates,
      // so an add is weighed and every refused add is logged by its gate.
      if (bot.guards.onePositionPerMarket && !bot.guards.add && (openKeys.has(raw.key) || raw.quotes.some((q) => openKeys.has(q.contract)))) { verdict(raw, 'holding', null, 'already holds this market'); continue }
      const pre = preGates(raw, asIf, account, this.context(bot, raw, mine, tickets, venues, openKeys, othersHoldLive))
      if (pre) { skip(raw, pre.gate, pre.detail); continue }
      // The shared copy is requoted once for every bot; each reads its own view.
      survivors.push(shared)
    }

    const fresh = (await this.requoteAll(survivors, preview, bot.mode !== 'live')).map(view).sort((x, y) => (y.edgePp ?? -99) - (x.edgePp ?? -99))

    // Trades approved earlier in this pass count against the limits at once,
    // so one cycle cannot overrun the daily count or a game cap.
    let pendingTrades = 0
    let pendingLiveUsd = 0
    const pendingGameUsd = new Map<string, number>()
    const pendingPositions: (Position & { gameId: string })[] = []
    const candidates: Candidate[] = []
    const combos = bot.market.lanes.includes('COMBO')
    const legs: ComboLeg[] = []
    const legSignals = new Map<string, Signal>()
    for (const signal of fresh) {
      const ctx = this.context(bot, signal, mine, tickets, venues, openKeys, othersHoldLive)
      ctx.botTradesToday += pendingTrades
      ctx.gameExposureUsd += pendingGameUsd.get(signal.gameId) ?? 0
      if (bot.mode === 'live') ctx.accountGameExposureUsd = (ctx.accountGameExposureUsd ?? 0) + (pendingGameUsd.get(signal.gameId) ?? 0)
      ctx.accountOpenExposureUsd += pendingLiveUsd
      ctx.gamePositions = [...ctx.gamePositions, ...pendingPositions.filter((p) => p.gameId === signal.gameId)]
      // An add comes on a later look than the buy it adds to, never in the same
      // one: a board row and a hot play on one ticker are not a stack.
      const pendingOnGame = pendingPositions.filter((p) => p.gameId === signal.gameId).length
      ctx.addsToday = (ctx.addsToday ?? 0) + pendingOnGame
      // One entry a game holds inside one look too (2026-12-20: a
      // bot bought IND wins and NO TEN wins 0.2s apart in the same pass).
      ctx.gameEntriesToday = (ctx.gameEntriesToday ?? 0) + pendingOnGame
      // One entry per player and stat holds inside one look too: the biggest
      // gap, first in the sorted look, takes it.
      if (bot.guards.onePerPlayerStat && !ctx.playerStatEntered) ctx.playerStatEntered = playerStatBought(signal, pendingPositions.filter((p) => p.gameId === signal.gameId).map((p) => p.contract))
      const decision = evaluate(signal, asIf, account, ctx)
      if (decision.kind === 'skip') { skip(signal, decision.gate, decision.detail); continue }
      const what = `${decision.side.toUpperCase()} ${decision.contracts} @ ${decision.limitPriceC}c on ${decision.venue}, ev ${decision.evCents.toFixed(1)}c`
      verdict(signal, 'take', null, bot.decider.kind === 'agent' ? `${what}; the agent screens it first` : what,
        takeWords({ limitPriceC: decision.limitPriceC, avgFillC: null, filledContracts: 0, evCents: decision.evCents, play: { ourP: signal.ourP }, rules: rulesOf(bot) })[0])
      if (preview) continue
      // One doubled play a game, across every bot, from this moment.
      if (decision.doubled) this.doubledGames.set(signal.gameId, today())
      // A play priced off Kalshi can be a combo leg. A combos only bot takes
      // it as a leg and never alone.
      if (combos && decision.priceSource === 'kalshi' && signal.ourP !== null && signal.edgePp !== null) {
        legs.push({ signalKey: signal.key, gameId: signal.gameId, title: signal.title, contract: decision.contract, side: decision.side, ourP: signal.ourP, askC: decision.limitPriceC, edgePp: signal.edgePp })
        legSignals.set(signal.key, signal)
      }
      if (combos && bot.combo.only) continue
      pendingTrades++
      pendingGameUsd.set(signal.gameId, (pendingGameUsd.get(signal.gameId) ?? 0) + decision.costUsd)
      if (decision.venue !== 'paper') pendingLiveUsd += decision.costUsd
      // One per market, and no bet against it, even within a cycle.
      openKeys.add(signal.key)
      openKeys.add(decision.contract)
      const twin = kalshiTwin(signal, decision)
      if (twin) openKeys.add(twin)
      pendingPositions.push({ contract: twin ?? decision.contract, side: decision.side, gameId: signal.gameId })
      // A rules bot places the moment a play passes, while the price is fresh.
      if (bot.decider.kind === 'rules') await this.place(bot, signal, decision, null)
      else candidates.push({ id: signal.key, signal, decision })
    }

    if (combos && !preview && bot.decider.kind === 'rules') {
      const run = async (): Promise<void> => {
        if (bot.combo.source === 'api') {
          if (bot.market.sports.includes('NBA')) await this.apiTickets(bot, account)
          if (bot.market.sports.includes('NFL')) await this.apiNflSlips(bot, account)
        } else if (bot.combo.source === 'mixed') await this.mixedCombos(bot, account)
        else await this.tryCombo(bot, account, legs, legSignals)
      }
      // A combo waits up to 5s for makers to quote. A paper bot's wait runs
      // beside the cycle (2026-12-12): on 12-11 NBA Prop Combos held every
      // cycle 6.6s. One at a time a bot. Real money stays in the cycle, so its
      // checks against the account's limits never race another order.
      if (bot.mode === 'live') await run()
      else if (!this.paperCombosBusy.has(bot.id)) {
        this.paperCombosBusy.add(bot.id)
        void run()
          .catch((err) => this.log(bot.id, bot.name, 'Combos', 'combo_skipped', `combo check failed: ${(err as Error).message.slice(0, 160)}`))
          .finally(() => this.paperCombosBusy.delete(bot.id))
      }
    }
    if (bot.decider.kind !== 'agent' || !bot.decider.provider || !candidates.length) return
    const screened = await screen(ai(bot.decider.provider), bot, candidates, this.guide)
    if (screened.error) this.log(bot.id, bot.name, `${candidates.length} tickets`, 'agent_error', `${screened.error}; nothing taken`)
    for (const c of candidates) {
      const why = screened.reasons.get(c.id) ?? null
      if (screened.take.has(c.id)) { await this.place(bot, c.signal, c.decision, why); continue }
      const mineNow = this.verdicts[c.signal.key]?.find((v) => v.botId === bot.id)
      if (mineNow) Object.assign(mineNow, { outcome: 'skip', gate: 'agent_declined', detail: why ?? 'no verdict', reason: undefined })
      this.skip(bot, c.signal, 'agent_declined', why ?? 'no verdict')
    }
  }

  // One book read per signal per cycle, shared by every bot, at most
  // REQUOTE_CONCURRENCY at a time.
  // A paper bot (kalshiOnly) reuses a full read a live bot made this cycle, and
  // keeps its own Kalshi only reads apart, so no live bot gets one.
  private async requoteAll(signals: Signal[], streamOnly = false, kalshiOnly = false): Promise<Signal[]> {
    const out: Signal[] = new Array(signals.length)
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < signals.length) {
        const i = next++
        const raw = signals[i]!
        let p = this.requoting.get(raw.key) ?? (kalshiOnly ? this.requoting.get(`${raw.key}|kalshi`) : undefined)
        // A preview reuses a read this cycle already made, and never stores
        // its own feed priced copy for a bot that trades.
        if (!p && streamOnly) { out[i] = await this.requote(raw, true); continue }
        if (!p && kalshiOnly) {
          // The Board shows it until a full read of the same play comes in.
          p = this.requote(raw, false, true).then((s) => { if (!this.requoted.has(s.key)) this.requoted.set(s.key, s); return s })
          this.requoting.set(`${raw.key}|kalshi`, p)
        }
        if (!p) {
          p = this.requote(raw).then((s) => { this.requoted.set(s.key, s); return s })
          this.requoting.set(raw.key, p)
        }
        out[i] = await p
      }
    }
    await Promise.all(Array.from({ length: Math.min(REQUOTE_CONCURRENCY, signals.length) }, worker))
    return out
  }

  // Spaces book reads so parallel workers never burst past the rate limit.
  private async bookSlot(): Promise<void> {
    const at = Math.max(Date.now(), this.lastBookReadAt + REQUOTE_SPACING_MS)
    this.lastBookReadAt = at
    const wait = at - Date.now()
    if (wait > 0) await new Promise((res) => setTimeout(res, wait))
  }

  // The user's own record by lane, side and chance, worked out again every
  // ten minutes: settlements arrive slowly and the ledger is read in full.
  private calib: { at: number; map: Map<string, Calibration> } | null = null
  private calibration(): Map<string, Calibration> {
    if (!this.calib || Date.now() - this.calib.at > 10 * 60_000) this.calib = { at: Date.now(), map: calibrate(ledger.tickets(90)) }
    return this.calib.map
  }

  // Every settled single trade by kind, for bots that double on proven
  // trends (shared/trends.ts), worked out again every ten minutes.
  private trends: { at: number; book: Map<string, TrendRecord> } | null = null
  private trendFor(signal: Signal): TrendVerdict | null {
    if (!this.trends || Date.now() - this.trends.at > 10 * 60_000) this.trends = { at: Date.now(), book: trendBook(ledger.tickets(3650)) }
    const contract = signal.quotes[0]?.contract ?? signal.key.split(':')[3] ?? ''
    return trendOf(this.trends.book, { sport: signal.sport, lane: signal.lane, phase: signal.phase, quarter: playTags(signal).quarter, propOver: signal.prop?.over ?? null, contract, title: signal.title })
  }

  // When a play's game starts, for the pregame window: the NBA tip from the
  // edge rows, the NFL kickoff from the market map. Left unknown otherwise.
  private nbaTips = new Map<string, number>()
  private withStart(s: Signal): Signal {
    if (s.startsAt != null) return s
    const at = s.sport === 'NBA' ? this.nbaTips.get(s.gameId)
      : s.sport === 'NFL' ? (() => { const k = this.nflMaps[s.gameId]?.kickoff; const t = k ? Date.parse(k) : NaN; return Number.isFinite(t) ? t : undefined })()
        : undefined
    return at === undefined ? s : { ...s, startsAt: at }
  }

  // The real venues with a saved key: the only places a bot prices or trades.
  private keyed(): RealVenue[] {
    return REAL_VENUES.filter((v) => this.venues[v].configured())
  }

  // The account's own guards for a live order sent outside the bots (the
  // speed lane, the combo maker), the same two the gates apply: the open limit
  // and the day's settled drawdown. Null when the order may go.
  accountBlock(costUsd: number): string | null {
    const account = settingsStore.account()
    const live = ledger.active(2).filter((t) => t.venue !== 'paper')
    if (openCost(live) + costUsd > account.accountMaxOpenExposureUsd) return `it would pass the account's $${account.accountMaxOpenExposureUsd} open limit`
    const day = today()
    const pnl = live.filter((t) => today(t.createdAt) === day).reduce((s, t) => s + (t.pnlUsd ?? 0), 0)
    if (pnl <= -account.accountDailyDrawdownUsd) return `the account's $${account.accountDailyDrawdownUsd} daily drawdown is reached`
    return null
  }

  // What context() needs from a bot's tickets and from all tickets, worked out
  // once per list rather than once per signal (2026-12-10: it ran for every
  // signal of every bot, about 3,600 a cycle, filtering the tickets nine times
  // and reading account.json each call). The lists are the ones runBot passes
  // for the whole run, so the answers are the same as before.
  private mineFacts = new WeakMap<Ticket[], { day: string; open: Ticket[]; todays: Ticket[]; pnl: number; trades: number; bySignal: Map<string, Ticket[]> }>()
  private allFacts = new WeakMap<Ticket[], { day: string; liveOpen: number; novigOpen: number; livePnl: number; doubled: Set<string> }>()
  // Games given their one doubled play today in this run, by day, so a
  // second bot in the same look sees it before the ledger does.
  private doubledGames = new Map<string, string>()
  private keyedCache: { at: number; v: RealVenue[] } | null = null
  private keyedNow(): RealVenue[] {
    if (!this.keyedCache || Date.now() - this.keyedCache.at > 2000) this.keyedCache = { at: Date.now(), v: this.keyed() }
    return this.keyedCache.v
  }

  private context(bot: BotSettings, signal: Signal, mine: Ticket[], all: Ticket[], venues: Partial<Record<VenueId, VenueState>>, openKeys: Set<string>, othersHoldLive?: ReadonlyMap<string, string>): GateContext {
    const day = today()
    const realised = (ts: Ticket[]): number => ts.reduce((s, t) => s + (t.pnlUsd ?? 0), 0)
    let m = this.mineFacts.get(mine)
    if (!m || m.day !== day) {
      const todays = mine.filter((t) => today(t.createdAt) === day)
      const bySignal = new Map<string, Ticket[]>()
      for (const t of todays) bySignal.set(t.signalKey, [...(bySignal.get(t.signalKey) ?? []), t])
      m = { day, open: mine.filter((t) => isOpen(t)), todays, pnl: realised(todays), trades: todays.filter((t) => t.status !== 'rejected' && !(t.status === 'cancelled' && t.filledContracts === 0)).length, bySignal }
      this.mineFacts.set(mine, m)
    }
    let a = this.allFacts.get(all)
    if (!a || a.day !== day) {
      const live = all.filter((t) => t.venue !== 'paper')
      // A doubled trade says so in its audit (gates.ts, "proven, stake x2").
      const doubled = new Set(all.filter((t) => t.filledContracts > 0 && today(t.createdAt) === day && t.audit?.some((l) => /proven, stake x/.test(l))).map((t) => t.gameId))
      a = { day, liveOpen: openCost(live), novigOpen: openCost(all.filter((t) => t.venue === 'novig')), livePnl: realised(live.filter((t) => today(t.createdAt) === day)), doubled }
      this.allFacts.set(all, a)
    }
    const onGame = (t: Ticket): boolean => t.gameId === signal.gameId || Boolean(t.legs?.some((l) => l.gameId === signal.gameId))
    const sameSignal = m.bySignal.get(signal.key) ?? []

    // Drawdown is the settled result of the day's trades, after fees. It used
    // to take the worse of that and the drop in account value since the day's
    // first reading, the Python guard's anchor, but account value falls by
    // the spread and fee the moment a position opens and moves with every
    // deposit and withdrawal, so a busy night or a withdrawal stopped bots
    // that had lost nothing. Every position is held to settlement, so the
    // stop only ever decides new entries, and settled money is what it means.
    return {
      now: Date.now(),
      venues,
      // A live bot leaves Novig out while its location check has run out.
      keyed: usableVenues(this.keyedNow(), bot.mode, (this.venues.novig as NovigVenue).paused()?.until ?? null, Date.now()),
      openMarketKeys: openKeys,
      othersHoldLive,
      // A combo counts on every game it has a leg in, and its legs are
      // positions a single may not bet against.
      gamePositions: m.open.flatMap((t) => t.legs
        ? t.legs.filter((l) => l.gameId === signal.gameId).map((l) => ({ contract: l.contract, side: l.side }))
        : t.gameId === signal.gameId ? [{ contract: heldContract(t), side: t.side }] : []),
      gameExposureUsd: openCost(mine.filter(onGame)),
      // Every live bot on this game: its open money, and its single positions
      // a second live bot may not hold again under any name (2026-12-20).
      accountGameExposureUsd: openCost(all.filter((t) => t.venue !== 'paper' && onGame(t))),
      othersLivePositions: all.filter((t) => t.botId !== bot.id && t.venue !== 'paper' && t.status !== 'dry_run' && isOpen(t) && t.gameId === signal.gameId && !t.legs?.length)
        .map((t) => ({ contract: heldContract(t), side: t.side, botName: t.botName })),
      accountOpenExposureUsd: a.liveOpen,
      novigOpenUsd: a.novigOpen,
      botDailyPnlUsd: m.pnl,
      accountDailyPnlUsd: a.livePnl,
      // A paper order the book could not fill was never a trade.
      botTradesToday: m.trades,
      // Only entries that held contracts: an order whose answer was lost keeps
      // its key, so Kalshi still refuses it as a duplicate.
      entriesToday: sameSignal.filter((t) => t.filledContracts > 0).length,
      gameEntriesToday: m.todays.filter((t) => t.filledContracts > 0 && onGame(t)).length,
      playerStatEntered: bot.guards.onePerPlayerStat ? playerStatBought(signal, m.todays.filter((t) => t.filledContracts > 0 && onGame(t)).map((t) => heldContract(t))) : null,
      addsToday: m.todays.filter((t) => t.add && onGame(t) && t.status !== 'rejected' && !(t.status === 'cancelled' && t.filledContracts === 0)).length,
      attemptsToday: sameSignal.length,
      // Orders Kalshi answered as cancelled with nothing filled. Each is known
      // to be over, so the next try needs its own id; a lost answer is not
      // counted and keeps its key (2026-11-21: 25 "order already exists").
      cancelledToday: sameSignal.filter((t) => t.status === 'cancelled' && t.filledContracts === 0).length,
      restedToday: sameSignal.filter((t) => t.restS != null).length,
      trend: bot.size.doubleOnTrends && bot.size.sizing === 'flat' ? this.trendFor(signal) : null,
      trendDoubledOnGame: a.doubled.has(signal.gameId) || this.doubledGames.get(signal.gameId) === day
    }
  }

  private async place(bot: BotSettings, signal: Signal, d: TradeDecision, agentReason: string | null): Promise<void> {
    // Re-read at the last moment. A kill switch, a bot turned off or out of
    // live, or new terms, made while this cycle was running, win.
    if (d.venue !== 'paper') {
      const account = settingsStore.account()
      const current = settingsStore.bots().find((b) => b.id === bot.id)
      const stop = account.killSwitch ? 'kill_switch' : !current?.enabled || current.mode !== 'live' ? 'bot_disabled' : !terms.status().accepted ? 'terms_not_accepted' : null
      if (stop) { this.skip(bot, signal, stop, 'changed while the cycle was running'); return }
    }
    const novig = this.venues.novig as NovigVenue
    const pausedBefore = novig.paused()
    // A bid under an ask that passed: how many contracts it waits behind, read
    // just before it is sent, so its fill odds can be measured (2026-12-12).
    if (d.join && d.priceSource === 'kalshi') {
      const ahead = await (this.venues.kalshi as KalshiVenue).queueAhead(d.contract, d.side, d.limitPriceC)
      d = { ...d, audit: [...d.audit, ahead === null ? `queue at ${d.limitPriceC}c unread` : `queue ahead ${ahead} contracts at ${d.limitPriceC}c or better, ask ${d.join.askC}c`] }
    }
    const res = await this.venues[d.venue].place(d)
    const now = Date.now()
    const pausedNow = d.venue === 'novig' && !pausedBefore ? novig.paused() : null
    if (pausedNow) {
      const at = new Date(pausedNow.until).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
      this.log(bot.id, bot.name, signal.title, 'novig_paused', `Novig refused the order because its location check has run out (${pausedNow.why}). Live bots use Kalshi instead until ${at}, or until Novig is tried again from Home.`)
      this.emit('novigPaused', pausedNow)
    }
    const ticket: Ticket = {
      id: `${d.idempotencyKey}-${now.toString(36)}`,
      botId: bot.id, botName: bot.name, signalKey: signal.key, gameId: signal.gameId, title: signal.title,
      venue: d.venue, priceSource: d.priceSource, contract: d.contract, side: d.side,
      ...(kalshiTwin(signal, d) ? { market: kalshiTwin(signal, d)! } : {}),
      // Paper fills only what the book offered, so its cost is what filled. A
      // live order that filled outright costs what it filled at.
      contracts: d.contracts, limitPriceC: d.limitPriceC, evCents: d.evCents,
      costUsd: d.venue === 'paper' || res.status === 'filled' ? filledCost(res.filledContracts, res.avgFillC, d.limitPriceC) : d.costUsd,
      status: res.status, filledContracts: res.filledContracts, avgFillC: res.avgFillC, feeUsd: res.feeUsd,
      pnlUsd: null, venueOrderId: res.venueOrderId, createdAt: now, updatedAt: now,
      why: [signal.why, agentReason && `Agent: ${agentReason}`].filter(Boolean).join(' · ') || null,
      audit: [...d.audit, `ev ${d.evCents.toFixed(2)}c, breakeven ${(d.breakeven * 100).toFixed(1)}%, calibrated p ${(d.pCalibrated * 100).toFixed(1)}%`, ...(res.evidence ? [res.evidence] : [])],
      error: res.error,
      play: { ...playTags(signal), ...(d.book ? { book: d.book } : {}) },
      rules: rulesOf(bot),
      ...(d.rest ? { restS: d.autoCancelS } : {}),
      ...(d.add ? { add: true as const } : {}),
      // A book that never filled holds nothing to sell. Kalshi, and paper
      // priced off Kalshi, can sell; anything else holds to settlement.
      exit: bot.exit.mode !== 'hold' && res.ok && res.status !== 'cancelled' && res.status !== 'rejected' && d.priceSource === 'kalshi' && (d.venue === 'paper' || d.venue === 'kalshi')
        ? withRun(newExit(bot.exit.mode, res.avgFillC ?? d.limitPriceC, bot.exit.targetC, { now, afterMin: bot.exit.afterMin, atQuarterEnd: bot.exit.atQuarterEnd, period: signal.clock?.period ?? null }), bot, signal)
        : null
    }
    ledger.append({ type: 'ticket', ticket })
    // The candidate log's row for this order. A refusal names only its code,
    // never the venue's text, which can carry balances.
    if (signal.sport === 'NBA') {
      const word = res.status === 'filled' ? 'bought' : res.status === 'partial' ? 'bought, partly filled' : res.status === 'resting' ? 'bid resting'
        : res.status === 'cancelled' ? 'not filled' : `rejected${res.error ? ` ${res.error.split(':')[0]!.trim().slice(0, 40)}` : ''}`
      candidates.note(bot, signal, word, this.seenBook(signal), { contracts: res.filledContracts, paidC: res.avgFillC }, true, now)
    }
    // The kill switch pressed while the order was in flight: pull what rests.
    if (d.venue !== 'paper' && res.venueOrderId && (res.status === 'resting' || res.status === 'partial') && settingsStore.account().killSwitch) {
      try {
        await this.venues[d.venue].cancel(res.venueOrderId, ticket.contract)
        // Its final fills from the venue, as the kill switch reads them; a read
        // that fails keeps it under its id, so reconcile reads it (12-24 review).
        const u = await this.venues[d.venue].status(res.venueOrderId, { contract: ticket.contract, side: ticket.side }).catch(() => undefined)
        if (u !== undefined) {
          const filled = u ? u.filledContracts : res.filledContracts
          const avgFillC = u?.avgFillC ?? res.avgFillC
          this.update(ticket, { status: filled > 0 ? 'partial' : 'cancelled', venueOrderId: null, filledContracts: filled, avgFillC, feeUsd: u?.feeUsd ?? res.feeUsd, costUsd: filledCost(filled, avgFillC, d.limitPriceC) })
        }
      } catch (err) { this.log(bot.id, bot.name, signal.title, 'cancel_failed', (err as Error).message) }
    }
    const filled = res.filledContracts < d.contracts ? ` (${res.filledContracts} filled)` : ''
    const what = `${d.side.toUpperCase()} ${d.contracts} @ ${res.avgFillC ?? d.limitPriceC}c on ${d.venue}${d.venue === 'paper' ? ` (priced off ${d.priceSource})` : ''}${filled}`
    const because = takeWords(ticket)[0]
    this.log(bot.id, bot.name, signal.title, res.ok ? res.status : 'rejected', res.error ? `${what}: ${res.error}` : because ? `${what}. ${because}` : what)
    this.emit('ticket', ticket)
  }

  // ── Reconcile ────────────────────────────────────────────────────────

  private async reconcile(): Promise<void> {
    // Every open trade, however old, so a week away still ends with each
    // settlement recorded. The list is in memory; only open ones reach a venue.
    // A fill under one contract was once settled with no result (fixed
    // 2026-11-24); those are graded again here, from Kalshi's own result.
    const due = ledger.tickets(3650).filter((t) => t.pnlUsd === null && (['resting', 'partial', 'filled'].includes(t.status) || (t.status === 'settled' && t.filledContracts > 0 && t.avgFillC !== null)))
    const settled = await this.kalshiSettlements(due)
    for (const t of due) {
      const venue = this.venues[t.venue]
      try {
        if (t.comboAccept && t.status === 'resting') { await this.resolveCombo(t); continue }
        if ((t.status === 'resting' || t.status === 'partial') && t.venueOrderId) {
          const u = await venue.status(t.venueOrderId, { contract: t.contract, side: t.side })
          if (u) {
            const avgFillC = u.avgFillC ?? t.avgFillC
            const done = u.done || u.status === 'filled' || u.status === 'cancelled'
            const patch: Partial<Ticket> = { status: u.status, filledContracts: u.filledContracts, avgFillC, feeUsd: u.feeUsd ?? t.feeUsd, ...(done ? { costUsd: filledCost(u.filledContracts, avgFillC, t.limitPriceC) } : {}) }
            this.update(t, patch)
            // A settlement later in this pass builds on this, fee and cost included.
            Object.assign(t, patch)
          }
          // Expiry is set on the order itself; this is the backstop if the
          // venue did not honour it.
          const bot = settingsStore.bots().find((b) => b.id === t.botId)
          if (t.status === 'resting' && bot && Date.now() - t.createdAt > ((t.restS ?? bot.guards.autoCancelS) + 30) * 1000) {
            await venue.cancel(t.venueOrderId, t.contract)
            // Its final fills after the cancel, as the kill switch reads them:
            // one that landed between the read above and the cancel counts.
            // A read that fails leaves it resting under its id, so the next pass
            // reads it again; one that does not list it keeps the count above.
            let after: Awaited<ReturnType<typeof venue.status>>
            try { after = await venue.status(t.venueOrderId, { contract: t.contract, side: t.side }) } catch { continue }
            const filled = after ? after.filledContracts : t.filledContracts
            const avgFillC = after?.avgFillC ?? t.avgFillC
            this.update(t, { status: filled > 0 ? 'partial' : 'cancelled', filledContracts: filled, avgFillC, feeUsd: after?.feeUsd ?? t.feeUsd, costUsd: filledCost(filled, avgFillC, t.limitPriceC) })
            continue
          }
        }
        if (t.filledContracts > 0 && t.avgFillC !== null) {
          const source = this.venues[t.venue === 'paper' ? t.priceSource : t.venue]
          // A Kalshi market came back in the batch read; anything else is read
          // alone. A fair price settlement is read only once yes or no is not there.
          const result = settled.has(t.contract) ? settled.get(t.contract)! : await (async () => {
            const yesNo = source.settlement ? await source.settlement(t.contract, t.side) : null
            return yesNo ?? (source.settlementValue ? await source.settlementValue(t.contract) : null)
          })()
          if (result !== null) {
            if (typeof result === 'number') this.log(t.botId, t.botName, t.title, 'settled_fair', `Kalshi settled this at a fair price, ${Math.round(result * 1000) / 10}c a YES, not yes or no (a player who never took the court)`)
            let ex = t.exit ?? null
            if (ex && t.venue !== 'paper' && (ex.pending || (ex.status === 'resting' && ex.orderId))) {
              // A sell whose outcome is unknown is found first, by manageExits,
              // and a resting sell's last fills are read before closing. Kalshi
              // may stop listing an old order, so after ten tries the ticket
              // settles on the last totals it reported, and says so.
              const tries = (this.settleTries.get(t.id) ?? 0) + 1
              this.settleTries.set(t.id, tries)
              const u = !ex.pending && ex.orderId ? await venue.status(ex.orderId, { contract: t.contract, side: t.side }).catch(() => null) : null
              if (u) ex = withOrderTotals(ex, { contracts: u.filledContracts, avgC: u.avgFillC, feeUsd: u.feeUsd })
              else if (tries < 10) continue
              else this.log(t.botId, t.botName, t.title, 'exit_unconfirmed', 'the market settled before the last exit fills could be read; settled on the last totals Kalshi reported')
              ex = { ...ex, pending: null }
            }
            this.settleTries.delete(t.id)
            // Whatever an exit did not sell settles; a resting exit closes with the market.
            const exit = ex && ex.status !== 'done' ? { ...ex, status: 'done' as const, orderId: null } : ex
            this.update(t, { status: 'settled', pnlUsd: positionPnl({ ...t, exit }, result), exit })
          }
        }
      } catch (err) {
        this.log(t.botId, t.botName, t.title, 'reconcile_failed', (err as Error).message.slice(0, 160))
      }
    }
  }

  // Every open Kalshi-priced ticket's settlement, 100 markets a read. A failed
  // read leaves its markets out, so they are read one at a time as before.
  private async kalshiSettlements(due: Ticket[]): Promise<Map<string, 'yes' | 'no' | number | null>> {
    const kalshi = this.venues.kalshi as KalshiVenue
    const tickers = [...new Set(due.filter((t) => t.filledContracts > 0 && t.avgFillC !== null && (t.venue === 'paper' ? t.priceSource : t.venue) === 'kalshi').map((t) => t.contract))]
    const out = new Map<string, 'yes' | 'no' | number | null>()
    for (let i = 0; i < tickers.length; i += 100) {
      try {
        for (const [k, v] of await kalshi.settlements(tickers.slice(i, i + 100))) out.set(k, v)
      } catch { /* read alone below */ }
    }
    return out
  }

  // ── Exits ────────────────────────────────────────────────────────────

  // Every open position with an exit still to do. Paper is judged against the
  // live book on the venue it was priced off. Kalshi gets a real sell: a
  // resting limit the moment the entry is done, or an immediate or cancel
  // sell at the bid once the bid reaches the target. Nothing is sent while
  // the kill switch is on. Once everything held has sold, the ticket closes
  // and the market is free for the bot to trade again, either side.
  private async manageExits(): Promise<void> {
    const killed = settingsStore.account().killSwitch
    for (const t of ledger.active(2)) {
      const exit = t.exit
      if (!exit || exit.status === 'done' || exit.status === 'failed' || !isOpen(t) || t.avgFillC === null) continue
      // A live entry still on the book has not finished filling: wait for it to
      // fill or for its own expiry, plus the reconcile backstop.
      if (t.status === 'resting') continue
      if (t.status === 'partial' && t.venue !== 'paper') {
        const bot = settingsStore.bots().find((b) => b.id === t.botId)
        if (Date.now() - t.createdAt < ((bot?.guards.autoCancelS ?? 3600) + 60) * 1000) continue
      }
      const held = t.filledContracts - exit.filledContracts
      if (nothingHeld(held) && !exit.pending) { this.recordExit(t, exit, 'everything held has sold'); continue }
      // Cashed out by hand: only an unconfirmed sell is still looked up.
      if (exit.cashout && !exit.pending) continue
      // A time exit waits for its minutes or its quarter's end, then sells at
      // the bid whatever the price; a sell already sent is always looked up.
      if (exit.mode === 'time' && !exit.pending && !timeExitDue(exit, Date.now(), this.clockOf(t))) continue
      // A follow exit sells once our number for the side held falls to the
      // market's, read from the newest feed row for the same play.
      // A run exit sells at any bid once the team held is back within its
      // points or has fallen its stop further behind; until then it sells
      // only if the bid reaches its target, like a mark exit.
      let sell = exit
      if (exit.mode === 'run' && !exit.pending) {
        const r = runExitDue(exit, this.leads.get(t.gameId)?.at(-1)?.homeLead)
        if (r.due) {
          sell = { ...exit, targetC: 1 }
          this.log(t.botId, t.botName, t.title, 'exit_run', `${r.why}; selling at the bid`)
        }
      }
      if (exit.mode === 'follow' && !exit.pending) {
        const s = this.state.board.find((x) => x.key === t.signalKey)
        if (!followExitDue(exit, s?.ourP, s?.marketP)) continue
        this.log(t.botId, t.botName, t.title, 'exit_follow', `our ${Math.round((s!.ourP ?? 0) * 100)}% is at or under the market's ${Math.round((s!.marketP ?? 0) * 100)}c; selling at the bid`)
      }
      try {
        if (t.venue === 'paper') await this.paperExit(t, sell, held)
        // Under the kill switch only the read only lookup of a pending sell runs.
        else if (t.venue === 'kalshi' && (!killed || exit.pending)) await this.kalshiExit(t, sell, held)
      } catch (err) {
        this.log(t.botId, t.botName, t.title, 'exit_failed', (err as Error).message.slice(0, 160))
      }
    }
  }

  // ── Combos ───────────────────────────────────────────────────────────

  // One combo a cycle at most, from the plays this bot approved this cycle,
  // one leg per game. The quote is read by shared/combos.ts and refused when it
  // does not add up. Paper and dry run ask makers for a real quote and never
  // accept it (2026-11-16), so they are capped per hour, only asked for
  // a combo the bot would really take, and withdrawn the moment it is read.
  // A live combo accepts the quote, reads its fill from Kalshi and checks the
  // price against the reading: a match confirms the reading, a mismatch
  // switches live combos off until the user looks at it. Until the reading is
  // confirmed, a live combo is one contract.
  // The API's own NBA tickets (2026-11-21: "just want the combos the
  // system has"): each night's tickets, our highest win chances built into
  // two, three and four legs, bought as Kalshi combos once they lock, 20
  // minutes before the night's first tip. Only money settings apply: the
  // largest trade, the combos a day, paper or live. A ticket is bought when a
  // real quote is at or under our chance that every leg wins, after the fee.
  private apiTicketsCache: { at: number; body: any } | null = null
  private async apiTickets(bot: BotSettings, account: AccountSettings): Promise<void> {
    if (!this.apiTicketsCache || Date.now() - this.apiTicketsCache.at > 60_000) {
      try { this.apiTicketsCache = { at: Date.now(), body: await lazyedge.nbaTickets() } } catch (err) {
        this.log(bot.id, bot.name, 'NBA tickets', 'combo_skipped', `the tickets feed could not be read: ${(err as Error).message.slice(0, 120)}`)
        return
      }
    }
    const sizes = bot.combo.apiLegs as number[]
    for (const pick of apiTicketPicks(this.apiTicketsCache.body, Date.now())) {
      if (sizes.includes(pick.legs.length)) await this.tryCombo(bot, account, [], new Map(), pick)
    }
  }

  // The API's NFL slips and same-game pairs (2026-11-21), mapped to Kalshi's
  // prop markets (shared/nflcombos.ts), each leg's live ask read, ranked by
  // our chance over the legs bought one by one, and the best tried up to the
  // bot's combos a day, one combo a day per player. Only before each leg's
  // game kicks off. A slip with a leg that does not map is left out, and the
  // count of those is logged once a cycle.
  private nflSlipsCache: { at: number; body: any } | null = null
  private nflSlipsRanAt = new Map<string, number>()
  private async apiNflSlips(bot: BotSettings, account: AccountSettings): Promise<void> {
    if (Date.now() - (this.nflSlipsRanAt.get(bot.id) ?? 0) < 2 * 60_000) return
    this.nflSlipsRanAt.set(bot.id, Date.now())
    if (!this.nflSlipsCache || Date.now() - this.nflSlipsCache.at > 10 * 60_000) {
      try { this.nflSlipsCache = { at: Date.now(), body: await lazyedge.nflSuggested() } } catch (err) {
        this.log(bot.id, bot.name, 'NFL slips', 'combo_skipped', `the slips feed could not be read: ${(err as Error).message.slice(0, 120)}`)
        return
      }
    }
    const now = Date.now()
    // Our rules (2026-12-03: the bot and the combo picker on the same
    // rules): combos/slips.ts maps each slip, reads each leg's ask, cuts each
    // leg's chance as shared/parlays.ts ruleChance does, and has the API price
    // the slip again on those chances. The bot then buys at a quote under that
    // chance, as before, and never at the API's raw chance.
    const calib = this.calibration()
    const { total, ruled, skipped } = await ruledSlips({
      body: this.nflSlipsCache.body, gameCode: (id) => this.nflGameCode(id, now), kalshi: this.venues.kalshi as KalshiVenue,
      record: (side, rawP) => recordShift(calib, 'PROP', side, rawP), sizes: bot.combo.apiLegs as number[], limit: NFL_SLIPS_PRICED,
      bookSlot: () => this.bookSlot()
    })
    const ranked: Ranked[] = ruled.map((r) => ({ slip: { ...r.slip, chance: r.chance }, legs: r.legs, legsPriceC: r.legsPriceC, edgePp: r.edgePp }))
    const unmapped = skipped.length
    const reasons = new Map<string, number>()
    for (const k of skipped) {
      const r = k.outcome === 'unpriced' && k.fault ? `not priced: ${k.fault}` : k.outcome === 'unmapped' ? k.why.split(': ').pop()!.replace(/ for .*| within .*/, '') : k.outcome === 'no_price' ? 'no live price on a leg' : k.outcome === 'rules' ? 'a leg past our rules' : 'not priced on our chances'
      reasons.set(r, (reasons.get(r) ?? 0) + 1)
      const legs = k.legs ?? k.slip.legs.map((l) => ({ contract: '', side: l.side, title: `${l.player} ${l.side.toLowerCase()} ${l.line} ${l.stat}`, ourP: l.pSide }))
      missed.combo(bot.id, k.slip.key, { legs, chance: k.slip.chance }, k.outcome, k.why)
    }
    const slips = { length: total }
    // One combo a day per player, counting combos already bought today.
    const day = today()
    const usedPlayers = new Set<string>()
    const byTicker = new Map([...ruled, ...skipped].flatMap((r) => (r.legs ?? []).map((l, i) => [l.contract, nameKey(r.slip.legs[i]?.player ?? '')] as const)))
    for (const t of ledger.active(2)) {
      if (t.botId !== bot.id || !t.legs || today(t.createdAt) !== day || !(t.filledContracts > 0)) continue
      for (const l of t.legs) { const p = byTicker.get(l.contract); if (p) usedPlayers.add(p) }
    }
    const boughtToday = ledger.active(2).filter((t) => t.botId === bot.id && t.signalKey.startsWith('combo:') && today(t.createdAt) === day && t.filledContracts > 0).length
    const picks = rankSlips(ranked, { max: Math.max(0, bot.combo.maxPerDay - boughtToday), boughtKeys: new Set(), usedPlayers })
    if (unmapped && now - (this.lastUnmappedLog ?? 0) > 30 * 60_000) {
      this.lastUnmappedLog = now
      const top = [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([r, n]) => `${n} ${r}`).join('; ')
      this.log(bot.id, bot.name, 'NFL slips', 'combo_skipped', `${unmapped} of ${slips.length} slips left out (${top}); ${ranked.length} mapped`)
    }
    for (const r of picks) await this.tryCombo(bot, account, [], new Map(), { legs: r.legs, chance: r.slip.chance, legsPriceC: r.legsPriceC, source: 'lazy_edge' })
  }
  private lastUnmappedLog: number | null = null

  // NBA + NFL combos (shared/mixedcombos.ts, 2026-12-10): Lazy Edge's NBA
  // rebounds, assists and points picks and NFL rushing yards picks at their
  // main lines, each at Kalshi's mid, tied so every combo has both sports.
  // Read every 5 minutes; each combo found then goes through tryCombo, which
  // asks for a real quote and buys only at or under fair with the bot's
  // minimum edge left after the fee.
  private mixedRanAt = new Map<string, number>()
  private async mixedCombos(bot: BotSettings, account: AccountSettings): Promise<void> {
    const now = Date.now()
    if (now - (this.mixedRanAt.get(bot.id) ?? 0) < 5 * 60_000) return
    this.mixedRanAt.set(bot.id, now)
    const kalshi = this.venues.kalshi as KalshiVenue
    if (!kalshi.configured()) return
    const day = today()
    const mine = ledger.active(2).filter((t) => t.botId === bot.id && t.signalKey.startsWith('combo:') && today(t.createdAt) === day && t.filledContracts > 0)
    const left = bot.combo.maxPerDay - mine.length
    if (left <= 0) return
    // A leg already in one of today's combos is not used again.
    const usedLegs = new Set(mine.flatMap((t) => (t.legs ?? []).map((l) => l.contract)))
    let nba: PickLeg[] = []
    let nfl: PickLeg[] = []
    try { nba = nbaPropLegs(await lazyedge.nbaProps(), now) } catch (err) { this.log(bot.id, bot.name, 'NBA + NFL combos', 'combo_skipped', `NBA props could not be read: ${(err as Error).message.slice(0, 120)}`) }
    try {
      const edges = await lazyedge.nflEdges()
      const maps = nflMarketMaps(edges)
      const games: any[] = Array.isArray(edges) ? edges : (edges as any)?.games ?? (edges as any)?.edges ?? []
      for (const g of games) {
        const id = String(g?.game_id ?? '')
        const kick = maps[id]?.kickoff ? Date.parse(String(maps[id]!.kickoff)) : NaN
        if (!id || !Number.isFinite(kick) || kick <= now) continue
        try { nfl.push(...mainLines(nflBoardLegs({ gameId: id, matchup: matchupOf(g) ?? id, startsAt: kick }, (await lazyedge.nflBoard(id))?.rows).filter((l) => isMeasured(l.contract)))) } catch { /* one board */ }
      }
    } catch (err) { this.log(bot.id, bot.name, 'NBA + NFL combos', 'combo_skipped', `NFL boards could not be read: ${(err as Error).message.slice(0, 120)}`) }
    nba = nba.filter((l) => isMeasured(l.contract) && !usedLegs.has(l.contract))
    nfl = nfl.filter((l) => !usedLegs.has(l.contract))
    if (!nba.length || !nfl.length) {
      if (now - (this.mixedQuietLog.get(bot.id) ?? 0) > 30 * 60_000) { this.mixedQuietLog.set(bot.id, now); this.log(bot.id, bot.name, 'NBA + NFL combos', 'combo_skipped', `${nba.length} NBA and ${nfl.length} NFL measured legs before their games; a combo needs both`) }
      return
    }
    const tickers = [...new Set([...nba, ...nfl].map((l) => l.contract))]
    const books = new Map<string, { bidC: number; askC: number }>()
    for (let i = 0; i < tickers.length; i += 100) {
      await this.bookSlot()
      for (const [t, b] of await kalshi.tops(tickers.slice(i, i + 100)).catch(() => new Map<string, { bidC: number; askC: number }>())) books.set(t, b)
    }
    const picks = mixedPicks(nba, nfl, books, bot.combo.legs, bot.entry.minEdgePp, left)
    if (!picks.length && now - (this.mixedQuietLog.get(bot.id) ?? 0) > 30 * 60_000) {
      this.mixedQuietLog.set(bot.id, now)
      this.log(bot.id, bot.name, 'NBA + NFL combos', 'combo_skipped', `${nba.length} NBA and ${nfl.length} NFL measured legs, none tie into a ${bot.combo.legs} leg combo with ${bot.entry.minEdgePp} points left after the fee at fair`)
    }
    for (const p of picks) await this.tryCombo(bot, account, [], new Map(), p)
  }
  private mixedQuietLog = new Map<string, number>()
  private paperCombosBusy = new Set<string>()

  private nflGameCode(gameId: string, now = Date.now()): string | null {
    return nflGameCodeFrom(this.nflMaps, gameId, now)
  }

  private async tryCombo(bot: BotSettings, account: AccountSettings, legs: ComboLeg[], signals: Map<string, Signal>, given?: ComboPick): Promise<void> {
    const kalshi = this.venues.kalshi as KalshiVenue
    const day = today()
    const all = ledger.active(2)
    const mine = all.filter((t) => t.botId === bot.id && t.signalKey.startsWith('combo:'))
    if (mine.filter((t) => today(t.createdAt) === day && t.filledContracts > 0).length >= bot.combo.maxPerDay) return
    const pick = given ?? pickCombo(legs, bot.combo.legs)
    if (!pick) return
    // The API's tickets are taken as the API built them: no edge minimum
    // beyond not paying more than our chance.
    // The NBA + NFL combos keep the bot's own minimum.
    const minEdge = given && given.source !== 'mixed' ? 0 : bot.entry.minEdgePp
    const key = `combo:${pick.legs.map((l) => `${l.contract}:${l.side}`).sort().join('+')}`
    if (mine.some((t) => t.signalKey === key && (isOpen(t) || today(t.createdAt) === day))) return
    // One position per combo across the app: a combo the combo picker or
    // another bot holds, or is waiting to fill, is not bought again.
    if (all.some((t) => t.signalKey === key && t.botId !== bot.id && isOpen(t) && (t.filledContracts > 0 || t.status === 'resting'))) return
    // The same combo is asked about again no sooner than 15 minutes later.
    if (Date.now() - (this.comboTried.get(key) ?? 0) < 15 * 60_000) return
    const titles = pick.legs.map((l) => l.title).join(' + ')
    const say = (outcome: string, detail: string): void => {
      this.log(bot.id, bot.name, `Combo: ${titles}`, outcome, detail)
      missed.combo(bot.id, key, pick, outcome, detail)
    }
    // Quotes never come under what the legs cost one by one, so a combo that
    // cannot clear the edge even there is not worth a request. Kept in the
    // record only: on screen it would repeat every cycle.
    if (pick.chance * 100 - pick.legsPriceC < minEdge) {
      missed.combo(bot.id, key, pick, 'combo_skipped', `our ${(pick.chance * 100).toFixed(1)}% that every leg wins is under the legs' ${pick.legsPriceC}c one by one`)
      return
    }
    if (!kalshi.configured()) return say('combo_skipped', 'combos need a Kalshi key, even on paper, to ask for a quote')
    // Combo system v2 (shared/combov2.ts, 2026-12-09): fair is the legs'
    // Kalshi mids multiplied (with the feed's measured link where the legs
    // share a game), and the chance trusted is each leg's mid plus the edge
    // Lazy Edge has shown on its stat, not the feed's own chance. A combo with
    // no edge even at fair is not asked about; one quoted over fair is not taken.
    const midsC = await Promise.all(pick.legs.map(async (l) => { await this.bookSlot(); const m = sideMid(await kalshi.quote(l.contract, l.side).catch(() => null)); return m ? Math.round(m.mid * 10000) / 100 : null }))
    const sharesGame = new Set(pick.legs.map((l) => l.gameId)).size < pick.legs.length
    const legsMultiplied = pick.legs.reduce((p, l) => p * l.ourP, 1)
    const link = sharesGame && pick.source === 'lazy_edge' && legsMultiplied > 0 ? Math.max(1, pick.chance / legsMultiplied) : 1
    const v2 = v2Read(pick.legs.map((l, i) => ({ contract: l.contract, side: l.side, midC: midsC[i] ?? null })), link)
    if (v2.blocked || v2.edgeAtFairPp < minEdge) {
      missed.combo(bot.id, key, pick, 'combo_skipped', v2.blocked ? `combo system v2 leaves it out: ${v2.blocked}` : `combo system v2: even at fair ${v2.fairC.toFixed(1)}c the honest chance ${v2.honestC.toFixed(1)}% leaves ${v2.edgeAtFairPp.toFixed(1)} points after the fee, under the ${minEdge} point minimum`)
      return
    }

    // A key is saved by now, so a live bot's combo is real money.
    const real = bot.mode === 'live'
    const pricing = readComboPricing()
    // What one combo may spend: the bot's largest trade, never more than the
    // cash on hand, and for real money never past the account's open limit.
    const cash = real ? this.state.venues.kalshi?.balanceUsd ?? 0 : this.paperState().balanceUsd ?? 0
    const room = real ? account.accountMaxOpenExposureUsd - openCost(all.filter((t) => t.venue !== 'paper')) : Infinity
    const budgetUsd = Math.floor(Math.min(bot.size.maxTradeUsd, cash, room) * 100) / 100
    if (budgetUsd < Math.max(1, bot.size.minTradeUsd)) return
    if (real) {
      if (account.killSwitch) return
      if (pricing.disabled) return say('combo_skipped', `live combos are off: ${pricing.disabled}`)
      if (all.some((t) => t.comboAccept && t.status === 'resting')) return say('combo_skipped', 'an earlier combo is still waiting for its fill')
      this.liveRfqTimes = this.liveRfqTimes.filter((t) => Date.now() - t < 3_600_000)
      if (this.liveRfqTimes.length >= LIVE_RFQ_PER_HOUR) return
      this.liveRfqTimes.push(Date.now())
    } else {
      this.rfqTimes = this.rfqTimes.filter((t) => Date.now() - t < 3_600_000)
      if (this.rfqTimes.length >= PAPER_RFQ_PER_HOUR) return
      this.rfqTimes.push(Date.now())
    }
    this.comboTried.set(key, Date.now())

    let rfq: string | null = null
    let acceptTried = false
    try {
      const found = await kalshi.comboCollection(pick.legs.map((l) => l.contract))
      if ('missing' in found) return say('combo_skipped', `Kalshi offers no combo with these legs: ${found.missing.join(', ')}`)
      const market = await kalshi.createCombo(found.ticker, pick.legs.map((l, i) => ({ contract: l.contract, event: found.events[i]!, side: l.side })))
      // Until a live fill confirms how quotes read, a real combo is one contract.
      // After that, a count that fits the budget at the highest price we would
      // take: a request by dollar amount had every quote sized 0 (2026-11-23).
      const ask = real && !pricing.confirmed ? 1 : comboRfqContracts(budgetUsd, pick.chance, minEdge, bot.size.maxContracts)
      if (ask < 1) return say('combo_skipped', `not one contract fits the $${budgetUsd} budget at our ${(pick.chance * 100).toFixed(1)}%`)
      rfq = await kalshi.createRfq(market, { contracts: ask })
      let best: ReturnType<typeof bestQuote<{ id: string; yesBidC: number; noBidC: number; contracts: number }>> = null
      const multiplied = pick.legs.reduce((p, l) => p * l.ourP, 1)
      const comboRefC = pick.legsPriceC * (multiplied > 0 ? Math.max(1, pick.chance / multiplied) : 1)
      for (let i = 0; i < COMBO_QUOTE_WAIT_S && !best; i++) {
        await new Promise((r) => setTimeout(r, 1000))
        // Legs that move together are worth more than multiplied; a fair
        // quote is checked against that (shared/combos.ts quotePrice).
        best = bestQuote(await kalshi.rfqQuotes(rfq), pick.legsPriceC, pricing.confirmed, comboRefC)
      }
      if (!best) return say('combo_skipped', `no quote that adds up within ${COMBO_QUOTE_WAIT_S}s for legs worth ${pick.legsPriceC}c`)
      const priceC = best.price.buyYesC!
      const reading = best.price.reading!
      const verdict = v2Verdict(v2, priceC, minEdge)
      const edge = verdict.edgePp
      if (!verdict.ok) return say('combo_skipped', `combo system v2: ${verdict.why}`)
      const contracts = Math.floor(best.quote.contracts)
      // The maker sized the quote; it must still fit the budget at its price.
      // The first unconfirmed live combo is one contract, which may cost up to $1.
      const probe = real && !pricing.confirmed
      if (probe && contracts !== 1) return say('combo_skipped', `the quote is for ${best.quote.contracts} contracts; until a fill confirms how quotes read, only a one contract quote is taken`)
      const cap = probe ? Math.max(budgetUsd, 1) : budgetUsd
      if (contracts < 1 || (contracts * priceC) / 100 > cap + 0.01) {
        return say('combo_skipped', `the quote for ${best.quote.contracts} at ${priceC}c does not fit the $${cap} budget`)
      }
      const tags = signals.get(pick.legs[0]!.signalKey)
      const now = Date.now()
      const base: Ticket = {
        id: `${createHash('sha256').update(`${bot.id}|${key}|${day}`).digest('hex').slice(0, 32)}-${now.toString(36)}`,
        botId: bot.id, botName: bot.name, signalKey: key, gameId: `combo:${pick.legs.map((l) => l.gameId).join('+')}`, title: `Combo: ${titles}`,
        venue: real ? 'kalshi' : 'paper', priceSource: 'kalshi', contract: market, side: 'yes',
        contracts, limitPriceC: Math.round(priceC), evCents: edge,
        costUsd: 0, status: 'filled', filledContracts: 0, avgFillC: null, feeUsd: 0, pnlUsd: null, venueOrderId: null,
        createdAt: now, updatedAt: now,
        why: `${pick.legs.length} legs, our chance ${(pick.chance * 100).toFixed(1)}% by ${pick.source === 'lazy_edge' ? 'LazyEdge' : pick.source === 'mixed' ? "the legs' Kalshi mids plus LazyEdge's measured edge on each stat" : 'the legs multiplied'}, legs ${pick.legsPriceC}c one by one`,
        audit: [`quote ${best.price.why}`, `reading ${reading}${pricing.confirmed ? ' (confirmed)' : ' (not yet confirmed by a live fill)'}`, ...pick.legs.map((l) => `leg ${l.side.toUpperCase()} ${l.contract} at ${l.askC}c, ours ${(l.ourP * 100).toFixed(1)}%`)],
        error: null,
        // A combo backs no one team, so it carries no score or favorite.
        play: tags ? { ...playTags(tags), lane: 'COMBO', edgePp: edge, ourP: pick.chance, lead: null, teamWinP: null } : undefined,
        rules: rulesOf(bot),
        exit: null,
        legs: pick.legs.map((l) => ({ contract: l.contract, side: l.side, gameId: l.gameId }))
      }
      const write = (t: Ticket): void => { ledger.append({ type: 'ticket', ticket: t }); this.emit('ticket', t) }
      if (!real) {
        // The quote is read, never taken: the paper fill is the quote's price
        // and size, with Kalshi's taker fee.
        write({ ...base, filledContracts: contracts, avgFillC: priceC, costUsd: (contracts * priceC) / 100, feeUsd: exitFee(priceC, contracts, true) })
        return say('filled', `YES ${contracts} @ ${priceC}c from a real quote, not taken`)
      }

      // The last moment, as for any order: a kill switch, the bot off or out
      // of live, or new terms, made while quotes were read, win.
      const nowAccount = settingsStore.account()
      const nowBot = settingsStore.bots().find((b) => b.id === bot.id)
      const stop = nowAccount.killSwitch ? 'the kill switch is on' : !nowBot?.enabled || nowBot.mode !== 'live' ? 'the bot was switched off or out of live' : !terms.status().accepted ? 'the terms need accepting' : null
      if (stop) return say('combo_skipped', `${stop}; the quote was not taken`)

      const acceptedAt = Date.now()
      acceptTried = true
      let acceptError: string | null = null
      // An accept whose answer is lost may still have filled, so the fills are
      // read either way and whatever filled is recorded.
      try { await kalshi.acceptQuote(rfq, best.quote.id, acceptSideFor(reading)) } catch (err) { acceptError = (err as Error).message.slice(0, 160) }

      // Wait for the fills to settle: the full size, or the same count twice.
      let rows: Awaited<ReturnType<KalshiVenue['fillsSince']>> = []
      let last = -1
      for (let i = 0; i < 12; i++) {
        await new Promise((r) => setTimeout(r, 1000))
        // One failed read is not "no fill": keep the last rows and read again,
        // so an accepted combo always ends as a ticket (2026-12-24 review).
        try { rows = await kalshi.fillsSince(market, acceptedAt) } catch { continue }
        const n = rows.reduce((s, f) => s + f.contracts, 0)
        if (n >= contracts || (n > 0 && n === last)) break
        last = n
      }
      const accept = { at: acceptedAt, reading, expectedC: priceC }
      if (!rows.length) {
        // Nothing filled yet is not the same as nothing filled: the combo is
        // kept as waiting, reconcile keeps reading Kalshi's fills for it, and
        // no new live combo goes out until it is settled either way.
        write({ ...base, status: 'resting', comboAccept: accept, error: acceptError ? `accept answer lost: ${acceptError}` : null })
        return say('combo_waiting', acceptError ? `the accept answer was lost (${acceptError}); watching Kalshi's fills for it` : 'quote accepted, no fill yet; watching Kalshi\'s fills for it')
      }
      this.recordComboFills({ ...base, comboAccept: accept }, rows)
    } catch (err) {
      say('combo_failed', (err as Error).message.slice(0, 160))
    } finally {
      if (rfq && !acceptTried) await kalshi.deleteRfq(rfq).catch(() => {})
    }
  }

  // A live combo's fills, from Kalshi's own record: each side that filled is
  // its own ticket at its own price, so the ledger always holds what Kalshi
  // holds. The fill then confirms how quotes read, or switches live combos off.
  // Public for the combo picker (combos/picker.ts), whose live buys are
  // recorded and checked exactly as a bot's are.
  recordComboFills(base: Ticket, rows: Awaited<ReturnType<KalshiVenue['fillsSince']>>): void {
    const acc = base.comboAccept!
    const priceC = acc.expectedC
    const contracts = base.contracts
    const pricing = readComboPricing()
    const write = (t: Ticket): void => { ledger.append({ type: 'ticket', ticket: { ...t, updatedAt: Date.now() } }); this.emit('ticket', t) }
    const say = (outcome: string, detail: string): void => this.log(base.botId, base.botName, base.title, outcome, detail)
    {
      const bySide = new Map<'yes' | 'no' | 'unknown', { n: number; cost: number; fee: number }>()
      for (const f of rows) {
        const side = fillPosition(f.action, f.side) ?? 'unknown'
        const px = side === 'no' ? f.noC : f.yesC
        const g = bySide.get(side) ?? { n: 0, cost: 0, fee: 0 }
        bySide.set(side, { n: g.n + f.contracts, cost: g.cost + f.contracts * px, fee: g.fee + f.feeUsd })
      }
      const yes = bySide.get('yes')
      const odd = [...bySide.entries()].filter(([s]) => s !== 'yes')
      // The YES ticket keeps the waiting ticket's id, so it replaces it; with
      // nothing on YES the waiting ticket is closed as cancelled.
      if (yes) {
        const avg = Math.round((yes.cost / yes.n) * 100) / 100
        write({ ...base, error: null, filledContracts: yes.n, avgFillC: avg, costUsd: yes.cost / 100, feeUsd: Math.round(yes.fee * 10000) / 10000, status: yes.n < contracts ? 'partial' : 'filled' })
      } else if (base.status === 'resting') {
        write({ ...base, status: 'cancelled' })
      }
      for (const [side, g] of odd) {
        write({ ...base, id: `${base.id}-${side}`, side: side === 'no' ? 'no' : 'yes', filledContracts: g.n, avgFillC: Math.round((g.cost / g.n) * 100) / 100, costUsd: g.cost / 100, feeUsd: g.fee, status: 'filled', error: `filled as ${side} where YES was expected` })
      }
      const yesAvg = yes ? yes.cost / yes.n : null
      if (odd.length || yesAvg === null || !fillMatches(priceC, yesAvg)) {
        const why = odd.length ? `a combo filled as ${odd.map(([s, g]) => `${g.n} ${s}`).join(' and ')} where YES was expected` : `a combo filled at ${yesAvg?.toFixed(2)}c where ${priceC}c was expected`
        writeComboPricing({ ...pricing, confirmed: null, disabled: why })
        ledger.append({ type: 'note', at: Date.now(), botId: base.botId, text: `Live combos switched off: ${why}. Check the position on Kalshi.` })
        return say('combo_mismatch', `${why}; live combos are off until this is looked at`)
      }
      if (!pricing.confirmed) writeComboPricing({ ...pricing, confirmed: acc.reading })
      say('filled', `YES ${yes!.n} @ ${yesAvg.toFixed(2)}c, as the quote read`)
    }
  }

  // A live combo accepted with no fill seen yet: Kalshi's fills are read again
  // each reconcile. After thirty minutes with nothing, it is closed as not
  // filled; until then it blocks new live combos.
  private async resolveCombo(t: Ticket): Promise<void> {
    const acc = t.comboAccept!
    const rows = await (this.venues.kalshi as KalshiVenue).fillsSince(t.contract, acc.at)
    if (rows.length) return this.recordComboFills(t, rows)
    if (Date.now() - acc.at > 30 * 60_000) {
      this.update(t, { status: 'cancelled', error: 'no fill on Kalshi thirty minutes after the accept' })
      this.log(t.botId, t.botName, t.title, 'cancelled', 'no fill on Kalshi thirty minutes after the accept')
    }
  }

  // ── Day profit lock ──────────────────────────────────────────────────

  // Reads the day every 30 seconds while the engine runs. Live money is the
  // Kalshi account value, which Kalshi marks itself; paper is the paper
  // balance plus each open position at its bid. When the lock fires, the
  // index runs the same cash out as the button.
  private async checkProfitLock(): Promise<void> {
    if (Date.now() - this.lastLockAt < LOCK_EVERY_MS) return
    this.lastLockAt = Date.now()
    const lock = settingsStore.account().profitLock
    const value = lock.watch === 'live' ? this.state.venues.kalshi?.equityUsd ?? null : await this.paperMarked()
    if (value === null || value <= 0) { this.lockNowPct = null; return }
    const prev = this.lockDay ?? readLockDay()
    const start = rollDay(prev, today(), lock.watch, value)
    const { day, fire } = checkLock(lock, start, value)
    this.lockNowPct = dayPct(day, value)
    if (fire) day.firedAt = Date.now()
    if (JSON.stringify(day) !== JSON.stringify(prev)) writeLockDay(day)
    this.lockDay = day
    if (fire) this.emit('profitLock', fire)
  }

  // The paper balance plus every open paper position at what it could be sold
  // for now. A position with no bid counts at what it cost.
  private async paperMarked(): Promise<number | null> {
    const { balanceUsd } = this.paperState()
    if (balanceUsd === null) return null
    let marked = 0
    for (const t of ledger.active(2)) {
      if (t.venue !== 'paper' || !isOpen(t) || !(t.filledContracts > 0)) continue
      const held = t.filledContracts - (t.exit?.filledContracts ?? 0)
      const bid = await this.bidFor(t).catch(() => null)
      marked += bid ? (held * bid.bidC) / 100 : t.costUsd + t.feeUsd
    }
    return balanceUsd + marked
  }

  lockState(): LockState {
    const lock = settingsStore.account().profitLock
    const d = this.lockDay ?? readLockDay() ?? { day: today(), watch: lock.watch, startUsd: 0, highPct: 0, firedAt: null }
    const current = d.day === today() && d.watch === lock.watch
    return {
      ...(current ? d : { day: today(), watch: lock.watch, startUsd: 0, highPct: 0, firedAt: null }),
      enabled: lock.enabled,
      nowPct: current ? this.lockNowPct : null,
      armed: lock.enabled && !(current && d.firedAt)
    }
  }

  // ── Cash out ─────────────────────────────────────────────────────────

  // Every open position across every bot, sold now at the bid: the user's
  // "lock it in" button. The caller has already switched every bot off and
  // the kill switch on, so nothing re-enters and nothing rests on the book.
  // Kalshi sells are immediate or cancel and reduce only, so a sale can never
  // open a position; paper sells only what the real bid offers, as a taker.
  // `onlyInProfit` keeps any position whose bid is not above what was paid.
  async cashOutAll(onlyInProfit: boolean, scope: 'all' | 'live' | 'paper' = 'all'): Promise<Omit<CashOutResult, 'botsOff'>> {
    // Never alongside a cycle, which could be selling the same position.
    for (let i = 0; this.busy && i < 600; i++) await new Promise((r) => setTimeout(r, 100))
    if (this.busy) throw new Error('The engine is still in the middle of a cycle. Try again in a moment.')
    this.busy = true
    try {
      return await this.sellEverything(onlyInProfit, scope)
    } finally {
      this.busy = false
    }
  }

  private async sellEverything(onlyInProfit: boolean, scope: 'all' | 'live' | 'paper'): Promise<Omit<CashOutResult, 'botsOff'>> {
    const out: Omit<CashOutResult, 'botsOff'> = { sold: 0, partly: 0, kept: [], contracts: 0, pnlUsd: 0 }
    const keep = (t: Ticket, why: string): void => { out.kept.push({ title: t.title, why }) }
    const kalshi = this.venues.kalshi
    for (const t of ledger.active(2)) {
      if (!isOpen(t) || t.status === 'dry_run' || !(t.filledContracts > 0) || t.avgFillC === null) continue
      if ((scope === 'live' && t.venue === 'paper') || (scope === 'paper' && t.venue !== 'paper')) continue
      if (t.priceSource !== 'kalshi' || (t.venue !== 'paper' && t.venue !== 'kalshi')) { keep(t, `${t.venue} positions cannot be sold from the app yet`); continue }
      try {
        let exit: TicketExit = t.exit ?? { ...newExit('mark', t.avgFillC, 0), status: 'waiting' }
        if (t.venue === 'kalshi') {
          if (!kalshi.sell || !kalshi.findOrder) { keep(t, 'selling is not available'); continue }
          if (exit.pending) { keep(t, 'an earlier sell is still being confirmed; checked on the next cycle'); continue }
          // The kill switch pulled any resting sell; count what it sold first.
          if (exit.orderId) {
            const u = await kalshi.status(exit.orderId, { contract: t.contract, side: t.side })
            if (!u) { keep(t, 'its resting sell could not be read'); continue }
            exit = { ...withOrderTotals(exit, { contracts: u.filledContracts, avgC: u.avgFillC, feeUsd: u.feeUsd }), status: 'waiting', orderId: null, prior: undefined, killed: false }
          }
        }
        const held = t.filledContracts - exit.filledContracts
        if (nothingHeld(held)) { this.recordExit(t, exit, 'everything held had sold'); continue }
        const bid = await this.bidFor(t)
        if (!bid) { keep(t, 'nobody is bidding on it right now'); continue }
        if (onlyInProfit && bid.bidC <= t.avgFillC) { keep(t, `the bid ${bid.bidC}c is not above the ${t.avgFillC}c paid`); continue }

        let fill: { contracts: number; priceC: number; feeUsd: number } | null
        if (t.venue === 'paper') {
          const n = Math.min(held, bid.size)
          fill = { contracts: n, priceC: bid.bidC, feeUsd: exitFee(bid.bidC, n, true) }
        } else {
          const clientOrderId = `${t.id.slice(0, 36)}-c${Date.now().toString(36)}`
          this.update(t, { exit: { ...exit, pending: { clientOrderId, timeInForce: 'ioc', sentAt: Date.now() }, cashout: true } })
          const res = await kalshi.sell!({ contract: t.contract, side: t.side, contracts: held, priceC: bid.bidC, timeInForce: 'ioc', clientOrderId })
          if (!res.ok) {
            if (res.retryable) { keep(t, `the sell was not confirmed (${res.error}); it is checked on the next cycle`); continue }
            this.update(t, { exit: { ...exit, pending: null, cashout: true } })
            keep(t, `Kalshi refused the sell: ${res.error}`); continue
          }
          fill = res.filledContracts > 0 ? { contracts: res.filledContracts, priceC: res.avgFillC ?? bid.bidC, feeUsd: res.feeUsd } : null
        }
        const next: TicketExit = { ...(fill ? addExitFill(exit, fill) : exit), pending: null, cashout: true }
        if (!fill || fill.contracts < 1) { this.update(t, { exit: next }); keep(t, `no contracts sold at the ${bid.bidC}c bid`); continue }
        this.recordExit(t, next, `cash out: sold ${fill.contracts} @ ${fill.priceC}c`)
        out.contracts += fill.contracts
        out.pnlUsd += fill.contracts * (fill.priceC - t.avgFillC) / 100 - fill.feeUsd
        if (next.filledContracts >= t.filledContracts) out.sold++
        else { out.partly++; keep(t, `only ${fill.contracts} of ${held} were bid for at ${fill.priceC}c; the rest is held to settlement`) }
      } catch (err) {
        keep(t, (err as Error).message.slice(0, 160))
      }
    }
    out.pnlUsd = Math.round(out.pnlUsd * 100) / 100
    this.emitState()
    return out
  }

  // The game clock for a ticket, from this cycle's board.
  private clockOf(t: Ticket): Signal['clock'] {
    return this.state.board.find((s) => s.gameId === t.gameId && s.clock)?.clock ?? null
  }

  // The bid on the side this ticket holds, from the other side's ask.
  private async bidFor(t: Ticket): Promise<{ bidC: number; size: number } | null> {
    const venue = this.venues[t.venue === 'paper' ? t.priceSource : t.venue]
    await this.bookSlot()
    const other = await venue.quote(t.contract, t.side === 'yes' ? 'no' : 'yes')
    return other ? bidFromOtherAsk(other.ask, other.askSize) : null
  }

  private async paperExit(t: Ticket, exit: TicketExit, held: number): Promise<void> {
    const bid = await this.bidFor(t)
    const fill = paperExitFill(exit, held, bid)
    if (!fill) return
    this.recordExit(t, addExitFill(exit, fill), `${exit.mode} sold ${fill.contracts} @ ${fill.priceC}c (bid ${bid!.bidC}c x ${bid!.size})`)
  }

  // Every sell is written to the ledger as pending before it is sent, so an
  // answer lost to a timeout or a crash is looked up on Kalshi by its client
  // order id, never sent a second time. The kill switch is read again just
  // before every sell, and a limit sell that lands after it was pressed is
  // pulled straight back.
  private async kalshiExit(t: Ticket, exit: TicketExit, held: number): Promise<void> {
    const venue = this.venues.kalshi
    if (!venue.sell || !venue.findOrder) return
    const killed = (): boolean => settingsStore.account().killSwitch
    const totals = (u: { filledContracts: number; avgFillC: number | null; feeUsd: number | null }) => ({ contracts: u.filledContracts, avgC: u.avgFillC, feeUsd: u.feeUsd })

    if (exit.pending) {
      const p = exit.pending
      const id = await venue.findOrder(t.contract, p.clientOrderId)
      // Just sent and not listed yet: unknown, not absent. Look again later.
      if (!id && p.sentAt && Date.now() - p.sentAt < 60_000) return
      if (!id) {
        // It never reached the book. Clear it and carry on as before.
        exit = { ...exit, pending: null }
        this.update(t, { exit })
      } else {
        const u = await venue.status(id, { contract: t.contract, side: t.side })
        if (!u) return
        const base: TicketExit = { ...exit, pending: null, prior: { contracts: exit.filledContracts, avgC: exit.avgC, feeUsd: exit.feeUsd } }
        if (p.timeInForce === 'gtc') {
          let found = withOrderTotals({ ...base, status: 'resting', orderId: id }, totals(u))
          // Found after the kill switch was pressed: pull it straight back.
          if (killed() && !u.done && found.filledContracts < t.filledContracts) {
            try { await venue.cancel(id, t.contract); found = { ...found, killed: true } } catch (err) { this.log(t.botId, t.botName, t.title, 'cancel_failed', (err as Error).message) }
          }
          return this.recordExit(t, found, 'found the limit sell on the book')
        }
        return this.recordExit(t, { ...withOrderTotals(base, totals(u)), prior: undefined }, `found the mark sell: ${u.filledContracts} sold`)
      }
      held = t.filledContracts - exit.filledContracts
    }

    if (exit.mode === 'limit') {
      if (exit.status === 'waiting') {
        if (killed()) return
        const clientOrderId = `${t.id.slice(0, 36)}-x${Date.now().toString(36)}`
        this.update(t, { exit: { ...exit, pending: { clientOrderId, timeInForce: 'gtc', sentAt: Date.now() } } })
        const res = await venue.sell({ contract: t.contract, side: t.side, contracts: held, priceC: exit.targetC, timeInForce: 'gtc', clientOrderId })
        if (!res.ok) {
          // A timeout or a server error may have landed: it stays pending and is looked up next cycle.
          if (res.retryable) return this.log(t.botId, t.botName, t.title, 'exit_retry', `limit sell not confirmed: ${res.error}`)
          return this.recordExit(t, { ...exit, pending: null, status: 'failed', error: res.error }, `limit sell refused: ${res.error}`)
        }
        let next = withOrderTotals({ ...exit, pending: null, status: 'resting', orderId: res.venueOrderId, prior: { contracts: exit.filledContracts, avgC: exit.avgC, feeUsd: exit.feeUsd } }, totals(res))
        if (killed() && res.venueOrderId && next.filledContracts < t.filledContracts) {
          try { await venue.cancel(res.venueOrderId, t.contract); next = { ...next, killed: true } } catch (err) { this.log(t.botId, t.botName, t.title, 'cancel_failed', (err as Error).message) }
        }
        return this.recordExit(t, next, `limit sell resting: ${held} @ ${exit.targetC}c`)
      }
      if (exit.status === 'resting' && exit.orderId) {
        const u = await venue.status(exit.orderId, { contract: t.contract, side: t.side })
        if (!u) return
        // Kalshi reports this order's own totals; what sold before it is kept.
        const next = withOrderTotals(exit, totals(u))
        const ended = u.done && next.filledContracts < t.filledContracts
        if (next.filledContracts === exit.filledContracts && !ended) return
        // Pulled by the kill switch: keep what sold and place the rest again later.
        if (ended && exit.killed) return this.recordExit(t, { ...next, status: 'waiting', orderId: null, prior: undefined, killed: false }, `limit sell pulled by the kill switch after ${next.filledContracts} sold`)
        // A sell that ended unfilled or part filled leaves the rest to settle.
        return this.recordExit(t, ended ? { ...next, status: 'failed', orderId: null, error: 'the limit sell ended before it all sold' } : next,
          ended ? 'limit sell ended; the rest is held to settlement' : `limit sold ${next.filledContracts} @ ${next.avgC}c`)
      }
      return
    }
    // mark: sell at the bid once it reaches the target, never more than held.
    // time: the same sell, once it is due, with a target any bid meets.
    if (killed()) return
    const bid = await this.bidFor(t)
    if (!bid || bid.bidC < exit.targetC || killed()) return
    const clientOrderId = `${t.id.slice(0, 36)}-m${Date.now().toString(36)}`
    this.update(t, { exit: { ...exit, pending: { clientOrderId, timeInForce: 'ioc', sentAt: Date.now() } } })
    const res = await venue.sell({ contract: t.contract, side: t.side, contracts: held, priceC: bid.bidC, timeInForce: 'ioc', clientOrderId })
    if (!res.ok) {
      if (res.retryable) return this.log(t.botId, t.botName, t.title, 'exit_retry', `${exit.mode} sell not confirmed: ${res.error}`)
      this.update(t, { exit: { ...exit, pending: null } })
      return this.log(t.botId, t.botName, t.title, 'exit_failed', `${exit.mode} sell refused: ${res.error}`)
    }
    const cleared: TicketExit = { ...exit, pending: null }
    if (!(res.filledContracts > 0)) return this.update(t, { exit: cleared })
    this.recordExit(t, addExitFill(cleared, { contracts: res.filledContracts, priceC: res.avgFillC ?? bid.bidC, feeUsd: res.feeUsd }), `${exit.mode} sold ${res.filledContracts} @ ${res.avgFillC ?? bid.bidC}c`)
  }

  // Writes the exit; once everything held is sold, the ticket closes with its P&L.
  // A combo sold back to a maker by hand (combos/open.ts): every open ticket on
  // that combo market takes the sale as its exit, oldest first, so its P&L is
  // the sale and not the settlement.
  recordComboCashOut(contract: string, contracts: number, priceC: number, feeUsd: number): void {
    let left = contracts
    let fee = feeUsd
    for (const t of ledger.active(30).filter((x) => x.contract === contract && isOpen(x) && x.venue === 'kalshi' && x.filledContracts > 0 && x.avgFillC !== null).sort((a, b) => a.createdAt - b.createdAt)) {
      if (left <= 0) break
      const exit: TicketExit = t.exit ?? { ...newExit('mark', t.avgFillC!, 0), status: 'waiting' }
      const n = Math.min(left, t.filledContracts - exit.filledContracts)
      if (n <= 0) continue
      const share = Math.round(fee * (n / left) * 100) / 100
      this.recordExit(t, { ...addExitFill(exit, { contracts: n, priceC, feeUsd: share }), pending: null, cashout: true }, `combo cashed out: sold ${n} @ ${priceC}c`)
      left -= n
      fee -= share
    }
  }

  private recordExit(t: Ticket, exit: TicketExit, detail: string): void {
    const allSold = exit.filledContracts >= t.filledContracts
    const done: TicketExit = allSold ? { ...exit, status: 'done', orderId: null } : exit
    this.update(t, allSold ? { exit: done, status: 'exited', pnlUsd: positionPnl({ ...t, exit: done }, null) } : { exit: done })
    this.log(t.botId, t.botName, t.title, allSold ? 'exited' : `exit_${exit.status}`, detail)
  }

  // A paper bid waits like a real one (2026-11-21): it fills only when the
  // live ask on the venue it was priced off comes down to it, at its own
  // price, no more contracts than the ask offers, with Kalshi's resting fee;
  // past its wait it is cancelled with nothing filled. One partly filled is
  // done, the rest cancelled, so a paper record never assumes a later fill.
  private async paperBids(): Promise<void> {
    for (const t of ledger.active(1)) {
      if (t.venue !== 'paper' || t.status !== 'resting' || !t.restS) continue
      const book = await this.venues[t.priceSource].quote(t.contract, t.side).catch(() => null)
      const askC = book?.ask == null ? null : Math.round(book.ask * 100)
      if (askC !== null && askC <= t.limitPriceC) {
        const filled = Math.min(t.contracts, Math.floor(book?.askSize ?? 0))
        if (filled > 0) {
          this.update(t, {
            status: filled < t.contracts ? 'partial' : 'filled', filledContracts: filled, avgFillC: t.limitPriceC,
            feeUsd: Math.ceil(kalshiFee(t.limitPriceC / 100, filled, false) * 100 - 1e-9) / 100,
            costUsd: (filled * t.limitPriceC) / 100,
            audit: [...t.audit, `paper bid filled ${filled} @ ${t.limitPriceC}c when the ask came down to ${askC}c`]
          })
          this.log(t.botId, t.botName, t.title, 'filled', `paper bid ${filled} @ ${t.limitPriceC}c`)
          continue
        }
      }
      if (Date.now() - t.createdAt > t.restS * 1000) {
        this.update(t, { status: 'cancelled', costUsd: 0, error: `the bid at ${t.limitPriceC}c waited ${t.restS}s and the ask never came down to it` })
      }
    }
  }

  private update(t: Ticket, patch: Partial<Ticket>): void {
    const next = { ...t, ...patch, updatedAt: Date.now() }
    ledger.append({ type: 'ticket', ticket: next })
    this.emit('ticket', next)
  }

  // ── Paper balance ────────────────────────────────────────────────────

  private paperState(): VenueState {
    const start = settingsStore.account().venues.paper.startingBalanceUsd
    const paper = ledger.tickets(3650).filter((t) => t.venue === 'paper')
    const open = paper.filter(isOpen).reduce((s, t) => s + t.costUsd + t.feeUsd, 0)
    const settled = paper.reduce((s, t) => s + (t.pnlUsd ?? 0), 0)
    const balance = start + settled - open
    return { balanceUsd: balance, equityUsd: balance + open }
  }

  // ── Bookkeeping ──────────────────────────────────────────────────────

  // The Kalshi book on the signal's side as the bot saw it: the requote's read
  // when it had one, else the price stream's top, else nothing (no book is
  // read only for the candidate log).
  private seenBook(s: Signal): SeenBook | null {
    const q = s.quotes.find((x) => x.venue === 'kalshi')
    if (!q) return null
    const c = (x: number | null | undefined): number | null => (x == null ? null : Math.round(x * 1000) / 10)
    if (s.bookReadAt != null) return { askC: c(q.ask), askSize: q.askSize, bidC: c(q.bid), bidSize: null, at: s.bookReadAt }
    const live = this.streamQuote(q.contract, q.side)
    return live ? { askC: c(live.ask), askSize: live.askSize, bidC: c(live.bid), bidSize: null, at: Date.now() } : null
  }

  private skip(bot: BotSettings, s: Signal, gate: string, detail: string): void {
    // Every skip, of any gate, goes to the missed plays record with the play
    // as it looked, so a night's skips can be graded against how they ended.
    missed.note(bot.id, s, gate, detail)
    // And every NBA one to the candidate log, with the book (2026-12-21).
    if (s.sport === 'NBA') candidates.note(bot, s, gate, this.seenBook(s))
    // A gate that only restates the bot's settings is shown on the Board and
    // kept out of the ledger (it was 96% of it).
    if (SETTINGS_GATES.has(gate)) return
    // One ledger line per bot, signal and gate per day, like the Python
    // decline throttle, so the record says why without a line every cycle.
    if (this.skipDay !== today()) { this.skipSeen.clear(); this.skipDay = today() }
    const key = `${today()}|${bot.id}|${s.key}|${gate}`
    if (this.skipSeen.has(key)) return
    this.skipSeen.add(key)
    ledger.append({ type: 'skip', at: Date.now(), botId: bot.id, signalKey: s.key, gate, detail })
    if (isLimitGate(gate)) { this.rollHeld(); this.addHeld(bot.id, gate, s.key) }
    this.log(bot.id, bot.name, s.title, `skip:${gate}`, detail)
  }

  log(botId: string, botName: string, title: string, outcome: string, detail: string): void {
    this.state.recent.unshift({ at: Date.now(), botId, botName, title, outcome, detail })
    this.state.recent.length = Math.min(this.state.recent.length, 300)
  }

  private emitState(): void {
    this.emit('state', this.state)
  }
}

function tally(refused: { source: string; reason: string }[]): SupervisorState['refused'] {
  const m = new Map<string, { source: string; reason: string; count: number }>()
  for (const r of refused) {
    const k = `${r.source}|${r.reason}`
    const e = m.get(k)
    if (e) e.count++
    else m.set(k, { ...r, count: 1 })
  }
  return [...m.values()].sort((a, b) => b.count - a.count)
}

// The player and stat line already bought, among these tickers, for a prop
// on the same player's stat (its Kalshi ladder), or null (guards.onePerPlayerStat).
export function playerStatBought(signal: Signal, held: readonly string[]): string | null {
  if (signal.lane !== 'PROP') return null
  const mine = signal.quotes.find((q) => q.venue === 'kalshi')?.contract
  if (!mine) return null
  const prefix = ladderPrefix(mine)
  return held.find((c) => c.startsWith(prefix)) ?? null
}
