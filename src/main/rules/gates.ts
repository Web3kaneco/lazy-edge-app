// The universal gate stack. Order
// follows the server engine's Kalshi executor. Every gate fails
// closed, and every skip names the gate so the ledger can say why nothing
// traded, which is how the 2026-07-23 silent slate would have been caught.
import { createHash } from 'node:crypto'
import { tradingDay } from '@shared/day'
import { NEVER_TRADE_LABELS, type AccountSettings, type BotSettings, type Quarter, type VenueId } from '@shared/schema'
import { isOurPick, isTeamPlay, minutesIntoQuarter, quarterOf, teamWinP, type ContractSide, type Signal, type VenueQuote } from '@shared/signal'
import { botVenues, type RealVenue } from '@shared/venues'
import { assistRoom, freshNumbers, isNearEven, ladderPrefix } from '@shared/proprungs'
import { breakevenProb, evCents, kalshiFee } from './fees'
import { resolveSide } from './side'
import { opposedBy, type Position } from './stance'

export interface VenueState {
  // Usable balance in dollars, null when the venue could not be read.
  balanceUsd: number | null
  // Balance plus marked open positions, the base for the per game cap.
  equityUsd: number | null
  // Why new orders on this venue wait for now, in words, or null.
  hold?: string | null
}

export interface GateContext {
  now: number
  venues: Partial<Record<VenueId, VenueState>>
  // The real venues the user has saved a key for. A bot prices and trades only
  // on these (shared/venues.ts).
  keyed: readonly RealVenue[]
  // Signal keys and contract tickers this bot holds open, of any age.
  openMarketKeys: ReadonlySet<string>
  // Signal keys other bots hold open with real money, to the holding bot's
  // name, so two live bots never buy the same pregame pick (2026-11-25).
  othersHoldLive?: ReadonlyMap<string, string>
  // This bot's open positions on this game.
  gamePositions: readonly Position[]
  // Open cost already committed on this game by this bot, in dollars.
  gameExposureUsd: number
  accountOpenExposureUsd: number
  // Real money open on Novig, against the account's Novig cap.
  novigOpenUsd?: number
  botDailyPnlUsd: number
  accountDailyPnlUsd: number
  botTradesToday: number
  // Earlier entries by this bot on this play today. A bot that exited may
  // enter again, and each entry needs its own order id.
  entriesToday?: number
  // Orders on this play today that came back cancelled with nothing filled.
  cancelledToday?: number
  // Entries holding contracts by this bot on this game today, for one entry a game.
  gameEntriesToday?: number
  // Adds this bot sent on this game today that were not refused or cancelled
  // unfilled (guards.add), so one add a game holds even while it rests.
  addsToday?: number
  // Every order this bot sent on this play today, filled or not, so a new bid
  // after one that expired gets its own order id.
  attemptsToday?: number
  // Orders on this play today that rested on the book, so a bot that bids
  // first takes the ask after its bid has had its wait.
  restedToday?: number
}

export interface TradeDecision {
  kind: 'trade'
  venue: VenueId
  priceSource: VenueId
  contract: string
  side: ContractSide
  contracts: number
  limitPriceC: number
  costUsd: number
  evCents: number
  pCalibrated: number
  breakeven: number
  idempotencyKey: string
  autoCancelS: number
  // A bid below the ask that waits up to autoCancelS seconds for the price
  // to come down (orderType 'bid'), rather than taking the ask now.
  rest?: boolean
  // A bid under an ask that passed (orderType 'join'), so the supervisor
  // records how many contracts sat ahead of it at its price.
  join?: { askC: number }
  // One add to a contract and side the bot already holds (guards.add).
  add?: true
  audit: string[]
}

export interface SkipDecision {
  kind: 'skip'
  gate: string
  detail: string
}

export type Decision = TradeDecision | SkipDecision

const skip = (gate: string, detail = ''): SkipDecision => ({ kind: 'skip', gate, detail })

interface Candidate {
  quote: VenueQuote & { ask: number }
  pCal: number
  ev: number
  // A bid below the ask, in cents, when the ask itself does not pass.
  bidC?: number
  // Every venue the route looked at, with its price and EV or why it was
  // passed over, so a ticket shows the comparison, not only the winner.
  compared?: string[]
}

// The gates that need no price: settings, side, clock and pace. The
// supervisor runs these before it reads a single order book, so a play the
// bot could never take costs nothing, and evaluate() runs them again so the
// two can never disagree.
// A player prop's stat and side, as 'REB under', from the Kalshi ticker
// (KXNBAREB-...) and the side the prop takes. Null when either cannot be read.
export function propSideOf(signal: Pick<Signal, 'key' | 'quotes' | 'prop'>): string | null {
  if (!signal.prop) return null
  const ticker = [signal.key, ...signal.quotes.map((q) => q.contract)].map((s) => /KXNBA(PTS|REB|AST|3PT)-/.exec(s ?? '')).find(Boolean)
  // Kalshi's threes series is 3PT; the setting names it 3PM, threes made.
  return ticker ? `${ticker[1] === '3PT' ? '3PM' : ticker[1]} ${signal.prop.over ? 'over' : 'under'}` : null
}

