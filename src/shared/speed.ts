// The speed lane (2026-12-08): how long a decided prop rung stays on offer
// after the box score shows it, and an optional lane that buys it.
//
// The first play: a player prop rung that is already decided. The feed says a
// player has 21 points while Kalshi still offers "20+" under a dollar. Every
// such crossing is recorded with when the play happened, when we saw it, and
// when Kalshi's price got there, so the scoreboard says whether we are ahead
// of the market or behind it. The fast lane buys a crossing only when Kalshi
// still offers it under the trader's price, and only with the trader's switch.
// Pure, so the screen, the main process and the tests read the same numbers.

export interface SpeedSettings {
  // Buy a decided rung at this price or less, in cents.
  maxPriceC: number
  // Dollars a play, and for the whole night.
  usdPerPlay: number
  maxNightUsd: number
  // Feed reads that must agree before a buy (2: the same value on two reads).
  confirmReads: number
  nfl: boolean
  nba: boolean
}
export const SPEED_DEFAULTS: SpeedSettings = { maxPriceC: 96, usdPerPlay: 5, maxNightUsd: 25, confirmReads: 2, nfl: true, nba: true }

export function readSpeedSettings(v: unknown): SpeedSettings {
  const x = (v ?? {}) as Partial<SpeedSettings>
  const n = (k: 'maxPriceC' | 'usdPerPlay' | 'maxNightUsd' | 'confirmReads', lo: number, hi: number): number => {
    const val = Number(x[k])
    return Number.isFinite(val) ? Math.min(hi, Math.max(lo, val)) : SPEED_DEFAULTS[k]
  }
  return {
    maxPriceC: n('maxPriceC', 50, 99), usdPerPlay: n('usdPerPlay', 1, 200), maxNightUsd: n('maxNightUsd', 1, 2000), confirmReads: Math.round(n('confirmReads', 1, 3)),
    nfl: x.nfl === undefined ? true : Boolean(x.nfl), nba: x.nba === undefined ? true : Boolean(x.nba)
  }
}

// One player's stat as the feed has it now, and his Kalshi rungs.
export interface StatRead {
  sport: 'NFL' | 'NBA'
  key: string
  player: string
  stat: string
  value: number
  // When the play behind this value happened, as the feed says, or null.
  sourceAt: number | null
  rungs: { ticker: string; threshold: number }[]
}

// Kalshi's rung "20" is 20 or more: the last part of the ticker.
export function rungThreshold(ticker: string): number | null {
  const n = Number(ticker.split('-').pop())
  return Number.isFinite(n) && n > 0 ? n : null
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null)
const time = (v: unknown): number | null => { const t = Date.parse(String(v ?? '')); return Number.isFinite(t) ? t : null }

// NBA (/v1/nba/props): points, rebounds and assists in play, each with its
// main Kalshi ticker; the player's other rungs share its prefix.
export function nbaReads(body: unknown, rungsWithPrefix: (prefix: string) => string[]): StatRead[] {
  const rows = (Array.isArray(body) ? body : []).flatMap((g: any) => (Array.isArray(g?.players) ? g.players : [g]))
  const out: StatRead[] = []
  const stats = [['pts', 'current_points', 'points'], ['reb', 'current_rebounds', 'rebounds'], ['ast', 'current_assists', 'assists'], ['3pm', 'current_threes', 'threes']] as const
  for (const r of rows as any[]) {
    if (!r?.in_game && !r?.live) continue
    for (const [p, cur, words] of stats) {
      const value = num(r?.[cur])
      const main = String(r?.[`${p}_market_id`] ?? '')
      if (value === null || !/^KXNBA/.test(main)) continue
      const prefix = main.slice(0, main.lastIndexOf('-') + 1)
      const listed = Array.isArray(r?.[`${p}_rungs`]) ? r[`${p}_rungs`].map((x: any) => String(x?.ticker ?? '')).filter(Boolean) : []
      const tickers = [...new Set([main, ...listed, ...rungsWithPrefix(prefix)])]
      const rungs = tickers.flatMap((t) => { const th = rungThreshold(t); return th === null ? [] : [{ ticker: t, threshold: th }] })
      out.push({ sport: 'NBA', key: prefix, player: String(r.player_name ?? ''), stat: words, value, sourceAt: time(r?.[`${p}_live_at`]) ?? time(r?.updated_at) ?? time(r?.priced_at), rungs })
    }
  }
  return out
}

