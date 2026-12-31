// The combo picker (2026-12-03): pregame player prop parlays the app
// builds from the API's feeds for the trader to price and pick by hand. Not a
// bot: nothing here buys on its own. Pure, so the screen, the main process and
// the tests read the same rules.
//
// Legs come from the feeds' own Kalshi markets: the NFL game boards name each
// prop rung's ticker, and /v1/nba/props names each player's points, rebounds
// and assists market. A parlay starts at two legs; Add a leg appends the next
// best leg that fits.
//
// Our chance that every leg hits:
//   - legs on different games are multiplied, which is honest because one
//     game barely moves another;
//   - NFL legs on the same game are priced together by the API's
//     /v1/nfl/parlay/price, which uses the measured correlation; a same game
//     NFL parlay it cannot price is not offered;
//   - NBA legs stay on different games until the API publishes an NBA
//     correlation (2026-12-03: "we can build a correlation feed for nba
//     also"), since multiplying same game legs overstates the chance.

export type ParlaySport = 'NFL' | 'NBA'

export interface PickLeg {
  // contract:side, unique per leg.
  id: string
  sport: ParlaySport
  gameId: string
  // Kalshi's game code (99FEB03KCLAR), shared by every market on one game.
  gameCode: string
  matchup: string
  startsAt: number | null
  player: string
  stat: string
  over: boolean
  line: number
  contract: string
  side: 'yes' | 'no'
  // The feed's own chance this leg hits, and the one the picker uses: the
  // market plus the share of our gap that has come true, lowered again by
  // the trader's own record where it came in under (shared/honest.ts).
  rawP: number
  ourP: number
  // What lowered it, in plain words.
  honest: string[]
  // The ask on the side it buys, in cents, and our chance less it, in points.
  askC: number
  edgePp: number
  // The feed's own words for the leg, where it gives them ("Jalen Brunner:
  // 25+ points"), used in place of the built title.
  label?: string
}

export interface Parlay {
  // The legs' ids, sorted: the same legs are the same parlay.
  id: string
  sport: ParlaySport
  // Built here from the best legs, or one of the API's own slips and same
  // game pairs (the ones the NFL slips bot buys), with its name.
  // 'stack' is the trader's own play (shared/nflstack.ts), never recommended.
  source?: 'built' | 'lazy_edge' | 'market_first' | 'stack'
  name?: string
  // Market first (shared/marketfirst.ts): the pair's kind and measured link,
  // why it makes sense for the player, Kalshi's chances multiplied, the most
  // worth paying, and the card's sentence.
  system?: 'market_first'
  pairKind?: string
  // A team line combo's kind (shared/teamcombos.ts), so Add a leg grows it
  // from the same list.
  teamKind?: 'moneyline' | 'spread' | 'both'
  feedLift?: number
  sense?: string
  market?: number
  maxPriceC?: number
  words?: string
  // Where the maker estimate came from, and whether makers likely ask more
  // than the pair is worth (shown folded away, never recommended).
  makerFrom?: 'record' | 'prior'
  pricedOut?: boolean
  // One of the few the picker recommends across every source (recommend()).
  recommended?: boolean
  // Shown by Show filtered out on the feed's own chances: whether our rules
  // would leave it out, and what they make of it.
  outside?: boolean
  rulesNote?: string
  // Lazy Edge's own view where the card's chance is Kalshi's (market first,
  // the Stack), and today's crowd on Kalshi (shared/legrade.ts).
  le?: import('./legrade').LeView
  crowd?: import('./legrade').Crowd
  legs: PickLeg[]
  chance: number
  chanceBy: 'lazy_edge' | 'multiplied'
  // The legs bought one by one: the market's own price of the parlay, and
  // the lowest a coherent quote can be.
  legsPriceC: number
  // How much more often the legs hit together than multiplied (1 apart), and
  // the estimate: the legs one by one times that lift, what an informed
  // maker would charge.
  lift: number
  estimateC: number
  // Our chance less the estimate less Kalshi's taker fee at it, in points.
  edgePp: number
  // What $1 returns if every leg hits, at the estimate.
  payoutPerUsd: number
}

// A leg is offered only inside these bounds, read on our raw gap over the
// ask: gaps under 5 points lost and gaps over 20 were model error in the
// graded record (nightly report, 2026-12-03). Long shot or near certain rungs
// make poor legs.
export const LEG_RULES = { minAskC: 10, maxAskC: 90, minGapPp: 5, maxGapPp: 20, minEdgePp: 0.5, pool: 24, perLeg: 2 } as const

