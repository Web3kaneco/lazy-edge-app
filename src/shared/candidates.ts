// The candidate log (2026-12-21, to the backtests team's spec): every NBA market a bot
// weighed, bought or not, with the book as the bot saw it, so the API's number
// can be graded only at prices a user could have paid. One row per bot,
// ticker and side each time the look changes in a way that matters (see
// fingerprint below). Column names are the team's, so a file joins to
// their served rows with no mapping. No order ids, stakes or account figures.
import type { Signal } from './signal'

export const CANDIDATE_COLUMNS = [
  'logged_at_utc', 'espn_game_id', 'kalshi_ticker', 'market', 'player', 'athlete_id', 'stat', 'line', 'side', 'contract_side',
  'quarter', 'clock', 'home_score', 'away_score', 'player_count', 'api_chance', 'api_row_time_utc', 'live_model', 'c2_build',
  'chance_source', 'api_chance_source', 'api_mid', 'best_bid_c', 'best_bid_size', 'best_ask_c', 'best_ask_size', 'book_time_utc',
  'bot', 'paper_or_real', 'decision', 'contracts', 'price_paid_c',
  // Added 12-21 (the team's addendum): c2's two halves of a prop chance, and
  // the minutes he has played. Last, so older files still read in order.
  'minutes_played', 'rest_min_proj', 'rate_per_min_proj'
] as const
export type CandidateRow = Record<(typeof CANDIDATE_COLUMNS)[number], string | number | null>

// What the bot saw of the book on its side, in cents and contracts.
export interface SeenBook { bidC: number | null; bidSize: number | null; askC: number | null; askSize: number | null; at: number }

const MARKET: Partial<Record<Signal['lane'], string>> = { PROP: 'prop', MONEYLINE: 'moneyline', SPREAD: 'spread', TOTAL: 'total' }
const STAT: Record<string, string> = { pts: 'points', reb: 'rebounds', ast: 'assists', '3pm': 'threes' }
const iso = (ms: number | null | undefined): string | null => (ms == null || !Number.isFinite(ms) ? null : new Date(ms).toISOString())
const r4 = (p: number | null | undefined): number | null => (p == null || !Number.isFinite(p) ? null : Math.round(p * 10000) / 10000)

// Time left in the quarter, "4:12", from game seconds left; blank in overtime
// or where the feed gave no clock.
export function quarterClock(clock: Signal['clock']): string | null {
  if (!clock || clock.overtime || clock.period == null || clock.secondsRemaining == null || clock.period > 4) return null
  const left = clock.secondsRemaining - (4 - clock.period) * 720
  if (left < 0 || left > 720) return null
  return `${Math.floor(left / 60)}:${String(Math.round(left % 60)).padStart(2, '0')}`
}

function quarterOf(s: Signal): string | null {
  if (s.phase === 'pregame') return null
  const p = s.clock?.period
  if (p == null) return null
  return s.clock?.overtime || p > 4 ? 'OT' : `Q${p}`
}

