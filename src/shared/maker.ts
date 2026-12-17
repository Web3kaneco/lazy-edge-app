// The combo maker (2026-12-07: "think it's a worthwhile look for
// the maker combo let's see if we can do it new tab on the main nav and i can
// test it").
//
// Kalshi sends every combo request for quote to every maker. The maker here
// answers the ones it can price: each leg at Kalshi's own mid, legs on
// different games multiplied, a same game pair only where the feed measured
// how the two move together, that link counted in full. It bids MARGIN under
// that on both sides, so whoever takes the quote pays about fair plus the
// margin. Hard caps on what one fill and all fills together may risk.
// Pure, so the screen, the main process and the tests read the same numbers.

export interface MakerSettings {
  // Cents a contract a fill keeps after Kalshi's maker fee, at fair by both
  // Kalshi's prices and Lazy Edge's own chance (2026-12-08; before then the
  // margin was taken before the fee).
  marginC: number
  // Added to the margin for each leg past two (2026-12-08: "vary
  // the rate by number of games"): a 3 leg combo is bid marginC + this, a 4
  // leg one marginC + twice this.
  extraPerLegC: number
  // A live price test (2026-12-08: "find the right spot using
  // data ... right price and max fills"): when set, each request is bid at
  // one of these margins picked at random instead of marginC, and the screen
  // shows how often each one is taken. Below zero pays for fills by Kalshi's
  // prices, to see what the field gives.
  testMarginsC: number[]
  // The most one fill may risk, all open maker fills together, and one game.
  maxFillUsd: number
  maxOpenUsd: number
  maxGameUsd: number
  // Which requests to answer. The fewest legs a combo may have (2026-12-10: "2 pick combos on market maker are bad for us and we want 3
  // or more only"; the maker lost 6 of 7 two leg fills on 2026-12-09). At 3,
  // same game pairs are never quoted.
  minLegs: number
  differentGames: boolean
  sameGamePairs: boolean
  // Big parlays (2026-12-09: "make better odds for us"): 7 legs up
  // (BIG_MIN_LEGS, from 2026-12-17; 5 before)
  // to bigMaxLegs, every leg on a different game so the legs multiply, bid
  // bigMarginPct percent of fair under it (or the margin, whichever is more).
  // Graded Kalshi parlays of 7 to 9 legs hit only about half as often as
  // their buyers paid for, three nights running (2026-12-06 to 12-08).
  bigParlays: boolean
  bigMaxLegs: number
  bigMarginPct: number
}

export const MAKER_DEFAULTS: MakerSettings = { marginC: 3, extraPerLegC: 0, testMarginsC: [], maxFillUsd: 5, maxOpenUsd: 25, maxGameUsd: 10, minLegs: 2, differentGames: true, sameGamePairs: true, bigParlays: false, bigMaxLegs: 9, bigMarginPct: 25 }

// A leg's book is used only this tight, and a confirmed quote only when no
// leg's mid moved more than this since it was quoted.
export const MAKER_MAX_SPREAD_C = 6
export const MAKER_MAX_MOVE_C = 2

// Three rules from grading 2,337 combo trades across the whole field, one
// count per unique combo (2026-12-17, John: "get our profitable ones and leave
// the rest"):
// - Player props are never quoted. Takers beat the makers by about 11c a
//   contract on combos holding a prop (135 combos), worst on points, threes,
//   PRA and unders; winner only combos traded about at fair. Rebounds alone
//   leaned the makers' way on too few combos to trust.
// - A request where Lazy Edge's own chance and Kalshi's fair are this far
//   apart is not quoted: when ours said the taker had a deal, makers lost 17c.
// - Big parlays start at 7 legs: 5 and 6 leg parlays lost the makers about
//   10c; 7 to 9 legs came out about even (7 and 9 ahead, 8 behind), and the
//   earlier grading of Kalshi's 7 to 9 leg parlays had buyers overpaying.
export const MAKER_MAX_DISAGREE_C = 2
export const BIG_MIN_LEGS = 7

export interface RfqLeg { contract: string; side: 'yes' | 'no' }
export interface MakerBook { mid: number; spreadC: number }