// How much of our gap over the market has come true, by the size of the gap
// (2026-12-03: "we know that certain edges that are too large are wrong
// so need to use what we know"). From the nightly report's grading of every
// prop the bots passed over, 78 games through 2 Dec: where we said 5 to 10
// points over the market, plays hit 58% of the way from the market to us; 10
// to 20 points, 37%; 20 and up, 22%; under 5, none. A leg's chance is the
// market plus that share of our gap: a 15 point gap counts as about 5.6. The
// report keeps measuring it; these move when it does.
export const GAP_TRUST: readonly { fromPp: number; share: number }[] = [
  { fromPp: 0, share: 0 },
  { fromPp: 5, share: 0.58 },
  { fromPp: 10, share: 0.37 },
  { fromPp: 20, share: 0.22 }
]

export function trustedChance(rawP: number, marketP: number, trust: readonly { fromPp: number; share: number }[] = GAP_TRUST): number {
  const gapPp = (rawP - marketP) * 100
  if (gapPp <= 0) return rawP
  const band = [...trust].reverse().find((b) => gapPp >= b.fromPp) ?? trust[0]!
  return marketP + (gapPp * band.share) / 100
}

export const STAT_WORDS: Record<string, string> = {
  pass_yds: 'passing yards', rush_yds: 'rushing yards', rec_yds: 'receiving yards', receptions: 'catches',
  pts: 'points', reb: 'rebounds', ast: 'assists', '3pm': 'threes'
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null)
const r2 = (x: number): number => Math.round(x * 100) / 100
export const gameCodeOf = (ticker: string): string => (ticker.split('-')[1] ?? '').toUpperCase()
const fee = (p: number): number => 0.07 * p * (1 - p)

export function legTitle(l: Pick<PickLeg, 'player' | 'over' | 'line' | 'stat'> & { label?: string }): string {
  return l.label || `${l.player} ${l.over ? 'over' : 'under'} ${l.line} ${STAT_WORDS[l.stat] ?? l.stat}`
}

// GET /v1/nba/combos (2026-12-03): same game pairs whose legs move together,
// counted from the API's simulation runs: a player's points with his threes
// (P_p3), with his rebounds (P_pr) and with his team winning (G_pw). Each leg
// is the YES side of a Kalshi ticker with the book's ask and our chance; the
// lift is how much more often both hit together than multiplied. Read
// loosely: a pair without two legs, a ticker, our chance or a lift is skipped.
export interface NbaComboRow {
  key: string
  type: string
  why: string
  gameId: string
  startsAt: number | null
  lift: number
  legs: { ticker: string; label: string; askC: number | null; ours: number }[]
  // The simulation's own joint chance and how many runs both legs hit in,
  // where the feed gives them.
  simJoint: number | null
  nBoth: number | null
}

// Which pairs to offer (far rungs, 2026-12-03):
// both legs between 20% and 80%, the range the pairs backtest graded (lines
// near each player's usual night); not nested, where one leg all but
// implies the other ("5+ threes" with "15+ points" is one bet, and its lift
// is just one over the other leg); and at least 50 simulation runs with both
// legs hit. The band is by each player's own chance, so a shooter's 5+ threes
// can stay while a role player's goes.
export const PAIR_RULES = { minLegP: 0.2, maxLegP: 0.8, nestedShare: 0.98, minBoth: 50 } as const
export function pairProblem(r: NbaComboRow): string | null {
  const ps = r.legs.map((l) => l.ours)
  if (ps.some((p) => p < PAIR_RULES.minLegP || p > PAIR_RULES.maxLegP)) return 'a far rung, a leg outside 20% to 80%'
  const joint = r.simJoint ?? r.lift * ps[0]! * ps[1]!
  if (joint >= PAIR_RULES.nestedShare * Math.min(...ps)) return 'nested, one leg all but implies the other'
  if (r.nBoth !== null && r.nBoth < PAIR_RULES.minBoth) return 'too few simulation runs with both legs'
  return null
}
const cents = (v: unknown): number | null => { const x = num(v); return x === null ? null : x <= 1 ? Math.round(x * 10000) / 100 : x }
export function nbaComboRows(body: unknown): NbaComboRow[] {
  const b = body as any
  const rows: any[] = Array.isArray(b) ? b : Array.isArray(b?.combos) ? b.combos : Array.isArray(b?.pairs) ? b.pairs : Array.isArray(b?.rows) ? b.rows : []
  const out: NbaComboRow[] = []
  for (const r of rows) {
    const lift = num(r?.lift)
    const legs = (Array.isArray(r?.legs) ? r.legs : []).map((l: any) => ({
      ticker: typeof l?.ticker === 'string' ? l.ticker : '',
      label: String(l?.label ?? l?.ticker ?? ''),
      askC: cents(l?.kalshi_ask),
      ours: num(l?.ours) ?? num(l?.our_p) ?? NaN
    }))
    if (legs.length !== 2 || lift === null || !(lift > 0) || legs.some((l: { ticker: string; ours: number }) => !l.ticker || !(l.ours > 0 && l.ours < 1))) continue
    const tip = Date.parse(String(r?.tip ?? r?.tip_time ?? r?.start_time ?? r?.commence_time ?? ''))
    out.push({
      key: `nba-combo:${legs.map((l: { ticker: string }) => l.ticker).sort().join('+')}`, type: String(r?.type ?? ''), why: String(r?.why ?? r?.relation ?? ''),
      gameId: String(r?.game_id ?? gameCodeOf(legs[0].ticker)), startsAt: Number.isFinite(tip) ? tip : null, lift, legs,
      simJoint: num(r?.sim_joint), nBoth: num(r?.n_both)
    })
  }
  return out
}