export function preGates(signal: Signal, bot: BotSettings, account: AccountSettings, ctx: GateContext): SkipDecision | null {
  const live = bot.mode === 'live'

  // 1. The bot and the account must both allow trading at all.
  if (!bot.enabled) return skip('bot_disabled')
  if (live && account.killSwitch) return skip('kill_switch')

  // 2. Lane allowlist. A lane the user did not enable physically cannot reach
  // an order (runbook gate 2).
  if (!bot.market.sports.includes(signal.sport)) return skip('sport_not_enabled', signal.sport)
  if (!bot.market.lanes.includes(signal.lane)) return skip('lane_not_enabled', signal.lane)
  if (bot.market.phase !== 'both' && bot.market.phase !== signal.phase) return skip('phase_not_enabled', signal.phase)
  // Pregame plays wait for the last minutes before the start (2026-11-21), so
  // the pick and the price have settled. A combos only bot may go early. A
  // play whose start time is not known cannot be shown to be inside the
  // window, so it is refused.
  const window = bot.entry.pregameWindowMin
  if (signal.phase === 'pregame' && window != null && !(bot.combo.only && bot.market.lanes.includes('COMBO'))) {
    if (signal.startsAt == null) return skip('start_unknown')
    const mins = (signal.startsAt - ctx.now) / 60_000
    if (mins > window) return skip('pregame_wait', `starts in ${Math.round(mins)} min, enters in the last ${window}`)
  }
  // One live bot per pregame pick (2026-11-25). On 23 and 24 November two
  // live bots bought the same pick a second apart, so one loss counted twice.
  // The bot that runs first keeps it; paper bots are never held back.
  const holder = live && signal.phase === 'pregame' ? ctx.othersHoldLive?.get(signal.key) : undefined
  if (holder) return skip('held_by_other_bot', `${holder} already holds this pick with real money`)

  // 3. Labels. Some are shown by the API and never ranked; no setting can
  // allow them.
  const label = signal.label.toUpperCase()
  if ((NEVER_TRADE_LABELS as readonly string[]).includes(label)) return skip('label_never_traded', label)
  if (!(bot.market.labels as string[]).includes(label)) return skip('label_not_enabled', label)
  if (bot.entry.measuredOnly && !signal.measured) return skip('not_measured')
  // Props on the game's leading players only, when the bot asks (2026-11-21).
  // A player with no projection cannot be shown to rank, so is refused.
  const top = bot.market.propTopPlayers
  if (signal.lane === 'PROP' && top != null) {
    const rank = signal.prop?.rank ?? null
    if (rank === null || rank > top) return skip('prop_not_top', rank === null ? 'no projection to rank' : `ranked ${rank} in the game, top ${top} only`)
  }
  // Prop stats and sides switched off (2026-11-24). A prop whose stat or side
  // cannot be read is refused while any side is off, rather than guessed.
  if (signal.lane === 'PROP' && bot.market.propSidesOff.length) {
    const side = propSideOf(signal)
    if (side === null) return skip('prop_side_off', 'stat or side unknown')
    if ((bot.market.propSidesOff as string[]).includes(side)) return skip('prop_side_off', side)
  }
  // Which line a prop is bought on (2026-12-05, shared/proprungs.ts). A bot on
  // the feed's line never takes an estimated rung; a bot on near even takes
  // the feed's line only when our side is priced 38 to 62c, and an estimated
  // rung only when it holds nothing else on that player and stat.
  if (signal.lane === 'PROP' && signal.prop) {
    const estimated = signal.prop.estFrom != null
    if (bot.market.propLine !== 'even' && estimated) return skip('prop_line', `estimated from the feed's line ${signal.prop.estFrom}; this bot takes the feed's line`)
    if (bot.market.propLine === 'even' && signal.phase === 'live') {
      if (!estimated && !isNearEven(signal.marketP)) return skip('prop_line', signal.marketP === null ? 'price unknown, near even only' : `priced ${Math.round(signal.marketP * 100)}c, near even only`)
      const mine = signal.quotes.find((q) => q.venue === 'kalshi')?.contract
      const prefix = mine ? ladderPrefix(mine) : null
      const other = prefix ? ctx.gamePositions.find((p) => p.contract.startsWith(prefix) && p.contract !== mine) : undefined
      if (other) return skip('prop_line', `holds ${other.contract} on this player and stat`)
    }
  }
  // Fresh numbers only for in game NBA props (2026-12-06, shared/proprungs.ts).
  if (signal.lane === 'PROP' && signal.sport === 'NBA' && signal.phase === 'live' && signal.prop) {
    const f = freshNumbers(signal.prop, ctx.now)
    if (!f.ok) return skip('stale_numbers', f.why)
  }
  // In game prop unders only early in a quarter (2026-11-24).
  const early = bot.entry.underFirstMin
  if (early !== null && signal.lane === 'PROP' && signal.phase === 'live' && signal.prop && !signal.prop.over) {
    const into = minutesIntoQuarter(signal)
    if (into === null) return skip('under_late', 'how far into the quarter is not known')
    if (into > early) return skip('under_late', `${into.toFixed(1)} minutes into the quarter, unders only in the first ${early}`)
  }
  // In game assist unders with 2 or 3 of room left lose (2026-12-17).
  const roomOff = bot.entry.astUnderRoomOff
  if (roomOff && signal.lane === 'PROP' && signal.phase === 'live' && signal.prop && propSideOf(signal) === 'AST under') {
    const room = assistRoom(signal.prop)
    if (room === null) return skip('ast_under_room', 'his assists so far are not known')
    if (room >= roomOff[0] && room <= roomOff[1]) return skip('ast_under_room', `${room} more assists and the under still wins; skipped at ${roomOff[0]} to ${roomOff[1]}`)
  }
  if (bot.entry.requireTrigger && !signal.trigger) return skip('no_trigger')

  // 4. Side, from the explicit table. Refused rather than guessed.
  if (!resolveSide(signal)) return skip('side_unresolved', signal.signalType)

  // 5. The clock. Live entries need a known clock, because the final seconds
  // lockout cannot be enforced against a clock we cannot read.
  if (signal.phase === 'live') {
    if (!signal.clock) return skip('clock_unknown')
    if (bot.guards.noOvertime && signal.clock.overtime) return skip('overtime')
    const left = signal.clock.secondsRemaining
    if (bot.guards.noEntryFinalS > 0 && (left === null || left <= bot.guards.noEntryFinalS)) {
      return skip('final_seconds', `${left ?? 'unknown'}s left`)
    }
    // The quarters the user picked. A live play with no quarter cannot be
    // shown to be in one, so it is refused.
    const q = quarterOf(signal)
    if (!q) return skip('quarter_unknown')
    if (q !== 'OT' && !bot.market.quarters.includes(q)) return skip('quarter_not_enabled', q)
  }

  // 4b. What the trade is chosen on. A pick signal exists only for a bot that
  // buys our pick, and such a bot never buys the side our number has losing.
  const pick = bot.entry.basis === 'pick'
  if (signal.pickOnly && !pick) return skip('pick_only')
  // Comeback runs (2026-12-12). A bot set to buy runs takes only the trailing
  // team's run plays, inside its deficit, at its chance of getting back
  // within 3, and with runPts set, only once that team is cutting the gap.
  const run = bot.entry.run
  if (signal.runOnly && !run) return skip('run_only')
  if (run) {
    if (!signal.runOnly) return skip('not_a_run')
    const down = signal.team?.lead == null ? null : -signal.team.lead
    if (down === null) return skip('run_unknown', 'the score is not known')
    if (down < run.minDown || down > run.maxDown) return skip('run_deficit', `down ${down}, buys down ${run.minDown} to ${run.maxDown}`)
    const cover = signal.comeback?.coverP
    if (cover == null) return skip('run_unknown', 'no comeback chance on this row')
    if (cover * 100 < run.minCoverPct) return skip('run_cover', `gets back within 3 ${Math.round(cover * 100)}% of the time, under ${run.minCoverPct}%`)
    if (run.runPts != null) {
      if (signal.runPts == null) return skip('run_not_on', 'not 2 minutes of score behind it yet')
      if (signal.runPts < run.runPts) return skip('run_not_on', `cut ${signal.runPts} points in the last 3 minutes, needs ${run.runPts}`)
    }
  }
  if (pick) {
    if (signal.ourP === null) return skip('no_reading')
    // Which team is our pick is the model's call: the honest chance may lower
    // the chance, never move the pick to the other team.
    if (!isOurPick({ ourP: signal.rawP ?? signal.ourP })) return skip('not_our_pick', `${(signal.ourP * 100).toFixed(1)}% to pay out`)
  }

  // 5b. The chance the contract pays out, against the minimum for this point
  // of the game. It needs only our number, so no book is read for a play
  // that could never pass.
  const need = minChanceFor(signal, bot)
  if (need > 0) {
    if (signal.ourP === null) return skip('no_reading')
    if (signal.ourP * 100 < need) return skip('min_chance', `${(signal.ourP * 100).toFixed(1)}% < ${need}%`)
  }

  // 5c. Where the game stands, for plays that back a team (2026-11-17): only
  // the team the market prices to win, and never a team further behind than
  // the user allows in this quarter. A rule that is on and cannot be read
  // refuses the play rather than guessing.
  if (isTeamPlay(signal)) {
    if (bot.entry.favoritesOnly) {
      const p = teamWinP(signal)
      if (p === null) return skip('favorite_unknown')
      if (p < 0.5) return skip('not_favorite', `${(p * 100).toFixed(0)}% to win`)
    }
    // The score limit reads NBA only, the one feed that carries the score; an
    // NBA play whose score is missing is refused, other sports are not held
    // to a score they never publish.
    const most = signal.sport === 'NBA' ? maxTrailingFor(signal, bot) : null
    if (most !== null) {
      const lead = signal.team?.lead ?? null
      if (lead === null) return skip('score_unknown')
      if (-lead > most) return skip('trailing', `down ${-lead}, most allowed ${most}`)
    }
  }

  // 6. Position and pace limits.
  // An add (guards.add, 2026-12-13) is held to its own rules in place of the
  // two guards below: its quarters and one a game here, its price and edge at
  // the price paid in evaluate().
  const add = bot.guards.add
  if (add && isAdd(signal, bot, ctx)) {
    const q = quarterOf(signal)
    if (!q || q === 'OT' || !add.quarters.includes(q)) return skip('add_quarter', `${q ?? 'quarter unknown'}, adds only in ${add.quarters.join(', ')}`)
    if ((ctx.addsToday ?? 0) > 0) return skip('add_done', 'one add a game, already made today or bought in this same look')
  } else {
    // A market is the contract, on either side, whichever row priced it: a
    // board row and a hot play on one ticker are one position.
    if (bot.guards.onePositionPerMarket) {
      const held = ctx.openMarketKeys.has(signal.key) ? signal.key : signal.quotes.find((q) => ctx.openMarketKeys.has(q.contract))?.contract
      if (held) return skip('position_open', held)
    }
    if (bot.guards.oneEntryPerGame && (ctx.gameEntriesToday ?? 0) > 0) return skip('game_entered', `${ctx.gameEntriesToday} entry today`)
  }
  if (bot.guards.noOpposingBets) {
    for (const q of signal.quotes) {
      const against = opposedBy({ contract: q.contract, side: q.side }, ctx.gamePositions)
      if (against) return skip('opposes_position', `holds ${against.side.toUpperCase()} ${against.contract}`)
    }
  }
  // The pace and loss stops guard money, so they hold live bots only. A paper
  // bot is a test, and a test that stops at 40 trades measures nothing after
  // them (2026-11-20: the props test ran out at 7:46 PM).
  if (!live) return null
  if (ctx.botTradesToday >= bot.guards.maxTradesPerDay) return skip('max_trades_today')
  if (ctx.botDailyPnlUsd <= -bot.guards.maxDailyDrawdownUsd) return skip('bot_drawdown', ctx.botDailyPnlUsd.toFixed(2))
  if (ctx.accountDailyPnlUsd <= -account.accountDailyDrawdownUsd) {
    return skip('account_drawdown', ctx.accountDailyPnlUsd.toFixed(2))
  }
  return null
}