// NFL (/v1/nfl/live-props): per player and stat, `current_value` and the live
// Kalshi `ladder`. The ladder's own field names are read loosely until a live
// sample confirms them.
export function nflReads(body: unknown, rungsWithPrefix: (prefix: string) => string[]): StatRead[] {
  const b = body as any
  const list: any[] = Array.isArray(b) ? b : Array.isArray(b?.props) ? b.props : Array.isArray(b?.rows) ? b.rows
    : Array.isArray(b?.games) ? b.games.flatMap((g: any) => (Array.isArray(g?.props) ? g.props.map((p: any) => ({ ...p, game_id: p.game_id ?? g.game_id })) : [])) : []
  const out: StatRead[] = []
  for (const r of list) {
    const value = num(r?.current_value)
    if (value === null) continue
    const ladder: any[] = Array.isArray(r?.ladder) ? r.ladder : []
    const tickers = ladder.map((l) => String(l?.ticker ?? l?.market_ticker ?? l?.market_id ?? '')).filter((t) => /^KXNFL/.test(t))
    if (!tickers.length) continue
    const first = tickers[0]!
    const prefix = first.slice(0, first.lastIndexOf('-') + 1)
    const all = [...new Set([...tickers, ...rungsWithPrefix(prefix)])]
    const rungs = all.flatMap((t) => { const th = rungThreshold(t); return th === null ? [] : [{ ticker: t, threshold: th }] })
    out.push({ sport: 'NFL', key: prefix, player: String(r?.player ?? r?.player_name ?? ''), stat: String(r?.stat ?? ''), value, sourceAt: time(r?.play_time) ?? time(r?.as_of) ?? time(r?.book_ts) ?? time(b?.as_of), rungs })
  }
  return out
}

// The rungs a new read crossed since the last one: last value under the
// threshold, this value at or over it. A player first seen already past a
// rung is not a crossing: we did not see it happen.
export interface Crossing { read: StatRead; ticker: string; threshold: number; from: number }
export function crossings(last: Map<string, number>, reads: StatRead[]): Crossing[] {
  const out: Crossing[] = []
  for (const r of reads) {
    const k = `${r.key}|${r.stat}`
    const before = last.get(k)
    if (before !== undefined && r.value > before) {
      for (const g of r.rungs) if (before < g.threshold && r.value >= g.threshold) out.push({ read: r, ticker: g.ticker, threshold: g.threshold, from: before })
    }
  }
  return out
}

// One crossing, as the tracker writes it.
export interface SpeedEvent {
  sport: 'NFL' | 'NBA'
  ticker: string
  player: string
  stat: string
  threshold: number
  value: number
  sourceAt: number | null
  seenAt: number
  // Kalshi's YES ask and size the moment we saw it, and when Kalshi's price
  // first showed it decided (ask 97c or more, or bid 95c or more).
  askAtSeen: number | null
  sizeAtSeen: number | null
  kalshiAt: number | null
  // Seconds Kalshi got there after we saw it (positive: we were first).
  leadS: number | null
  // What the fast lane did: off, skipped and why, or bought.
  lane: string
  // Whether a Lazy Edge score update set off the read that saw it, and when
  // that score came in (2026-12-08); missing on earlier records.
  via?: 'score' | 'poll'
  scoreAt?: number | null
}

export const DECIDED_ASK_C = 97
export const DECIDED_BID_C = 95

// When the history first shows the rung decided, or null.
export function kalshiDecidedAt(hist: { bidC: number | null; askC: number | null; at: number }[], after: number): number | null {
  const hit = hist.find((h) => h.at >= after && ((h.askC !== null && h.askC >= DECIDED_ASK_C) || (h.bidC !== null && h.bidC >= DECIDED_BID_C)))
  return hit ? hit.at : null
}

export interface SpeedRow { sport: string; stat: string; n: number; ahead: number; medianLeadS: number | null; medianCentsLeft: number | null; boughtN: number }
const median = (xs: number[]): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]! }

// The scoreboard: for each sport and stat, how often Kalshi was still behind
// when we saw a crossing, by how long, and how many cents were left.
export function scoreboard(events: SpeedEvent[]): SpeedRow[] {
  const groups = new Map<string, SpeedEvent[]>()
  for (const e of events) { const k = `${e.sport}|${e.stat}`; groups.set(k, [...(groups.get(k) ?? []), e]) }
  return [...groups.entries()].map(([k, xs]) => {
    const [sport, stat] = k.split('|') as [string, string]
    const ahead = xs.filter((e) => e.askAtSeen !== null && e.askAtSeen < DECIDED_ASK_C)
    return {
      sport, stat, n: xs.length, ahead: ahead.length,
      medianLeadS: median(xs.flatMap((e) => (e.leadS === null ? [] : [e.leadS]))),
      medianCentsLeft: median(ahead.map((e) => 100 - e.askAtSeen!)),
      boughtN: xs.filter((e) => e.lane.startsWith('bought')).length
    }
  }).sort((a, b) => b.n - a.n)
}

export interface SpeedState {
  tracking: boolean
  laneOn: boolean
  settings: SpeedSettings
  // `notice` is a drop Kalshi caused that the app already got past; `threaded`
  // is whether the socket is read on a thread of its own.
  stream: { connected: boolean; lastMessageAt: number | null; problem: string | null; notice?: string | null; threaded?: boolean }
  // Lazy Edge's NBA score stream, which wakes the tracker on each basket.
  scores?: { connected: boolean; lastScoreAt: number | null; problem: string | null }
  feedProblem: string | null
  lastReadAt: number | null
  nightUsd: number
  events: SpeedEvent[]
  board: SpeedRow[]
}