// A pair's chance under our rules: each leg cut as ruleChance does, then the
// API's lift for the two moving together, never above the likelier leg.
export function pairChance(p1: number, p2: number, lift: number): number {
  return Math.min(p1 * p2 * lift, p1, p2)
}

// A leg as the feed priced it; honestLegs works out the chance the picker uses.
function leg(x: Omit<PickLeg, 'id' | 'gameCode' | 'edgePp' | 'rawP' | 'honest'>): PickLeg {
  return { ...x, rawP: x.ourP, honest: [], id: `${x.contract}:${x.side}`, gameCode: gameCodeOf(x.contract), edgePp: r2(x.ourP * 100 - x.askC) }
}

// The trader's own record on props, by over or under and our chance band, as
// shared/honest.ts reads it: how much to lower a chance (never raise it).
export type RecordShift = (side: 'favorite' | 'underdog', rawP: number) => { shift: number; note: string } | null

// One leg under our rules, at the ask it can be bought for now (2026-12-03: the picker and the bots on the same rules):
//   - a gap over 20 points is model error, and the leg is refused;
//   - a gap of 5 to 20 is cut to the share that has come true at that size;
//   - a gap under 5 has not come true at all, so the leg counts at the
//     market's price (or ours, when ours is lower). Built parlays need every
//     leg to have an edge and refuse these; the API's correlated pairs take
//     them, since their edge is in the legs moving together;
//   - then the trader's own record lowers it where it came in under.
export function ruleChance(rawP: number, askC: number, record: RecordShift = () => null, trust = GAP_TRUST): { p: number; gapPp: number; notes: string[] } | { refuse: string } {
  const market = askC / 100
  const gapPp = (rawP - market) * 100
  if (gapPp > LEG_RULES.maxGapPp) return { refuse: `our ${pct(rawP)} is ${gapPp.toFixed(1)} points over the ${askC}c ask, past the ${LEG_RULES.maxGapPp} where the record says our number is wrong` }
  let p: number
  const notes: string[] = []
  if (gapPp >= LEG_RULES.minGapPp) {
    p = trustedChance(rawP, market, trust)
    notes.push(`our ${pct(rawP)} is ${gapPp.toFixed(1)} points over the ${askC}c ask; gaps that size came true ${Math.round((p - market) / (rawP - market) * 100)}% of the way, so ${pct(p)}`)
  } else {
    p = Math.min(rawP, market)
    if (gapPp > 0) notes.push(`our ${pct(rawP)} is under ${LEG_RULES.minGapPp} points over the ${askC}c ask, where the record has not beaten the market, so the market's ${pct(p)}`)
  }
  const r = record(askC >= 50 ? 'favorite' : 'underdog', rawP)
  if (r && r.shift < 0) { p = Math.max(0.01, p + r.shift); notes.push(r.note) }
  return { p, gapPp, notes }
}