export { quarterOf }

// The most points behind a backed team may be at this point of a live game,
// or null for no limit. Pregame plays have no score to read. Overtime uses
// Q4's.
export function maxTrailingFor(signal: Pick<Signal, 'phase' | 'clock'>, bot: BotSettings): number | null {
  if (signal.phase !== 'live') return null
  const q = quarterOf(signal)
  const m = bot.entry.maxTrailing
  return q === 'OT' ? m.Q4 : q ? m[q] : null
}

export function minChanceFor(signal: Pick<Signal, 'phase' | 'clock'>, bot: BotSettings): number {
  const m = bot.entry.minChancePct
  if (signal.phase === 'pregame') return m.pregame
  const q = quarterOf(signal)
  return q === 'OT' ? m.Q4 : q ? m[q] : 0
}

// An add (guards.add): an in game play on a contract and side this bot already
// holds on the game. Anything else on the game is a new entry, held to the
// bot's one position and one entry guards as before.
export function isAdd(signal: Pick<Signal, 'phase' | 'quotes'>, bot: BotSettings, ctx: Pick<GateContext, 'gamePositions'>): boolean {
  if (!bot.guards.add || signal.phase !== 'live') return false
  return signal.quotes.some((q) => ctx.gamePositions.some((p) => p.contract === q.contract && p.side === q.side))
}