// A leg is quoted only on a single game's market: an NFL or NBA series whose
// event code is a date and two team codes (26DEC07DALSEA). Season long series
// (a champion, an award) carry no such code and are never read as independent.
const GAME_CODE = /^\d{2}[A-Z]{3}\d{2}[A-Z]{4,8}$/
export const gameOf = (contract: string): string => String(contract.split('-')[1] ?? '').toUpperCase()
export const isSportsLeg = (contract: string): boolean => /^KX(NFL|NBA)[A-Z0-9]*-/i.test(contract) && GAME_CODE.test(gameOf(contract))
export const pairKey = (legs: RfqLeg[]): string => legs.map((l) => `${l.contract}:${l.side}`).sort().join('+')

// Whether to answer a request, and the link to price it with.
export function makerLink(legs: RfqLeg[], allowedMisses: number, links: Map<string, number>, s: MakerSettings): { lift: number; kind: 'different_games' | 'same_game' | 'big_parlay' } | { skip: string } {
  if (allowedMisses > 0) return { skip: 'it lets a leg miss' }
  const big = legs.length >= BIG_MIN_LEGS && s.bigParlays && legs.length <= s.bigMaxLegs
  if (legs.length < 2 || (legs.length > 4 && !big)) return { skip: `${legs.length} legs` }
  if (legs.length < s.minLegs) return { skip: `${legs.length} legs, under the ${s.minLegs} leg minimum` }
  if (!legs.every((l) => isSportsLeg(l.contract))) return { skip: "a leg is not one NFL or NBA game's market" }
  if (!legs.every((l) => legKind(l.contract) !== 'player prop')) return { skip: 'a leg is a player prop' }
  const games = new Set(legs.map((l) => gameOf(l.contract)))
  // A big parlay is priced only where its legs multiply: legs sharing a game
  // move together (a slow game sinks every over and lifts every under), and
  // the feed measures pairs, not five legs at once.
  if (big) return games.size === legs.length ? { lift: 1, kind: 'big_parlay' } : { skip: 'a big parlay with legs sharing a game' }
  if (games.size === legs.length) return s.differentGames ? { lift: 1, kind: 'different_games' } : { skip: 'different game combos are off' }
  if (legs.length !== 2) return { skip: 'a same game combo of more than two legs' }
  if (!s.sameGamePairs) return { skip: 'same game pairs are off' }
  const lift = links.get(pairKey(legs))
  return lift === undefined ? { skip: 'a same game pair the feed has not measured' } : { lift: Math.max(1, lift), kind: 'same_game' }
}

export interface MakerQuote {
  fairC: number
  // Lazy Edge's own chance for the combo where its feed prices any leg (the
  // rest at Kalshi's mid), and the fee taken off each bid.
  systemC: number | null
  feeC: number
  // What we bid for YES and for NO, in cents, and as Kalshi's dollar strings.
  yesBidC: number
  noBidC: number
  yesBid: string
  noBid: string
}

const floor01 = (c: number): number => Math.floor(c * 10 + 1e-9) / 10
const dollars = (c: number): string => (c / 100).toFixed(4)

const comboChance = (ps: number[], lift: number): number => Math.min(ps.reduce((a, p) => a * p, 1) * lift, ...ps)

// Lazy Edge's own chance for a combo (2026-12-08: "a quick look at
// it to make sure it's not a bad trade"): each leg at the feed's chance where
// it has one, Kalshi's mid where not. Null when the feed prices no leg.
export function systemChanceC(books: MakerBook[], chances: (number | null)[], lift: number): { systemC: number; checked: number } | null {
  const checked = chances.filter((p) => p !== null && p > 0 && p < 1).length
  if (!checked) return null
  const ps = books.map((b, i) => { const p = chances[i]; return p !== null && p !== undefined && p > 0 && p < 1 ? p : b.mid })
  return { systemC: Math.round(comboChance(ps, lift) * 10000) / 100, checked }
}