// Each leg at the ask it can be bought for now: our raw gap must sit in the
// band the record trusts, then our chance is cut to the share of that gap
// that has come true, then lowered by the trader's own record.
export function honestLegs(legs: PickLeg[], record: RecordShift = () => null, trust = GAP_TRUST): PickLeg[] {
  const out: PickLeg[] = []
  for (const l of legs) {
    const c = ruleChance(l.rawP, l.askC, record, trust)
    if ('refuse' in c || c.gapPp < LEG_RULES.minGapPp) continue
    out.push({ ...l, ourP: c.p, honest: c.notes, edgePp: r2(c.p * 100 - l.askC) })
  }
  return out
}
const pct = (p: number): string => `${Math.round(p * 1000) / 10}%`

// Show filtered out (2026-12-03: "a button to lower the edge to
// see combos that are being filtered out"): legs on the feed's own chance,
// uncut, any gap over the ask. Never recommended; each parlay says what our
// rules make of it (rulesVerdict).
export function rawLegs(legs: PickLeg[]): PickLeg[] {
  return legs
    .filter((l) => l.rawP * 100 > l.askC)
    .map((l) => ({ ...l, ourP: l.rawP, honest: ["the feed's own chance, not cut by our rules"], edgePp: r2(l.rawP * 100 - l.askC) }))
}

// Every leg on the feed's own chance, edge or not (2026-12-18, the team combos'
// filtered out view, to see which teams go together even with no edge). Each card still says what our rules make of it.
export function allLegs(legs: PickLeg[]): PickLeg[] {
  return legs.map((l) => ({ ...l, ourP: l.rawP, honest: [l.rawP * 100 > l.askC ? "the feed's own chance, not cut by our rules" : `no edge: our ${(l.rawP * 100).toFixed(0)}% against the ${l.askC.toFixed(0)}c ask`], edgePp: r2(l.rawP * 100 - l.askC) }))
}

// What our rules make of a parlay shown on the feed's own chances: left out,
// and why, or our chance and edge once each leg is cut (the parlay's lift
// kept for legs that move together).
export function rulesVerdict(p: Parlay, record: RecordShift = () => null): { passes: boolean; note: string } {
  const ps: number[] = []
  const why: string[] = []
  for (const l of p.legs) {
    const c = ruleChance(l.rawP, l.askC, record)
    if ('refuse' in c) return { passes: false, note: `Our rules leave this out: ${legTitle(l)} is ${(l.rawP * 100 - l.askC).toFixed(1)} points over its ${l.askC}c ask, past ${LEG_RULES.maxGapPp}, where our number has been wrong.` }
    if (c.gapPp < LEG_RULES.minGapPp) why.push(`${legTitle(l)} is under ${LEG_RULES.minGapPp} points over, so it counts at the market`)
    ps.push(c.p)
  }
  const chance = Math.min(ps.reduce((a, b) => a * b, 1) * p.lift, ...ps)
  const price = p.estimateC / 100
  const edge = r2((chance - price - fee(price)) * 100)
  const passes = edge >= LEG_RULES.minEdgePp && (p.source === 'lazy_edge' || why.length === 0)
  return { passes, note: `Our rules: ${pct(chance)} against the ${p.estimateC.toFixed(1)}c estimate, edge ${edge >= 0 ? '+' : ''}${edge.toFixed(1)}${why.length ? `. ${why.join('; ')}` : ''}.` }
}

// One NFL game board's prop rows (GET /v1/nfl/board/{game_id}) as legs: each
// row is one Kalshi rung on one side, with our chance of that side and its ask.
export function nflBoardLegs(game: { gameId: string; matchup: string; startsAt: number | null }, rows: unknown): PickLeg[] {
  const out: PickLeg[] = []
  for (const r of Array.isArray(rows) ? rows as any[] : []) {
    if (String(r?.lane ?? '').toUpperCase() !== 'PROP') continue
    const ticker = typeof r?.ticker === 'string' ? r.ticker : ''
    const side = String(r?.side ?? '').toUpperCase()
    const line = num(r?.line), ourP = num(r?.our_p)
    const askC = num(r?.price_c) ?? (num(r?.market_p) === null ? null : num(r.market_p)! * 100)
    if (!ticker || (side !== 'OVER' && side !== 'UNDER') || line === null || ourP === null || !(ourP > 0 && ourP < 1) || askC === null || !r?.player || !r?.stat) continue
    out.push(leg({ sport: 'NFL', gameId: game.gameId, matchup: game.matchup, startsAt: game.startsAt, player: String(r.player), stat: String(r.stat), over: side === 'OVER', line, contract: ticker, side: side === 'OVER' ? 'yes' : 'no', ourP, askC }))
  }
  return out
}