export const Q1_BIG_GAP_PP = 8
export function evaluate(signal: Signal, bot: BotSettings, account: AccountSettings, ctx: GateContext): Decision {
  const audit: string[] = []
  const live = bot.mode === 'live'
  const pre = preGates(signal, bot, account, ctx)
  if (pre) return pre
  const side = resolveSide(signal)!

  // 7. A null edge is no reading, never zero (agent guide, rule 1). Read
  // after the live requote, so it is the edge at the price that can be paid.
  // A bot buying our pick does not use the edge, only our number.
  const pick = bot.entry.basis === 'pick'
  if (signal.ourP === null || (!pick && signal.edgePp === null)) return skip('no_reading')
  // The honest chance (shared/honest.ts): every gate below reads it, and the
  // record says what lowered it.
  if (signal.rawP != null && signal.rawP !== signal.ourP) {
    audit.push(`honest chance ${(signal.ourP * 100).toFixed(1)}%, ours ${(signal.rawP * 100).toFixed(1)}%: ${(signal.honestNotes ?? []).join('; ')}`)
  }
  // Signed: a negative edge means the market already prices it above ours.
  // A bot that bids below the ask looks for a price with the edge rather
  // than refusing the ask, so the route below decides for it.
  const bids = bot.entry.orderType === 'bid'
  if (!pick && !bids && signal.edgePp! < bot.entry.minEdgePp) {
    return skip('min_edge', `${signal.edgePp!.toFixed(2)}pp < ${bot.entry.minEdgePp}pp`)
  }
  if (pick) {
    audit.push(bot.entry.pickGapPp === null
      ? `basis our pick at ${(signal.ourP * 100).toFixed(1)}%, edge ${signal.edgePp === null ? 'unknown' : `${signal.edgePp.toFixed(1)}pp`} not used`
      : `basis our pick at ${(signal.ourP * 100).toFixed(1)}%, priced at least ${bot.entry.pickGapPp}pp under it`)
  }

  // 8. Route. Best EV after each venue's own fee, among venues the bot allows,
  // the account enabled, and (when live) the user actually funded.
  const best = route(signal, side, bot, account, ctx, live)
  if ('gate' in best) return best
  const { quote } = best
  let { pCal, ev, bidC } = best
  // What the order pays: the ask now, or a bid below it that waits.
  let payC = bidC ?? Math.round(quote.ask * 100)
  // Too good to be true: our honest chance this far above what the order pays
  // means the market most likely knows something the feed does not.
  const gap = signal.ourP * 100 - payC
  if (bot.entry.maxEdgePp !== null && gap > bot.entry.maxEdgePp) {
    return skip('max_edge', `our ${(signal.ourP * 100).toFixed(1)}% is ${gap.toFixed(1)} points above ${payC}c, over ${bot.entry.maxEdgePp}`)
  }
  // The first quarter's big gaps, on every bot (2026-12-12). Over 19
  // days of in game NBA, a Q1 side entry 8+ points over the market lost 10.8c a
  // contract (Q1 spreads 8+: -12.8c, 12+: -22c): early, our number is furthest
  // off exactly where it looks surest.
  if (signal.sport === 'NBA' && signal.phase === 'live' && signal.lane !== 'PROP' && signal.lane !== 'COMBO' && quarterOf(signal) === 'Q1' && gap >= Q1_BIG_GAP_PP) {
    return skip('q1_big_gap', `Q1, our ${(signal.ourP * 100).toFixed(1)}% is ${gap.toFixed(1)} points above ${payC}c; in Q1 a gap of ${Q1_BIG_GAP_PP}+ has lost`)
  }
  // An add's own price and edge (guards.add), at the price the order pays.
  const add = bot.guards.add && isAdd(signal, bot, ctx) ? bot.guards.add : null
  if (add) {
    if (payC > add.maxPriceC) return skip('add_price', `${payC}c, adds only at ${add.maxPriceC}c or less`)
    if (gap < add.minEdgePp) return skip('add_edge', `our ${(signal.ourP * 100).toFixed(1)}% is ${gap.toFixed(1)} points above ${payC}c, adds need ${add.minEdgePp}`)
    audit.push(`add to the ${side.toUpperCase()} this bot holds on the game: ${payC}c, ${gap.toFixed(1)} points under our number, at most $${add.maxUsd}`)
  }
  // Prop unders inside their own edge band (2026-11-24), at the price paid.
  const unders = bot.entry.underEdgePp
  if (unders && signal.lane === 'PROP' && signal.prop && !signal.prop.over && (gap < unders[0] || gap > unders[1])) {
    return skip('under_edge', `under at ${gap.toFixed(1)} points over ${payC}c, unders only ${unders[0]} to ${unders[1]}`)
  }
  // Bid first, then take (orderType 'join'). The ask passed every check
  // above; the bid sits under it and only ever pays less.
  let restS = bot.entry.bidRestS
  let join: { askC: number } | undefined
  if (bot.entry.orderType === 'join' && bidC === undefined && quote.venue === 'kalshi') {
    const plan = joinPlan(signal, Math.round(quote.ask * 100), bot, ctx)
    if ('c' in plan) {
      join = { askC: Math.round(quote.ask * 100) }
      bidC = payC = plan.c
      pCal = plan.pCal
      ev = plan.ev
      restS = plan.restS
      audit.push(`route kalshi ask ${join.askC}c passes; bid ${plan.c}c first, ${bot.entry.joinC}c under, and wait up to ${restS}s before taking the ask, ev ${ev.toFixed(2)}c with the resting fee`)
    } else {
      audit.push(plan.why)
    }
  }
  if (!join) audit.push(bidC !== undefined
    ? `route ${quote.venue} ask ${(quote.ask * 100).toFixed(0)}c is above the play's value; bid ${bidC}c and wait up to ${bot.entry.bidRestS}s, ev ${ev.toFixed(2)}c with the resting fee`
    : `route ${quote.venue} ask ${(quote.ask * 100).toFixed(0)}c age ${quote.priceAgeS}s ev ${ev.toFixed(2)}c`)
  // The other venues it was weighed against, when there were any.
  if ((best.compared?.length ?? 0) > 1) audit.push(`compared ${best.compared!.join('; ')}`)

  // 9. Size. Kelly against a real bankroll, then the rails, then the band;
  // or flat, the largest trade amount every time.
  const venue: VenueId = live ? quote.venue : 'paper'
  const state = ctx.venues[venue]
  const bankroll = bot.size.bankrollUsd > 0 ? bot.size.bankrollUsd : (state?.balanceUsd ?? 0)
  if (bankroll <= 0) return skip('no_bankroll', venue)
  let sizeUsd: number
  let wantUsd: number
  if (bot.size.sizing === 'flat') {
    sizeUsd = wantUsd = Math.min(bot.size.maxTradeUsd, bankroll)
    audit.push(`size flat $${sizeUsd.toFixed(2)}`)
  } else {
    // The API's own Kelly when it publishes one; otherwise binary Kelly on the
    // calibrated probability at the price we would pay: (p - c) / (1 - c).
    // On the honest chance (2026-11-21): a feed's own Kelly is its sizing on
    // its own number, so it is used only when the honest check left that
    // number alone. Kelly on the honest chance stakes a long shot little,
    // since it loses most of the time, and a trade with no honest edge nothing.
    const honestMoved = signal.rawP != null && signal.rawP !== signal.ourP
    const rawKelly = signal.kelly !== null && !honestMoved && bidC === undefined ? signal.kelly : (pCal - payC / 100) / (1 - payC / 100)
    const kelly = Math.max(0, Math.min(rawKelly * bot.size.kellyMultiplier, 1))
    if (kelly <= 0) return skip('kelly_zero', rawKelly.toFixed(4))
    sizeUsd = wantUsd = Math.min(kelly * bankroll, bot.size.maxTradeUsd)
    audit.push(`size kelly ${(rawKelly * 100).toFixed(1)}% of the bankroll on the honest chance, x${bot.size.kellyMultiplier}: $${(kelly * bankroll).toFixed(2)}${kelly * bankroll > bot.size.maxTradeUsd ? `, held to the $${bot.size.maxTradeUsd} largest trade` : ''}`)
    if (sizeUsd > 0 && sizeUsd < bot.size.minTradeUsd) sizeUsd = Math.min(bot.size.minTradeUsd, bot.size.maxTradeUsd)
  }
  if (add && sizeUsd > add.maxUsd) { audit.push(`size held to the $${add.maxUsd} an add may cost`); sizeUsd = add.maxUsd }
  if (state?.balanceUsd !== null && state?.balanceUsd !== undefined) sizeUsd = Math.min(sizeUsd, state.balanceUsd)
  if (live && venue === 'novig') {
    const room = account.novigMaxOpenUsd - (ctx.novigOpenUsd ?? 0)
    if (sizeUsd > room) { audit.push(`size held to the $${room.toFixed(2)} left under the $${account.novigMaxOpenUsd} Novig cap`); sizeUsd = room }
  }
  if (Math.abs(sizeUsd - wantUsd) > 0.005) audit.push(`size band: ${bot.size.sizing} $${wantUsd.toFixed(2)} -> $${sizeUsd.toFixed(2)}`)

  const limitPriceC = payC
  const contracts = Math.min(Math.floor((sizeUsd * 100) / limitPriceC), bot.size.maxContracts)
  if (contracts < 1) return skip('size_too_small', `$${sizeUsd.toFixed(2)} at ${limitPriceC}c`)
  const costUsd = (contracts * limitPriceC) / 100

  // 10. Exposure caps, per game and per account. Fail closed on the cap.
  const equity = state?.equityUsd ?? bankroll
  const gameCap = Math.max(5, bot.size.maxGameEquityPct * equity)
  if (ctx.gameExposureUsd + costUsd > gameCap) {
    return skip('game_cap', `$${ctx.gameExposureUsd.toFixed(2)} + $${costUsd.toFixed(2)} > $${gameCap.toFixed(2)}`)
  }
  if (live && ctx.accountOpenExposureUsd + costUsd > account.accountMaxOpenExposureUsd) {
    return skip('account_exposure', `$${(ctx.accountOpenExposureUsd + costUsd).toFixed(2)}`)
  }

  const day = tradingDay(ctx.now)
  return {
    kind: 'trade',
    venue,
    priceSource: quote.venue,
    contract: quote.contract,
    side,
    contracts,
    limitPriceC,
    costUsd,
    evCents: ev,
    pCalibrated: pCal,
    breakeven: breakevenProb(payC / 100, quote.venue),
    // A bid that expired unfilled leaves no position, so the next bid on the
    // same play is a new order with its own id.
    idempotencyKey: createHash('sha256').update(`${bot.id}|${signal.key}|${day}${ctx.entriesToday ? `|${ctx.entriesToday}` : ''}${ctx.cancelledToday ? `|r${ctx.cancelledToday}` : ''}${bidC !== undefined && ctx.attemptsToday ? `|b${ctx.attemptsToday}` : ''}`).digest('hex').slice(0, 32),
    autoCancelS: bidC !== undefined ? restS : bot.guards.autoCancelS,
    ...(bidC !== undefined ? { rest: true } : {}),
    ...(join ? { join } : {}),
    ...(add ? { add: true as const } : {}),
    audit
  }
}