// Fair from the legs' mids and the link, never above the likelier leg. Each
// side we could end up holding is valued at the lower of Kalshi's fair and
// Lazy Edge's own chance, so the system only ever widens a quote, never
// tightens it; then Kalshi's maker fee and the margin come off, rounded down
// to Kalshi's 0.1c combo step. The margin is what a fill keeps after the fee
// by both measures.
export function makerQuote(books: MakerBook[], lift: number, marginC: number, systemC: number | null = null, bigPct: number | null = null): MakerQuote | { skip: string } {
  if (books.some((b) => b.spreadC > MAKER_MAX_SPREAD_C)) return { skip: `a leg's book is over ${MAKER_MAX_SPREAD_C}c wide` }
  const fairC = Math.round(comboChance(books.map((b) => b.mid), lift) * 10000) / 100
  if (systemC !== null && Math.abs(systemC - fairC) >= MAKER_MAX_DISAGREE_C) return { skip: `our own chance ${systemC.toFixed(1)}c is ${Math.abs(systemC - fairC).toFixed(1)}c from Kalshi's fair ${fairC.toFixed(1)}c` }
  const feeC = makerFeeC(fairC)
  const yesWorthC = systemC === null ? fairC : Math.min(fairC, systemC)
  const noWorthC = 100 - (systemC === null ? fairC : Math.max(fairC, systemC))
  // A big parlay's margin is a share of fair, since a cent means little on a
  // 3c parlay. Its YES bid (what we pay if the requester sells) stays at
  // least 0.1c, a cheap ticket, so the quote keeps two sides.
  const m = bigPct === null ? marginC : Math.max(marginC, (fairC * bigPct) / 100)
  const yesBidC = bigPct === null ? floor01(yesWorthC - feeC - m) : Math.max(0.1, floor01(yesWorthC - feeC - m))
  const noBidC = floor01(noWorthC - feeC - m)
  if (bigPct === null && yesBidC < 1) return { skip: `fair ${fairC.toFixed(1)}c is too long a shot to quote` }
  if (fairC < 0.5) return { skip: `fair ${fairC.toFixed(2)}c is too long a shot to quote` }
  if (noBidC < 1) return { skip: `fair ${fairC.toFixed(1)}c is too likely to quote` }
  return { fairC, systemC, feeC, yesBidC, noBidC, yesBid: dollars(yesBidC), noBid: dollars(noBidC) }
}

// What the quote risks if it is taken, either way: the requester buying YES
// leaves us holding NO bought at our NO bid, and selling YES leaves us holding
// YES at our YES bid. A request by dollars is counted at the most contracts it
// could buy.
export function makerRisk(q: Pick<MakerQuote, 'yesBidC' | 'noBidC'>, contracts: number | null, targetUsd: number | null): { contracts: number; worstUsd: number } | null {
  const n = contracts !== null && contracts > 0
    ? contracts
    : targetUsd !== null && targetUsd > 0 ? targetUsd / (Math.min(100 - q.noBidC, 100 - q.yesBidC) / 100) : null
  if (n === null) return null
  return { contracts: n, worstUsd: Math.round(n * Math.max(q.noBidC, q.yesBidC)) / 100 }
}

// Whether a quote still stands at the legs' books now.
export const booksMoved = (then: MakerBook[], now: (MakerBook | null)[]): boolean =>
  now.some((b, i) => b === null || Math.abs(b.mid - then[i]!.mid) * 100 > MAKER_MAX_MOVE_C)

// The lowest margin after the fee: a cent a contract paid for a fill, at most.
export const MIN_MARGIN_C = -1
// Up to six test margins, each in bounds, rounded to 0.1c, no repeats, low first.
export function readTestMargins(v: unknown): number[] {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\s]+/) : []
  const xs = raw.filter((x) => String(x).trim() !== '').map((x) => Number(x)).filter((x) => Number.isFinite(x)).map((x) => Math.round(Math.min(20, Math.max(MIN_MARGIN_C, x)) * 10) / 10)
  return [...new Set(xs)].sort((a, b) => a - b).slice(0, 6)
}
// The base margin for one request: a test margin at random when a test is set.
export const pickBaseMargin = (s: Pick<MakerSettings, 'marginC' | 'testMarginsC'>, rand = Math.random()): number =>
  s.testMarginsC.length ? s.testMarginsC[Math.min(s.testMarginsC.length - 1, Math.floor(rand * s.testMarginsC.length))]! : s.marginC