// GET /v1/nba/props as legs, pregame games only: each player's points,
// rebounds and assists on Kalshi's market at the API's line, on the side our
// chance favours against the price. The under is Kalshi's NO, at about one
// minus the over's price until the live ask is read.
export function nbaPropLegs(body: unknown, now: number): PickLeg[] {
  const out: PickLeg[] = []
  for (const g of Array.isArray(body) ? body as any[] : []) {
    const tip = g?.tip_time ? Date.parse(String(g.tip_time)) : NaN
    if (g?.is_pregame === false || (Number.isFinite(tip) && tip <= now)) continue
    const matchup = g?.away_team && g?.home_team ? `${g.away_team} @ ${g.home_team}` : ''
    for (const p of Array.isArray(g?.players) ? g.players : []) {
      if (/\bOUT\b|INACTIVE|DOUBTFUL/i.test(String(p?.availability ?? ''))) continue
      const player = String(p?.player_name ?? '').trim()
      if (!player) continue
      for (const [stat, pre] of [['pts', ''], ['reb', 'reb_'], ['ast', 'ast_'], ['3pm', '3pm_']] as const) {
        if (String(p[`${stat}_venue`] ?? '').toLowerCase() !== 'kalshi') continue
        const ticker = typeof p[`${stat}_market_id`] === 'string' ? p[`${stat}_market_id`] : ''
        const line = num(p[`${pre}market_line`])
        const pOver = num(p[`${stat}_sim_p_over`])
        const price = num(p[`${stat}_live_price`]) ?? num(p[`${stat}_market_price`])
        if (!ticker || line === null || pOver === null || !(pOver > 0 && pOver < 1) || price === null || !(price > 0 && price < 1)) continue
        const over = pOver >= price
        out.push(leg({ sport: 'NBA', gameId: String(g.game_id ?? ''), matchup, startsAt: Number.isFinite(tip) ? tip : null, player, stat, over, line, contract: ticker, side: over ? 'yes' : 'no', ourP: over ? pOver : 1 - pOver, askC: r2((over ? price : 1 - price) * 100) }))
      }
    }
  }
  return out
}

// Legs worth a live book read: before the start, a sane price, and a raw gap
// in the band the record trusts. Best raw gap first.
export function candidateLegs(legs: PickLeg[], now: number, all = false): PickLeg[] {
  return legs
    .filter((l) => (l.startsAt === null || l.startsAt > now) && l.askC >= LEG_RULES.minAskC && l.askC <= LEG_RULES.maxAskC)
    .filter((l) => { const g = l.rawP * 100 - l.askC; return all ? g > -3 : g >= LEG_RULES.minGapPp - 3 && g <= LEG_RULES.maxGapPp + 3 })
    .sort((a, b) => (b.rawP * 100 - b.askC) - (a.rawP * 100 - a.askC))
}

// Legs worth offering once honestLegs has run, best honest edge first.
export function usableLegs(legs: PickLeg[], now: number): PickLeg[] {
  return legs
    .filter((l) => (l.startsAt === null || l.startsAt > now) && l.askC >= LEG_RULES.minAskC && l.askC <= LEG_RULES.maxAskC && l.edgePp >= LEG_RULES.minEdgePp)
    .sort((a, b) => b.edgePp - a.edgePp)
}

// Whether a leg can join these: never the same player and stat twice (two
// rungs of one ladder), for the NBA never two legs on one game, and never two
// on one game when either is a team line (moneyline or spread), where one
// all but decides the other.
const TEAM = new Set(['moneyline', 'spread'])
export function fits(legs: PickLeg[], l: PickLeg): boolean {
  return legs.every((x) => x.id !== l.id && !(x.player === l.player && x.stat === l.stat) && ((l.sport === 'NFL' && !TEAM.has(l.stat) && !TEAM.has(x.stat)) || x.gameCode !== l.gameCode))
}

export const sameGame = (legs: PickLeg[]): boolean => new Set(legs.map((l) => l.gameCode)).size < legs.length

