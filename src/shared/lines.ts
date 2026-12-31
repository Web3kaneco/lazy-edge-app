// The line tracker's reading of Lazy Edge's props (2026-12-10: "need
// to build an outside system to understand and track this better ... it's
// precise and we are not precise yet"). Every Kalshi rung for every player,
// before the game: Lazy Edge's chance of the over at that rung, Kalshi's price,
// and the crowd asking for it. scripts/lines.cjs grades them after the games:
// at which rungs, gap sizes and stats Lazy Edge beats Kalshi, and where Kalshi
// is right.

export interface LineRow {
  at: number
  sport: 'NFL' | 'NBA'
  game: string
  startsAt: number | null
  player: string
  stat: string
  line: number
  ticker: string
  // Lazy Edge's chance of the over at this rung, and how it was made.
  le: number | null
  src: string | null
  median: number | null
  // Kalshi's YES book, cents.
  bidC: number | null
  askC: number | null
  // Different requesters asking for a combo with the over, the under, and
  // anything on the game, today so far.
  crowdYes: number
  crowdNo: number
  gamePeople: number
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

// A ladder as sorted [line, chance of the over] points, whatever shape it
// comes in: a map of line to chance, a list of pairs, or a list of objects.
export function ladderPoints(ladder: unknown): [number, number][] {
  const pts: [number, number][] = []
  if (Array.isArray(ladder)) {
    for (const x of ladder) {
      const line = Array.isArray(x) ? num(x[0]) : num((x as any)?.line ?? (x as any)?.rung ?? (x as any)?.floor)
      const p = Array.isArray(x) ? num(x[1]) : num((x as any)?.p_over ?? (x as any)?.p ?? (x as any)?.our_p_over ?? (x as any)?.prob)
      if (line !== null && p !== null && p >= 0 && p <= 1) pts.push([line, p])
    }
  } else if (ladder && typeof ladder === 'object') {
    for (const [k, v] of Object.entries(ladder as Record<string, unknown>)) {
      const line = num(k), p = num(v)
      if (line !== null && p !== null && p >= 0 && p <= 1) pts.push([line, p])
    }
  }
  return pts.sort((a, b) => a[0] - b[0])
}

// The chance of the over at a line: exact where the ladder has it, straight
// between the two points around it, never past either end. A ladder kept on
// whole numbers reads 250 for Kalshi's "250+" (over 249.5) as the same rung.
export function ladderAt(pts: [number, number][], line: number): number | null {
  if (!pts.length) return null
  for (const [l, p] of pts) if (Math.abs(l - line) < 1e-9 || Math.abs(l - (line + 0.5)) < 1e-9) return p
  for (let i = 1; i < pts.length; i++) {
    const [l0, p0] = pts[i - 1]!, [l1, p1] = pts[i]!
    if (line > l0 && line < l1) return p0 + ((p1 - p0) * (line - l0)) / (l1 - l0)
  }
  return null
}

// One NFL props row from /v1/nfl/props, read loosely.
export interface NflPropRow { game: string; player: string; stat: string; median: number | null; pts: [number, number][]; line: number | null; atLine: number | null; src: string | null }
export function nflPropRows(body: unknown): NflPropRow[] {
  const b = body as any
  const list: any[] = Array.isArray(b) ? b : Array.isArray(b?.props) ? b.props : Array.isArray(b?.rows) ? b.rows : Array.isArray(b?.players) ? b.players : []
  const out: NflPropRow[] = []
  for (const r of list) {
    if (!r?.player || !r?.stat || !r?.game_id) continue
    out.push({
      game: String(r.game_id), player: String(r.player), stat: String(r.stat),
      median: num(r.projection_median) ?? num(r.median) ?? num(r.projection),
      pts: ladderPoints(r.p_over_ladder ?? r.ladder),
      line: num(r.line), atLine: num(r.our_p_over_line) ?? num(r.our_p_over),
      src: r.p_source ? String(r.p_source) : null
    })
  }
  return out
}

// Lazy Edge's chance of the over at a Kalshi rung for one prop row: its own
// number at its main line, otherwise the ladder.
export function leAtRung(row: NflPropRow, floor: number): number | null {
  if (row.line !== null && row.atLine !== null && Math.abs(row.line - floor) < 1e-9) return row.atLine
  return ladderAt(row.pts, floor)
}

// Every NBA prop line in /v1/nba/props for a game still to tip, with our chance
// of the over. Where the feed sends its whole ladder ({stat}_rungs) each rung
// is a line. Before the tip it sends none, only one line a stat with the
// simulation's chance ({stat}_sim_p_over) and Kalshi's market for it, and that
// is the line (2026-12-31: reading the ladder alone, the tracker had not
// written one NBA row). A line priced off another venue is left out, since the
// row's price is Kalshi's.
export interface NbaPropLine { game: string; startsAt: number | null; player: string; stat: string; line: number; ticker: string; le: number | null; src: string | null; median: number | null }
// The points line carries no prefix on the feed; the others do.
const NBA_LINE_STATS = [['pts', ''], ['reb', 'reb_'], ['ast', 'ast_'], ['3pm', '3pm_']] as const
export function nbaPropLines(body: unknown, now: number): NbaPropLine[] {
  const out: NbaPropLine[] = []
  const chance = (v: unknown): number | null => { const p = num(v); return p !== null && p >= 0 && p <= 1 ? p : null }
  for (const g of Array.isArray(body) ? body as any[] : []) {
    const tip = g?.tip_time ? Date.parse(String(g.tip_time)) : NaN
    if (!g?.game_id || g.is_pregame === false || (Number.isFinite(tip) && tip <= now)) continue
    for (const p of Array.isArray(g.players) ? g.players : []) {
      const player = String(p?.player_name ?? '').trim()
      if (!player || /\bOUT\b|INACTIVE/i.test(String(p.availability ?? ''))) continue
      for (const [stat, pre] of NBA_LINE_STATS) {
        const row = { game: String(g.game_id), startsAt: Number.isFinite(tip) ? tip : null, player, stat }
        const rungs = (Array.isArray(p[`${stat}_rungs`]) ? p[`${stat}_rungs`] as any[] : []).filter((r) => num(r?.line) !== null && typeof r?.ticker === 'string' && r.ticker.startsWith('KX'))
        if (rungs.length) {
          for (const r of rungs) out.push({ ...row, line: num(r.line)!, ticker: r.ticker, le: chance(r.p_over), src: p[`${stat}_chance_source`] ? String(p[`${stat}_chance_source`]) : 'sim_runs', median: num(p[`${stat}_projected_median`]) })
          continue
        }
        const line = num(p[`${pre}market_line`]), ticker = p[`${stat}_market_id`]
        if (line === null || typeof ticker !== 'string' || !ticker.startsWith('KX') || String(p[`${stat}_venue`] ?? '').toLowerCase() !== 'kalshi') continue
        out.push({ ...row, line, ticker, le: chance(p[`${stat}_sim_p_over`]), src: 'sim_main_line', median: num(p[`${stat}_sim_p50`]) })
      }
    }
  }
  return out
}