export function readMakerSettings(v: unknown): MakerSettings {
  const x = (v ?? {}) as Partial<MakerSettings>
  const n = (k: keyof MakerSettings, lo: number, hi: number): number => {
    const val = Number(x[k])
    return Number.isFinite(val) ? Math.min(hi, Math.max(lo, val)) : (MAKER_DEFAULTS[k] as number)
  }
  return {
    marginC: n('marginC', MIN_MARGIN_C, 20), extraPerLegC: n('extraPerLegC', 0, 20), testMarginsC: readTestMargins(x.testMarginsC), maxFillUsd: n('maxFillUsd', 1, 500), maxOpenUsd: n('maxOpenUsd', 1, 5000), maxGameUsd: n('maxGameUsd', 1, 1000),
    minLegs: Math.round(n('minLegs', 2, 5)),
    differentGames: x.differentGames === undefined ? MAKER_DEFAULTS.differentGames : Boolean(x.differentGames),
    sameGamePairs: x.sameGamePairs === undefined ? MAKER_DEFAULTS.sameGamePairs : Boolean(x.sameGamePairs),
    bigParlays: x.bigParlays === undefined ? MAKER_DEFAULTS.bigParlays : Boolean(x.bigParlays),
    bigMaxLegs: Math.round(n('bigMaxLegs', BIG_MIN_LEGS, 12)), bigMarginPct: n('bigMarginPct', 5, 200)
  }
}

// The margin a request is bid at: the base, plus the extra for each leg past two.
export const marginFor = (s: Pick<MakerSettings, 'marginC' | 'extraPerLegC'>, legs: number, baseC = s.marginC): number =>
  Math.round((baseC + s.extraPerLegC * Math.max(0, legs - 2)) * 100) / 100

// What Kalshi charged the quoter on combo fills, in cents a contract at a price
// in cents: 0.035 x P x (1 - P) dollars, half the taker rate, as measured on
// the first four maker fills (2026-12-08; Kalshi's own fill records). Kalshi's
// RFQ fee amendment for KXMVE says the quoter pays the maker fee and adjusts
// within 5 seconds; if the rate settles lower, quotes are just a little wider
// than they need to be.
export const MAKER_FEE_RATE = 0.035
export const makerFeeC = (priceC: number): number => {
  const p = Math.min(1, Math.max(0, priceC / 100))
  return Math.round(MAKER_FEE_RATE * 100 * p * (1 - p) * 100) / 100
}

// Why a request went unquoted, as one short reason the screen counts.
export type MakerSkip =
  | 'not_sports' | 'leg_count' | 'big_shared_game' | 'leg_may_miss' | 'too_old' | 'six_out' | 'same_game_unmeasured' | 'same_game_3plus' | 'type_off'
  | 'no_book' | 'wide_book' | 'long_shot' | 'too_likely' | 'no_size' | 'fill_cap' | 'open_cap' | 'account' | 'game_cap' | 'own_bet'
  | 'player_prop' | 'ours_disagrees'
export const MAKER_SKIP_WORDS: Record<MakerSkip, string> = {
  not_sports: 'a leg is not on one NFL or NBA game (other sports, crypto, season long markets)',
  player_prop: 'a leg is a player prop (takers beat makers there)',
  ours_disagrees: `our own chance was ${MAKER_MAX_DISAGREE_C}c or more from Kalshi's fair`,
  leg_count: `one leg, five or six legs, or more than the big parlay limit`,
  leg_may_miss: 'the request lets a leg miss',
  too_old: 'over 15 seconds old by the time we read it',
  six_out: 'six of our quotes were already out',
  same_game_unmeasured: 'a same game pair the feed has not measured',
  same_game_3plus: 'a same game combo of three legs or more',
  type_off: 'that kind of combo is switched off in the settings',
  big_shared_game: 'a big parlay with legs sharing a game (they move together)',
  no_book: 'a leg had no two sided book',
  wide_book: `a leg's book was over ${MAKER_MAX_SPREAD_C}c wide`,
  long_shot: 'too long a shot to bid under fair',
  too_likely: 'too likely to bid under fair',
  no_size: 'the request named no size',
  fill_cap: 'bigger than most one fill may risk',
  open_cap: 'would pass the open limit',
  account: "the account's own limits",
  game_cap: 'would pass the limit on one game',
  own_bet: 'would bet against a winner, spread or total we already hold'
}
export const linkSkip = (skip: string): MakerSkip =>
  /player prop/.test(skip) ? 'player_prop' : /miss/.test(skip) ? 'leg_may_miss' : /big parlay/.test(skip) ? 'big_shared_game' : /more than two/.test(skip) ? 'same_game_3plus' : /legs$/.test(skip) ? 'leg_count'
    : /not one NFL/.test(skip) ? 'not_sports' : /not measured/.test(skip) ? 'same_game_unmeasured' : 'type_off'