// A parlay from its legs, its chance multiplied until the API prices it.
//
// The estimate is what a maker who knows the legs move together would charge:
// the legs bought one by one, times the same lift our chance carries over the
// legs multiplied. Kalshi's makers price correlation too, so comparing a
// correlated chance with the legs one by one would show an edge that no quote
// will ever give (2026-12-03: show the ones we recommend, honestly).
// Legs on different games carry no lift, and the two prices are the same.
export function parlayOf(legs: PickLeg[], chance?: number): Parlay {
  const c = chance ?? legs.reduce((p, l) => p * l.ourP, 1)
  const multiplied = legs.reduce((p, l) => p * l.ourP, 1)
  const lift = chance === undefined || multiplied <= 0 ? 1 : Math.max(1, c / multiplied)
  const one = legs.reduce((p, l) => p * (l.askC / 100), 1)
  const price = Math.min(0.99, one * lift)
  return {
    id: legs.map((l) => l.id).sort().join('+'), sport: legs[0]!.sport, legs, chance: c, chanceBy: chance === undefined ? 'multiplied' : 'lazy_edge',
    legsPriceC: r2(one * 100), lift: r2(lift), estimateC: r2(price * 100), edgePp: r2((c - price - fee(price)) * 100), payoutPerUsd: price > 0 ? r2(1 / price) : 0
  }
}

// A list of two leg parlays to start from: every pair of the best legs that
// fits, best edge first, each leg in no more than two of them.
export function buildParlays(legs: PickLeg[], count: number): Parlay[] {
  const pool = legs.slice(0, LEG_RULES.pool)
  const all: Parlay[] = []
  for (let i = 0; i < pool.length; i++) for (let j = i + 1; j < pool.length; j++) {
    if (fits([pool[i]!], pool[j]!)) all.push(parlayOf([pool[i]!, pool[j]!]))
  }
  all.sort((a, b) => b.edgePp - a.edgePp)
  const used = new Map<string, number>()
  const out: Parlay[] = []
  for (const p of all) {
    if (out.length >= count) break
    if (p.legs.some((l) => (used.get(l.id) ?? 0) >= LEG_RULES.perLeg)) continue
    p.legs.forEach((l) => used.set(l.id, (used.get(l.id) ?? 0) + 1))
    out.push(p)
  }
  return out
}

// How much risk the trader takes on combos (2026-12-06: "our risk
// level is a little too low sometimes, is there a risk factor we can
// adjust"). Risk is the size of the payout and the swings, never whether an
// edge is needed: at every level Buy still needs a quote under what the
// combo is worth after our record's cut. Low is how combos were picked
// before, with long shots under 25% left out.
export type ComboRisk = 'low' | 'medium' | 'high'
export const COMBO_RISK: Record<ComboRisk, { maxLegs: number; minChance: number; legLo: number; legHi: number }> = {
  low: { maxLegs: 2, minChance: 0.25, legLo: 0.3, legHi: 0.7 },
  medium: { maxLegs: 3, minChance: 0.15, legLo: 0.25, legHi: 0.75 },
  high: { maxLegs: 4, minChance: 0.08, legLo: 0.2, legHi: 0.8 }
}
export const riskWords = (r: ComboRisk): string => {
  const x = COMBO_RISK[r]
  return `up to ${x.maxLegs} legs, at least a ${Math.round(x.minChance * 100)}% chance (about ${Math.round(1 / x.minChance - 1)} to 1), linked pair legs ${Math.round(x.legLo * 100)} to ${Math.round(x.legHi * 100)}c`
}

// Each of the best parlays grown a leg at a time up to `maxLegs`, with the
// leg that leaves the best edge, keeping every size. A grown parlay that
// loses its edge is dropped.
export function growParlays(parlays: Parlay[], pool: PickLeg[], maxLegs: number, fit: (legs: PickLeg[], l: PickLeg) => boolean = fits, count = 12): Parlay[] {
  const out = [...parlays]
  let level = parlays.slice(0, count)
  while (level.length && level[0]!.legs.length < maxLegs) {
    const next: Parlay[] = []
    for (const p of level) {
      let best: Parlay | null = null
      for (const l of pool.slice(0, LEG_RULES.pool)) {
        if (!fit(p.legs, l)) continue
        const g = parlayOf([...p.legs, l])
        if (!best || g.edgePp > best.edgePp) best = g
      }
      if (best && best.edgePp > 0 && !out.some((x) => x.id === best!.id)) { out.push(best); next.push(best) }
    }
    level = next
  }
  return out
}