function route(
  signal: Signal,
  side: ContractSide,
  bot: BotSettings,
  account: AccountSettings,
  ctx: GateContext,
  live: boolean
): Candidate | SkipDecision {
  // The venues follow the saved keys. A live bot with no key has nowhere to
  // send; a paper bot with no key prices off every public book.
  const allowed = botVenues(bot, ctx.keyed)
  if (live && allowed.length === 0) return skip('no_venue', 'no Kalshi or Polymarket key is saved; add one on the Keys screen')
  const reasons: string[] = []
  const passed: string[] = []
  let best: Candidate | null = null
  // The best bid below the ask, kept only when no ask passes.
  let bestBid: Candidate | null = null

  for (const q of signal.quotes) {
    if (q.venue === 'paper') continue
    // A paper bot prices off Kalshi, never Novig: Novig reports a result only
    // on a position the bots' subaccount holds, so a paper ticket priced there
    // could never settle (2026-12-02).
    if (!live && q.venue === 'novig') { reasons.push('novig:paper prices off Kalshi'); continue }
    if (allowed.length > 0 && !allowed.includes(q.venue)) { reasons.push(`${q.venue}:no key`); continue }
    if (q.side !== side) { reasons.push(`${q.venue}:side_conflict`); continue }
    if (live) {
      const bal = ctx.venues[q.venue]?.balanceUsd
      // Decision 11: skip unfunded venues up front rather than discovering it
      // at order time.
      if (bal === null || bal === undefined || bal < bot.size.minTradeUsd) { reasons.push(`${q.venue}:unfunded`); continue }
      const hold = ctx.venues[q.venue]?.hold
      if (hold) { reasons.push(`${q.venue}:${hold}`); continue }
      // Novig's own cap: no room for the smallest trade means Kalshi is used.
      if (q.venue === 'novig' && (ctx.novigOpenUsd ?? 0) + bot.size.minTradeUsd > account.novigMaxOpenUsd) { reasons.push(`novig:cap $${account.novigMaxOpenUsd}`); continue }
    }
    if (q.ask === null) { reasons.push(`${q.venue}:no_ask`); continue }
    if (q.priceAgeS === null || q.priceAgeS > bot.entry.maxPriceAgeS) { reasons.push(`${q.venue}:stale`); continue }
    // The widest book: the ask less our side's bid. A bid that cannot be read
    // is refused, never assumed tight.
    if (bot.entry.maxSpreadC !== null) {
      if (q.bid === null || q.bid === undefined) { reasons.push(`${q.venue}:no bid`); continue }
      const widthC = Math.round((q.ask - q.bid) * 100)
      if (widthC > bot.entry.maxSpreadC) { reasons.push(`${q.venue}:book ${widthC}c wide`); continue }
    }
    const askC = q.ask * 100
    const [lo, hi] = bot.entry.priceBandC
    // Overpriced: a bot that bids looks for a price below the ask that has
    // the edge, on Kalshi, where an order can rest (2026-11-21).
    const tryBid = (why: string): void => {
      reasons.push(why)
      if (bot.entry.orderType !== 'bid' || q.venue !== 'kalshi') return
      const b = bidPrice(signal.ourP!, askC, bot)
      if (b && (!bestBid || b.ev > bestBid.ev)) bestBid = { quote: { ...q, ask: askC / 100 }, pCal: b.pCal, ev: b.ev, bidC: b.c }
    }
    if (askC < lo) { reasons.push(`${q.venue}:band ${askC.toFixed(0)}c`); continue }
    if (askC > hi) { tryBid(`${q.venue}:band ${askC.toFixed(0)}c`); continue }
    // The minimum edge holds on the venue that would be traded, not only on
    // the best price anywhere. A bot buying our pick uses neither minimum;
    // its EV is still worked out, for the record and to pick the venue.
    const pick = bot.entry.basis === 'pick'
    const edgePp = (signal.ourP! - q.ask) * 100
    if (!pick && edgePp < bot.entry.minEdgePp) { tryBid(`${q.venue}:edge ${edgePp.toFixed(1)}pp`); continue }
    // A pick bot may still ask for our chance to sit some points above the price.
    if (pick && bot.entry.pickGapPp !== null && edgePp < bot.entry.pickGapPp) { tryBid(`${q.venue}:gap ${edgePp.toFixed(1)}pp under ${bot.entry.pickGapPp}pp`); continue }

    // The measured overconfidence haircut, then net EV after this venue's fee.
    const pCal = q.ask + (signal.ourP! - q.ask) * bot.entry.edgeHaircut
    const ev = evCents(pCal, q.ask, q.venue, q.feeRate)
    if (!pick && ev < bot.entry.minEvCents) { tryBid(`${q.venue}:ev ${ev.toFixed(2)}c`); continue }
    passed.push(`${q.venue} ${askC.toFixed(1)}c ev ${ev.toFixed(2)}c`)
    if (!best || ev > best.ev) best = { quote: { ...q, ask: q.ask }, pCal, ev }
  }

  const won: Candidate | null = best ?? bestBid
  return won ? { ...won, compared: [...passed, ...reasons] } : skip('no_venue', reasons.join(', ') || 'no quotes')
}