export const quoteSkip = (skip: string): MakerSkip => /own chance/.test(skip) ? 'ours_disagrees' : /wide/.test(skip) ? 'wide_book' : /long a shot/.test(skip) ? 'long_shot' : 'too_likely'

// A request older than this is not quoted: Kalshi keeps requests open for
// hours, and a trader in Kalshi's app takes a quote within seconds or leaves.
export const MAKER_MAX_AGE_MS = 15_000

// What became of a quote nobody took from us, from the combo market's public
// trades: traded before our quote went up (speed), traded cheaper than ours
// (price), traded at our price or worse after ours went up (another maker's
// equal quote, or ours pulled), or not traded (the requester left).
export type QuoteOutcome = 'taken' | 'lost_speed' | 'lost_price' | 'lost_other' | 'no_trade'
export interface QuoteCheck { outcome: QuoteOutcome; tradeC: number | null; oursC: number | null; side: 'yes' | 'no' | null; tradeAt: number | null; detail: string }
export function checkQuote(q: { rfqAt: number; quotedAt: number; yesBidC: number; noBidC: number }, trades: { yesC: number; at: number; takerSide: 'yes' | 'no' | null }[], taken: boolean): QuoteCheck {
  if (taken) return { outcome: 'taken', tradeC: null, oursC: null, side: null, tradeAt: null, detail: 'Taken from us.' }
  const t = trades.filter((x) => x.at >= q.rfqAt - 1000).sort((a, b) => a.at - b.at)[0]
  if (!t) return { outcome: 'no_trade', tradeC: null, oursC: null, side: null, tradeAt: null, detail: 'Nobody traded it: the requester left without buying.' }
  const side = t.takerSide ?? 'yes'
  const paid = Math.round((side === 'yes' ? t.yesC : 100 - t.yesC) * 10) / 10
  const ours = Math.round((side === 'yes' ? 100 - q.noBidC : 100 - q.yesBidC) * 10) / 10
  const base = { tradeC: paid, oursC: ours, side, tradeAt: t.at }
  if (t.at < q.quotedAt) return { ...base, outcome: 'lost_speed', detail: `Traded ${side.toUpperCase()} at ${paid}c ${((q.quotedAt - t.at) / 1000).toFixed(1)}s before our quote went up (ours ${ours}c).` }
  if (paid < ours - 0.05) return { ...base, outcome: 'lost_price', detail: `Traded ${side.toUpperCase()} at ${paid}c; ours asked ${ours}c, ${(ours - paid).toFixed(1)}c more.` }
  return { ...base, outcome: 'lost_other', detail: `Traded ${side.toUpperCase()} at ${paid}c, ours ${ours}c: another maker's quote at that price came first, or ours had been pulled.` }
}

export interface QuoteChecks { n: number; taken: number; lostSpeed: number; lostPrice: number; lostOther: number; noTrade: number; medianDelayS: number | null; medianGapC: number | null }
const mid = (xs: number[]): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]! }
export function summarizeChecks(xs: (QuoteCheck & { delayS: number })[]): QuoteChecks {
  return {
    n: xs.length, taken: xs.filter((x) => x.outcome === 'taken').length, lostSpeed: xs.filter((x) => x.outcome === 'lost_speed').length,
    lostPrice: xs.filter((x) => x.outcome === 'lost_price').length, lostOther: xs.filter((x) => x.outcome === 'lost_other').length, noTrade: xs.filter((x) => x.outcome === 'no_trade').length,
    medianDelayS: mid(xs.map((x) => x.delayS)),
    medianGapC: mid(xs.filter((x) => x.outcome === 'lost_price').map((x) => Math.round(((x.oursC ?? 0) - (x.tradeC ?? 0)) * 10) / 10))
  }
}