// The next best leg for a parlay: the one that fits and leaves the best edge,
// or null when none fits.
export function nextLeg(p: Parlay, legs: PickLeg[]): PickLeg | null {
  let best: { l: PickLeg; edge: number } | null = null
  for (const l of legs.slice(0, LEG_RULES.pool * 2)) {
    if (!fits(p.legs, l)) continue
    const edge = parlayOf([...p.legs, l]).edgePp
    if (!best || edge > best.edge) best = { l, edge }
  }
  return best?.l ?? null
}

// The few we recommend (2026-12-03: "a variety but show the ones we
// recommend"): from every source together, Lazy Edge's pairs and slips and
// the ones built here, the best edge after our rules first, at least 2
// points of edge and a 12% chance (no long shots), and never two that share a
// player, so one bad night for one player cannot sink several. The rest stay
// listed below, by source, for variety.
export const RECOMMEND = { count: 5, minEdgePp: 2, minChance: 0.12 } as const
export function recommend(parlays: Parlay[]): Parlay[] {
  const players = new Set<string>()
  const picked = new Set<string>()
  for (const p of [...parlays].sort((a, b) => b.edgePp - a.edgePp)) {
    if (picked.size >= RECOMMEND.count) break
    if (p.source === 'stack') continue
    if (p.edgePp < RECOMMEND.minEdgePp || p.chance < RECOMMEND.minChance) continue
    const who = p.legs.map((l) => l.player.toLowerCase())
    if (who.some((w) => players.has(w))) continue
    who.forEach((w) => players.add(w))
    picked.add(p.id)
  }
  const top = parlays.filter((p) => picked.has(p.id)).sort((a, b) => b.edgePp - a.edgePp).map((p) => ({ ...p, recommended: true }))
  return [...top, ...parlays.filter((p) => !picked.has(p.id)).map((p) => ({ ...p, recommended: false }))]
}

// The NFL legs as /v1/nfl/parlay/price reads them.
export function nflPriceBody(legs: PickLeg[]): { legs: Record<string, unknown>[] } {
  return { legs: legs.map((l) => ({ player: l.player, stat: l.stat, side: l.over ? 'OVER' : 'UNDER', line: l.line, game_id: l.gameId, p_over: l.over ? l.ourP : 1 - l.ourP })) }
}

// Our chance from the API's answer, or null when it gives none.
export function pricedChance(body: unknown): number | null {
  const b = body as any
  const c = num(b?.our_prob) ?? num(b?.quote?.our_prob) ?? num(b?.slip?.our_prob)
  return c !== null && c > 0 && c < 1 ? c : null
}

// Whether the API priced legs on one game without its table of how they move
// together (correlation.status "off", for a few seconds after its server
// restarts). Its chance is then the legs multiplied, so it is not used.
export function pricedApart(body: unknown, legs: { gameId: string }[]): boolean {
  const b = body as any
  const status = b?.correlation?.status ?? b?.quote?.correlation?.status ?? b?.slip?.correlation?.status
  return status === 'off' && new Set(legs.map((l) => l.gameId)).size < legs.length
}

export const PRICED_APART = 'the API had not yet loaded how legs on one game move together'

// A real quote for a parlay, as the screen shows it before Buy.
export interface PickQuote {
  parlayId: string
  priceC: number
  contracts: number
  costUsd: number
  feeUsd: number
  // Our chance less the quoted price and fee, in points.
  edgePp: number
  payoutUsd: number
  // Until a live fill confirms how Kalshi's quotes read, a combo is one contract.
  probe: boolean
  // Market first: the quote is over the most worth paying, so Buy is refused.
  overMax?: boolean
  // Combo system v2 (shared/combov2.ts): fair at the legs' Kalshi mids, the
  // honest chance from each leg's shown edge, and whether the quote clears it.
  v2?: { ok: boolean; why: string; fairC: number; honestC: number }
  expiresAt: number
  why: string
}

export type PickPriceResult = { ok: true; quote: PickQuote } | { ok: false; parlayId: string; why: string }
export type PickBuyResult = { parlayId: string; ok: boolean; detail: string }

export type PickerMode = 'rules' | 'all'

export interface PickerBoard {
  sport: ParlaySport
  mode?: PickerMode
  at: number
  parlays: Parlay[]
  // Legs that could be added, best first.
  legs: PickLeg[]
  // How many more parlays Show more would add.
  more?: number
  notes: string[]
}