// One row, or null for a market the log does not cover (not NBA, a combo).
export function candidateRow(o: {
  at: number; signal: Signal; bot: { name: string; mode: string }; decision: string; book: SeenBook | null; contracts?: number | null; paidC?: number | null
}): CandidateRow | null {
  const s = o.signal
  const market = MARKET[s.lane]
  if (s.sport !== 'NBA' || !market) return null
  const q = s.quotes.find((x) => x.venue === 'kalshi') ?? s.quotes[0]
  const p = s.prop
  const estimated = p?.estFrom != null && !p.exactRung
  const live = s.phase === 'live'
  return {
    logged_at_utc: iso(o.at),
    espn_game_id: s.gameId,
    kalshi_ticker: q?.venue === 'kalshi' ? q.contract : null,
    market,
    player: p?.player ?? null,
    athlete_id: p?.athleteId ?? null,
    stat: p?.stat ? STAT[p.stat] ?? p.stat : null,
    line: p?.line ?? null,
    side: p ? (p.over ? 'over' : 'under') : q?.side ?? null,
    contract_side: q?.side ?? null,
    quarter: quarterOf(s),
    clock: live ? quarterClock(s.clock) : null,
    home_score: live ? s.score?.home ?? null : null,
    away_score: live ? s.score?.away ?? null : null,
    player_count: live ? p?.soFar ?? null : null,
    // The API's chance as served; on a rung the bot estimated, the estimate,
    // marked so in chance_source.
    api_chance: r4(estimated ? s.ourP : s.rawP ?? s.ourP),
    api_row_time_utc: iso(p?.pricedAt ?? p?.statsAt ?? null),
    live_model: p?.liveModel ?? null,
    c2_build: p?.build ?? null,
    chance_source: estimated ? 'estimated' : live ? p?.liveModel?.toLowerCase() ?? null : 'pregame',
    api_chance_source: p?.chanceSource ?? null,
    api_mid: r4(s.marketP),
    best_bid_c: o.book?.bidC ?? null,
    best_bid_size: o.book?.bidSize ?? null,
    best_ask_c: o.book?.askC ?? null,
    best_ask_size: o.book?.askSize ?? null,
    book_time_utc: o.book ? iso(o.book.at) : null,
    bot: o.bot.name,
    paper_or_real: o.bot.mode === 'live' ? 'real' : 'paper',
    decision: o.decision,
    contracts: o.contracts ?? null,
    price_paid_c: o.paidC ?? null,
    minutes_played: live ? p?.minutes ?? null : null,
    rest_min_proj: live ? p?.restMin ?? null : null,
    rate_per_min_proj: live ? p?.ratePerMin ?? null : null
  }
}

// Whether two looks differ enough to write a new row (2026-12-24). Counting
// every field filled even a million rows by 9:04 PM ET on 12-23: each basket
// moved the score, the sizes and the minutes on every rung of the game, for
// every bot. A row is still written whole; these only decide when.
// * A refusal that comes from the bot's own settings (wrong quarter, side or
//   player) is written once a quarter: nothing about the price changes it.
// * Where the chance sits above the ask, a new row on any cent of the ask or
//   point of the chance: these are the looks the edge is graded on.
// * Where it does not, a new row only when the edge crosses 5 points.
// Replayed on 12-23 that writes a quarter as many rows (228,000 for 1,000,000).
const SETTING_REFUSALS = new Set(['quarter_not_enabled', 'prop_side_off', 'pregame_wait', 'prop_not_top'])
export function fingerprint(r: CandidateRow): string {
  const decision = String(r.decision ?? '')
  if (SETTING_REFUSALS.has(decision)) return `${decision}|${r.quarter ?? ''}`
  const head = [decision, r.quarter, r.contracts, r.price_paid_c, r.chance_source].map((v) => v ?? '').join('|')
  const chance = typeof r.api_chance === 'number' ? r.api_chance * 100 : null
  const ask = typeof r.best_ask_c === 'number' ? r.best_ask_c : null
  if (chance === null || ask === null) return `${head}|${ask ?? ''}|${chance === null ? '' : Math.round(chance)}`
  const edge = chance - ask
  return edge > 0 ? `${head}|${ask}|${Math.round(chance)}` : `${head}|noedge|${Math.floor(edge / 5)}`
}
export const candidateKey = (botName: string, r: CandidateRow): string => `${botName}|${r.kalshi_ticker ?? r.espn_game_id}|${r.market}|${r.contract_side ?? ''}|${r.line ?? ''}`

// Text from the feed that a spreadsheet would read as a formula (=, +, -, @,
// a tab or a return first) is opened with a quote mark; numbers stay numbers.
const cell = (v: unknown): string => {
  if (v == null) return ''
  const t = typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v)
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
}
export function candidatesCsv(rows: readonly CandidateRow[]): string {
  return `${CANDIDATE_COLUMNS.join(',')}\n${rows.map((r) => CANDIDATE_COLUMNS.map((c) => cell(r[c])).join(',')).join('\n')}${rows.length ? '\n' : ''}`
}