// The highest price below the ask, inside the band, where a resting buy still
// clears the bot's minimum edge (or a pick bot's gap) and, after the haircut
// and Kalshi's resting fee, its minimum EV. Null when no price does.
// The bid a bot that bids first sends under an ask that passed, or why it
// takes the ask now: its bid on this play has already had its wait today, the
// start is too close for a wait, or there is no price under the ask.
export function joinPlan(signal: Signal, askC: number, bot: BotSettings, ctx: GateContext): { c: number; pCal: number; ev: number; restS: number } | { why: string } {
  if ((ctx.restedToday ?? 0) > 0) return { why: `route kalshi ask ${askC}c; the bid under it already waited on this play today, so taking the ask` }
  let restS = bot.entry.bidRestS
  // A pregame bid never rests into the game: the first basket moves the price.
  if (signal.phase === 'pregame' && signal.startsAt != null) restS = Math.min(restS, Math.floor((signal.startsAt - ctx.now) / 1000))
  if (restS < 30) return { why: `route kalshi ask ${askC}c; too close to the start to wait on a bid, so taking the ask` }
  const c = askC - bot.entry.joinC
  if (c < 1) return { why: `route kalshi ask ${askC}c; no price under it, so taking the ask` }
  const p = c / 100
  const pCal = p + (signal.ourP! - p) * bot.entry.edgeHaircut
  return { c, pCal, ev: (pCal - p - kalshiFee(p, 1, false)) * 100, restS }
}

export function bidPrice(chance: number, askC: number, bot: BotSettings): { c: number; pCal: number; ev: number } | null {
  const pick = bot.entry.basis === 'pick'
  const need = pick ? (bot.entry.pickGapPp ?? 0) : bot.entry.minEdgePp
  const [lo, hi] = bot.entry.priceBandC
  let c = Math.min(Math.floor(chance * 100 - need + 1e-9), Math.ceil(askC) - 1, hi)
  for (; c >= Math.max(1, lo); c--) {
    const p = c / 100
    const pCal = p + (chance - p) * bot.entry.edgeHaircut
    const ev = (pCal - p - kalshiFee(p, 1, false)) * 100
    if (pick || ev >= bot.entry.minEvCents) return { c, pCal, ev }
  }
  return null
}