// The price test by margin: of the quotes at each margin that someone traded
// (taken from us, or traded elsewhere), how many were ours, and how far the
// winner was under us when not. Quotes nobody traded say nothing about price.
export interface MarginTestRow { marginC: number; quotes: number; traded: number; taken: number; lostPrice: number; medianGapC: number | null; winPct: number | null }
export function summarizeByMargin(xs: { baseC?: number | null; outcome: QuoteOutcome; oursC: number | null; tradeC: number | null }[]): MarginTestRow[] {
  const g = new Map<number, typeof xs>()
  for (const x of xs) if (typeof x.baseC === 'number') g.set(x.baseC, [...(g.get(x.baseC) ?? []), x])
  return [...g.entries()].sort((a, b) => a[0] - b[0]).map(([marginC, rs]) => {
    const traded = rs.filter((r) => r.outcome !== 'no_trade' && r.outcome !== 'lost_speed')
    const taken = rs.filter((r) => r.outcome === 'taken').length
    const lost = rs.filter((r) => r.outcome === 'lost_price')
    return {
      marginC, quotes: rs.length, traded: traded.length, taken, lostPrice: lost.length,
      medianGapC: mid(lost.map((r) => Math.round(((r.oursC ?? 0) - (r.tradeC ?? 0)) * 10) / 10)),
      winPct: traded.length ? Math.round((100 * taken) / traded.length) : null
    }
  })
}

// What kind of combo a fill was, for seeing what works: each leg's market type.
export const legKind = (contract: string): string => {
  const series = String(contract.split('-')[0] ?? '').toUpperCase()
  return /GAME$/.test(series) ? 'winner' : /SPREAD$/.test(series) ? 'spread' : /TOTAL$/.test(series) ? 'total' : 'player prop'
}
export const comboKind = (legs: { contract: string }[]): string => [...new Set(legs.map((l) => legKind(l.contract)))].sort().join(' + ')

export interface MakerFill { at: number; title: string; kind: string; side: 'yes' | 'no'; contracts: number; priceC: number; costUsd: number; feeUsd: number; pnlUsd: number | null }
export interface MakerFillGroup { kind: string; n: number; costUsd: number; feeUsd: number; settled: number; won: number; pnlUsd: number }
export function summarizeFills(fills: MakerFill[]): MakerFillGroup[] {
  const g = new Map<string, MakerFillGroup>()
  const r2 = (x: number): number => Math.round(x * 100) / 100
  for (const f of fills) {
    const x = g.get(f.kind) ?? { kind: f.kind, n: 0, costUsd: 0, feeUsd: 0, settled: 0, won: 0, pnlUsd: 0 }
    x.n++; x.costUsd = r2(x.costUsd + f.costUsd); x.feeUsd = r2(x.feeUsd + f.feeUsd)
    if (f.pnlUsd !== null) { x.settled++; x.pnlUsd = r2(x.pnlUsd + f.pnlUsd); if (f.pnlUsd > 0) x.won++ }
    g.set(f.kind, x)
  }
  return [...g.values()].sort((a, b) => b.n - a.n)
}

export interface MakerEvent { at: number; kind: 'seen' | 'skipped' | 'quoted' | 'pulled' | 'accepted' | 'confirmed' | 'declined' | 'filled' | 'checked' | 'error' | 'on' | 'off'; title: string; detail: string }
export interface MakerState {
  on: boolean
  onSince: number | null
  settings: MakerSettings
  counts: { seen: number; quoted: number; accepted: number; confirmed: number; filled: number }
  liveQuotes: number
  openUsd: number
  events: MakerEvent[]
  problem: string | null
  // Whether requests arrive live over Kalshi's websocket, or by polling.
  live: boolean
  checks: QuoteChecks
  // Today's requests not quoted, by reason, most first.
  skips: { reason: MakerSkip; words: string; n: number }[]
  // The last 30 days' fills, newest first, and the same grouped by kind.
  fills: MakerFill[]
  fillGroups: MakerFillGroup[]
  // Today's price test, by base margin.
  marginTest: MarginTestRow[]
}
