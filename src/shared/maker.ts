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

import type { BuyerSkip, BuyersView } from './buyers'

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
  // (bigMinLegs; 5 before 2026-12-17) to bigMaxLegs, every leg on a different game so the legs multiply, bid
  // bigMarginPct percent of fair under it (or the margin, whichever is more).
  // Graded Kalshi parlays of 7 to 9 legs hit only about half as often as
  // their buyers paid for, three nights running (2026-12-06 to 12-08).
  bigParlays: boolean
  bigMinLegs: number
  bigMaxLegs: number
  bigMarginPct: number
  // The rules of 2026-12-17 as the user's own settings (2026-12-30: "make it
  // fluid in settings and options for users"). Whether the kinds above may
  // hold a player prop, how far our own chance may sit from Kalshi's fair,
  // the widest book a leg may have, and how many quotes are out at once.
  props: boolean
  disagreeC: number
  maxSpreadC: number
  maxQuotes: number
  // Who is not sold to (2026-12-31, shared/buyers.ts), on Kalshi: buyers who
  // hide their ID, buyers on the sharps list, and one asking for the same
  // parlay more than this many times in a day (0 is off).
  skipHidden: boolean
  skipSharps: boolean
  repeatLimit: number
  // One game parlays (2026-12-30): every leg on one game, sold at a markup
  // over the legs multiplied together. Graded on 2,487 parlays bought on
  // Kalshi from 12-21 to 12-29, filling only where our price beat the one
  // that won: NFL parlays bid before kickoff made about 5c a contract at 15%
  // over (14 games, about one week of football, so likely and not proven),
  // the same during games made nothing, and NBA lost. They have limits of
  // their own, apart from the limits above, so neither set can quietly cancel
  // the other. Off until the user switches them on.
  oneGame: boolean
  oneGameSports: MakerSport[]
  oneGameWhen: OneGameWhen
  oneGameProps: boolean
  oneGameMinLegs: number
  oneGameMaxLegs: number
  // The price asked: the legs multiplied, plus this percent, and at least
  // this many cents over. Kalshi's fee comes out of it.
  oneGameMarkupPct: number
  oneGameMinC: number
  oneGameMaxFillUsd: number
  oneGameMaxGameUsd: number
  oneGameMaxOpenUsd: number
}
export type MakerSport = 'NFL' | 'NBA'
export type OneGameWhen = 'before' | 'during' | 'both'

export const MAKER_DEFAULTS: MakerSettings = { marginC: 3, extraPerLegC: 0, testMarginsC: [], maxFillUsd: 5, maxOpenUsd: 25, maxGameUsd: 10, minLegs: 2, differentGames: true, sameGamePairs: true, bigParlays: false, bigMinLegs: 7, bigMaxLegs: 9, bigMarginPct: 25,
  props: false, disagreeC: 2, maxSpreadC: 6, maxQuotes: 6, skipHidden: true, skipSharps: true, repeatLimit: 25,
  oneGame: false, oneGameSports: ['NFL'], oneGameWhen: 'before', oneGameProps: true, oneGameMinLegs: 4, oneGameMaxLegs: 9, oneGameMarkupPct: 15, oneGameMinC: 0.5, oneGameMaxFillUsd: 50, oneGameMaxGameUsd: 100, oneGameMaxOpenUsd: 300 }

// The one game settings as they were tested, for the screen's button that
// fills them back in. It never switches the kind on.
export const ONE_GAME_TESTED: Partial<MakerSettings> = {
  oneGameSports: MAKER_DEFAULTS.oneGameSports, oneGameWhen: MAKER_DEFAULTS.oneGameWhen, oneGameProps: MAKER_DEFAULTS.oneGameProps,
  oneGameMinLegs: MAKER_DEFAULTS.oneGameMinLegs, oneGameMaxLegs: MAKER_DEFAULTS.oneGameMaxLegs, oneGameMarkupPct: MAKER_DEFAULTS.oneGameMarkupPct, oneGameMinC: MAKER_DEFAULTS.oneGameMinC,
  oneGameMaxFillUsd: MAKER_DEFAULTS.oneGameMaxFillUsd, oneGameMaxGameUsd: MAKER_DEFAULTS.oneGameMaxGameUsd, oneGameMaxOpenUsd: MAKER_DEFAULTS.oneGameMaxOpenUsd
}

// The lowest and highest each number may be set to, read by the saved file and
// by the screen, so a number the app would change is said before it is saved.
export const MAKER_RANGES = {
  marginC: [-1, 20], extraPerLegC: [0, 20], maxFillUsd: [1, 500], maxOpenUsd: [1, 5000], maxGameUsd: [1, 1000], minLegs: [2, 5],
  bigMinLegs: [5, 12], bigMaxLegs: [5, 12], bigMarginPct: [5, 200], disagreeC: [0.5, 50], maxSpreadC: [1, 20], maxQuotes: [1, 20], repeatLimit: [0, 1000],
  oneGameMinLegs: [3, 12], oneGameMaxLegs: [3, 12], oneGameMarkupPct: [0, 200], oneGameMinC: [0, 20], oneGameMaxFillUsd: [1, 1000], oneGameMaxGameUsd: [1, 5000], oneGameMaxOpenUsd: [1, 10_000]
} as const satisfies Partial<Record<keyof MakerSettings, readonly [number, number]>>
export type MakerNumber = keyof typeof MAKER_RANGES

// A confirmed quote stands only when no leg's mid moved more than this since
// it was quoted.
export const MAKER_MAX_MOVE_C = 2

// Where three of the starting settings come from: 2,337 combo trades graded
// across the whole field, one count per unique combo (2026-12-17):
// - Player props are not quoted (since 2026-12-30 a setting, off to start,
//   and one game parlays have their own). Takers beat the makers by about 11c a
//   contract on combos holding a prop (135 combos), worst on points, threes,
//   PRA and unders; winner only combos traded about at fair. Rebounds alone
//   leaned the makers' way on too few combos to trust.
// - A request where Lazy Edge's own chance and Kalshi's fair are disagreeC
//   (2c) apart is not quoted: when ours said the taker had a deal, makers lost 17c.
// - Big parlays start at 7 legs: 5 and 6 leg parlays lost the makers about
//   10c; 7 to 9 legs came out about even (7 and 9 ahead, 8 behind), and the
//   earlier grading of Kalshi's 7 to 9 leg parlays had buyers overpaying.

export interface RfqLeg { contract: string; side: 'yes' | 'no' }
export interface MakerBook { mid: number; spreadC: number }

// A leg is quoted only on a single game's market: an NFL or NBA series whose
// event code is a date and two team codes (26DEC07DALSEA). Season long series
// (a champion, an award) carry no such code and are never read as independent.
const GAME_CODE = /^\d{2}[A-Z]{3}\d{2}[A-Z]{4,8}$/
export const gameOf = (contract: string): string => String(contract.split('-')[1] ?? '').toUpperCase()
export const isSportsLeg = (contract: string): boolean => /^KX(NFL|NBA)[A-Z0-9]*-/i.test(contract) && GAME_CODE.test(gameOf(contract))
export const pairKey = (legs: RfqLeg[]): string => legs.map((l) => `${l.contract}:${l.side}`).sort().join('+')

// A one game parlay: three legs or more, all on one game. No other kind the
// maker answers looks like this (a same game pair is two legs, the rest have
// a game to a leg), so a fill's own legs say which limits it counts against.
export const isOneGame = (legs: { contract: string }[]): boolean =>
  legs.length >= 3 && legs.every((l) => isSportsLeg(l.contract)) && new Set(legs.map((l) => gameOf(l.contract))).size === 1
// Two legs of a one game parlay where one can contain the other: two rungs of
// one player's stat, a first touchdown and any touchdown, rushing yards and
// rushing plus receiving yards, a team to win and to cover, two totals of any
// kind. Multiplying them asks far too little, so they are always turned down,
// whatever the settings. Each leg names what it is part of; two legs sharing a
// name overlap. A market not known here is turned down too, never assumed safe.
const NFL_PARTS: Record<string, string[]> = {
  RECYDS: ['recyds'], RSHYDS: ['rshyds'], RRYDS: ['recyds', 'rshyds'], REC: ['rec'], RSHATT: ['rshatt'], PASSYDS: ['passyds'], PASSTDS: ['passtds'], PASSINT: ['passint'], PASSCOMP: ['passes'], PASSATT: ['passes'], TD: ['td']
}
const NBA_PARTS: Record<string, string[]> = {
  PTS: ['pts'], '3PT': ['pts'], REB: ['reb'], AST: ['ast'], STL: ['stl'], BLK: ['blk'], PR: ['pts', 'reb'], PA: ['pts', 'ast'], RA: ['reb', 'ast'], PRA: ['pts', 'reb', 'ast'], '2D': ['pts', 'reb', 'ast', 'stl', 'blk'], '3D': ['pts', 'reb', 'ast', 'stl', 'blk']
}
function legParts(contract: string): string[] | null {
  const [series = '', , who = ''] = contract.toUpperCase().split('-')
  const nfl = series.startsWith('KXNFL')
  const s = series.replace(/^KX(NFL|NBA)/, '').replace(/PROT$/, '')
  const player = who.replace(/\d+$/, '')
  const result = /^(\dH|\dQ)?(GAME|SPREAD|WINMARGIN)?$/.exec(s)
  if (result) return [`result:${result[1] ?? 'game'}`]
  if (/^(\dH|\dQ)?(TEAM)?TOTAL$/.test(s)) return ['total']
  if (nfl && s === 'OT') return ['ot']
  if (nfl && (s === 'TEAMFIRSTTD' || s === 'FIRSTTDTEAM')) return ['firsttd']
  if (nfl && s === 'FIRSTTD') return ['firsttd', `td:${player}`]
  const parts = nfl ? NFL_PARTS[s.replace(/^(\dH|\dQ)/, '')] : NBA_PARTS[s]
  return parts && player ? parts.map((p) => `${p}:${player}`) : null
}
export function legsOverlap(legs: { contract: string }[]): boolean {
  const seen = new Set<string>()
  for (const l of legs) {
    const parts = legParts(l.contract)
    if (!parts || parts.some((p) => seen.has(p))) return true
    for (const p of parts) seen.add(p)
  }
  return false
}
const sportOf = (contract: string): MakerSport => (/^KXNFL/i.test(contract) ? 'NFL' : 'NBA')

export type MakerKind = 'different_games' | 'same_game' | 'big_parlay' | 'one_game'
// The limits a request, quote or fill counts against.
export const capsFor = (s: MakerSettings, oneGame: boolean): { fillUsd: number; gameUsd: number; openUsd: number } =>
  oneGame ? { fillUsd: s.oneGameMaxFillUsd, gameUsd: s.oneGameMaxGameUsd, openUsd: s.oneGameMaxOpenUsd } : { fillUsd: s.maxFillUsd, gameUsd: s.maxGameUsd, openUsd: s.maxOpenUsd }

// Before or during by the date in Kalshi's game code (26DEC31BALCIN), for a
// game whose start time is not known: a later day has not started. The day
// itself says nothing.
export function phaseByDate(game: string, now = Date.now()): 'before' | null {
  const m = /^(\d{2})([A-Z]{3})(\d{2})/.exec(game)
  const month = m ? ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'].indexOf(m[2]!) : -1
  if (!m || month < 0) return null
  const day = `20${m[1]}-${String(month + 1).padStart(2, '0')}-${m[3]}`
  return day > new Date(now).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) ? 'before' : null
}

// Whether a one game parlay may be quoted now. A game whose start is not
// known is refused unless both are wanted: never guessed.
export function oneGameTime(when: OneGameWhen, phase: 'before' | 'during' | null): string | null {
  if (when === 'both') return null
  if (phase === null) return 'the start of its game is not known'
  if (phase === when) return null
  return when === 'before' ? 'its game has started, and one game parlays are set to before the game only' : 'its game has not started, and one game parlays are set to during the game only'
}

// Whether to answer a request, and the link to price it with.
export function makerLink(legs: RfqLeg[], allowedMisses: number, links: Map<string, number>, s: MakerSettings): { lift: number; kind: MakerKind } | { skip: string } {
  if (allowedMisses > 0) return { skip: 'it lets a leg miss' }
  // Read first, on its own settings: the fewest legs, the props switch and
  // the limits below are the other kinds'.
  if (s.oneGame && isOneGame(legs)) {
    if (legs.length < s.oneGameMinLegs || legs.length > s.oneGameMaxLegs) return { skip: `a one game parlay of ${legs.length} legs` }
    if (!s.oneGameSports.includes(sportOf(legs[0]!.contract))) return { skip: `one game parlays are off for the ${sportOf(legs[0]!.contract)}` }
    if (!s.oneGameProps && legs.some((l) => legKind(l.contract) === 'player prop')) return { skip: 'a leg is a player prop' }
    if (legsOverlap(legs)) return { skip: 'legs overlap (one can contain another, or a market the app does not know), so multiplying them could ask too little' }
    return { lift: 1, kind: 'one_game' }
  }
  const big = legs.length >= s.bigMinLegs && s.bigParlays && legs.length <= s.bigMaxLegs
  if (legs.length < 2 || (legs.length > 4 && !big)) return { skip: `${legs.length} legs` }
  if (legs.length < s.minLegs) return { skip: `${legs.length} legs, under the ${s.minLegs} leg minimum` }
  if (!legs.every((l) => isSportsLeg(l.contract))) return { skip: "a leg is not one NFL or NBA game's market" }
  if (!s.props && !legs.every((l) => legKind(l.contract) !== 'player prop')) return { skip: 'a leg is a player prop' }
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
  // What holding NO is worth to us after the margin and before any fee, in
  // cents: a Novig maker pays no fee, so its quote is built from this.
  noKeepC: number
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
export function makerQuote(books: MakerBook[], lift: number, marginC: number, systemC: number | null = null, bigPct: number | null = null, limits: Pick<MakerSettings, 'maxSpreadC' | 'disagreeC'> = MAKER_DEFAULTS): MakerQuote | { skip: string } {
  if (books.some((b) => b.spreadC > limits.maxSpreadC)) return { skip: `a leg's book is over ${limits.maxSpreadC}c wide` }
  const fairC = Math.round(comboChance(books.map((b) => b.mid), lift) * 10000) / 100
  if (systemC !== null && Math.abs(systemC - fairC) >= limits.disagreeC) return { skip: `our own chance ${systemC.toFixed(1)}c is ${Math.abs(systemC - fairC).toFixed(1)}c from Kalshi's fair ${fairC.toFixed(1)}c` }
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
  return { fairC, systemC, feeC, yesBidC, noBidC, noKeepC: Math.round((noWorthC - m) * 100) / 100, yesBid: dollars(yesBidC), noBid: dollars(noBidC) }
}

// A one game parlay's quote (2026-12-30), exactly as it was tested: a buyer
// is asked the legs multiplied together plus the markup, or the least cents
// over if that is more, rounded up to Kalshi's 0.1c step. Kalshi's fee comes
// out of that. Our own chance is written down beside it and does not change
// the price, since the test never used it. We only mean to sell: the bid for a
// requester who would rather sell to us stays at 0.1c, which risks next to
// nothing and keeps the quote two sided.
export function oneGameQuote(books: MakerBook[], s: Pick<MakerSettings, 'oneGameMarkupPct' | 'oneGameMinC' | 'maxSpreadC'>, systemC: number | null = null): MakerQuote | { skip: string } {
  if (books.some((b) => b.spreadC > s.maxSpreadC)) return { skip: `a leg's book is over ${s.maxSpreadC}c wide` }
  const exact = books.reduce((a, b) => a * b.mid, 1) * 100
  const askC = Math.ceil(Math.max(exact * (1 + s.oneGameMarkupPct / 100), exact + s.oneGameMinC) * 10 - 1e-9) / 10
  const fairC = Math.round(exact * 100) / 100
  if (askC < 1) return { skip: `asking ${askC.toFixed(1)}c is too long a shot to quote` }
  const noBidC = floor01(100 - askC)
  if (noBidC < 1) return { skip: `fair ${fairC.toFixed(1)}c is too likely to quote` }
  return { fairC, systemC, feeC: makerFeeC(askC), yesBidC: 0.1, noBidC, noKeepC: Math.round((100 - askC) * 100) / 100, yesBid: dollars(0.1), noBid: dollars(noBidC) }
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
export const MIN_MARGIN_C = MAKER_RANGES.marginC[0]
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
  const n = (k: MakerNumber): number => {
    const val = Number(x[k])
    return Number.isFinite(val) ? Math.min(MAKER_RANGES[k][1], Math.max(MAKER_RANGES[k][0], val)) : MAKER_DEFAULTS[k]
  }
  const whole = (k: MakerNumber): number => Math.round(n(k))
  const flag = (k: keyof MakerSettings): boolean => (x[k] === undefined ? (MAKER_DEFAULTS[k] as boolean) : Boolean(x[k]))
  const sports = (Array.isArray(x.oneGameSports) ? x.oneGameSports : MAKER_DEFAULTS.oneGameSports).filter((p) => p === 'NFL' || p === 'NBA')
  return {
    marginC: n('marginC'), extraPerLegC: n('extraPerLegC'), testMarginsC: readTestMargins(x.testMarginsC), maxFillUsd: n('maxFillUsd'), maxOpenUsd: n('maxOpenUsd'), maxGameUsd: n('maxGameUsd'),
    minLegs: whole('minLegs'), differentGames: flag('differentGames'), sameGamePairs: flag('sameGamePairs'), bigParlays: flag('bigParlays'),
    // The most legs is never under the fewest.
    bigMinLegs: whole('bigMinLegs'), bigMaxLegs: Math.max(whole('bigMinLegs'), whole('bigMaxLegs')), bigMarginPct: n('bigMarginPct'),
    props: flag('props'), disagreeC: n('disagreeC'), maxSpreadC: n('maxSpreadC'), maxQuotes: whole('maxQuotes'),
    skipHidden: flag('skipHidden'), skipSharps: flag('skipSharps'), repeatLimit: whole('repeatLimit'),
    oneGame: flag('oneGame'), oneGameSports: [...new Set(sports)], oneGameWhen: x.oneGameWhen === 'during' || x.oneGameWhen === 'both' ? x.oneGameWhen : 'before', oneGameProps: flag('oneGameProps'),
    oneGameMinLegs: whole('oneGameMinLegs'), oneGameMaxLegs: Math.max(whole('oneGameMinLegs'), whole('oneGameMaxLegs')),
    oneGameMarkupPct: n('oneGameMarkupPct'), oneGameMinC: n('oneGameMinC'),
    oneGameMaxFillUsd: n('oneGameMaxFillUsd'), oneGameMaxGameUsd: n('oneGameMaxGameUsd'), oneGameMaxOpenUsd: n('oneGameMaxOpenUsd')
  }
}

// What a change would loosen, in words for the app's confirm box: more money
// at risk, a thinner price, or more kinds of request answered. Empty when the
// change only tightens. A one game setting counts only while that kind is on.
export function makerLoosened(was: MakerSettings, next: MakerSettings): string[] {
  const out: string[] = []
  const up = (k: keyof MakerSettings, label: string, unit: (v: number) => string): void => { if ((next[k] as number) > (was[k] as number)) out.push(`${label} from ${unit(was[k] as number)} to ${unit(next[k] as number)}`) }
  const down = (k: keyof MakerSettings, label: string, unit: (v: number) => string): void => { if ((next[k] as number) < (was[k] as number)) out.push(`${label} from ${unit(was[k] as number)} to ${unit(next[k] as number)}`) }
  const on = (k: keyof MakerSettings, label: string): void => { if (next[k] && !was[k]) out.push(label) }
  const usd = (v: number): string => `$${v}`, c = (v: number): string => `${v}c`, pct = (v: number): string => `${v}%`, n = (v: number): string => String(v)
  up('maxFillUsd', 'most a fill', usd); up('maxGameUsd', 'most on a game', usd); up('maxOpenUsd', 'most open', usd)
  // The margins really quoted: the test margins when set, else the one
  // margin. Lower at the bottom or lower on average is a loosening.
  const used = (s: MakerSettings): number[] => (s.testMarginsC.length ? s.testMarginsC : [s.marginC])
  const mean = (xs: number[]): number => xs.reduce((a, x) => a + x, 0) / xs.length
  if (Math.min(...used(next)) < Math.min(...used(was)) || mean(used(next)) < mean(used(was))) out.push(`margin from ${used(was).join(', ')}c to ${used(next).join(', ')}c`)
  down('extraPerLegC', 'extra margin a leg', c); down('minLegs', 'fewest legs', n)
  on('sameGamePairs', 'same game pairs on'); on('differentGames', 'different game combos on'); on('bigParlays', 'big parlays on')
  if (next.bigParlays) { up('bigMaxLegs', 'most legs of a big parlay', n); down('bigMinLegs', 'fewest legs of a big parlay', n); down('bigMarginPct', 'big parlay margin', pct) }
  on('props', 'player props on'); up('disagreeC', 'most our chance may differ', c); up('maxSpreadC', 'widest book', c); up('maxQuotes', 'quotes out at once', n)
  if (was.skipHidden && !next.skipHidden) out.push('buyers who hide their ID are quoted')
  if (was.skipSharps && !next.skipSharps) out.push('buyers on the sharps list are quoted')
  if (was.repeatLimit > 0 && (next.repeatLimit === 0 || next.repeatLimit > was.repeatLimit)) out.push(next.repeatLimit === 0 ? 'no limit on one buyer asking for the same parlay' : `times one buyer may ask for the same parlay from ${was.repeatLimit} to ${next.repeatLimit}`)
  if (next.oneGame && !was.oneGame) out.push(`one game parlays on (${oneGameWords(next)})`)
  else if (next.oneGame) {
    up('oneGameMaxFillUsd', 'most a one game fill', usd); up('oneGameMaxGameUsd', 'most on a game in one game parlays', usd); up('oneGameMaxOpenUsd', 'most open in one game parlays', usd)
    down('oneGameMarkupPct', 'one game markup', pct); down('oneGameMinC', 'least over the legs', c)
    up('oneGameMaxLegs', 'most legs of a one game parlay', n); down('oneGameMinLegs', 'fewest legs of a one game parlay', n)
    on('oneGameProps', 'player props in one game parlays on')
    for (const p of next.oneGameSports) if (!was.oneGameSports.includes(p)) out.push(`one game parlays on for the ${p}`)
    if (next.oneGameWhen !== was.oneGameWhen) out.push(`one game parlays ${WHEN_WORDS[next.oneGameWhen]}`)
  }
  return out
}
export interface MakerAccount { maxOpenUsd: number; cashUsd: number | null }
export const WHEN_WORDS: Record<OneGameWhen, string> = { before: 'before the game only', during: 'during the game only', both: 'before and during the game' }
export const oneGameWords = (s: MakerSettings): string =>
  `${s.oneGameSports.join(' and ') || 'no sport picked'}, ${WHEN_WORDS[s.oneGameWhen]}, ${s.oneGameMinLegs} to ${s.oneGameMaxLegs} legs, ${s.oneGameMarkupPct}% over the legs, at most $${s.oneGameMaxFillUsd} a fill, $${s.oneGameMaxGameUsd} a game, $${s.oneGameMaxOpenUsd} open`

// Settings that cancel each other out, said on the screen in plain words
// instead of shown as working (project rule 3).
// The account's own open limit and the cash at Kalshi count too: they hold
// over the maker's limits.
export function makerProblems(s: MakerSettings, account?: MakerAccount): string[] {
  const out: string[] = []
  const most = Math.max(s.oneGame ? s.oneGameMaxOpenUsd : 0, s.differentGames || s.sameGamePairs || s.bigParlays ? s.maxOpenUsd : 0)
  if (account && account.maxOpenUsd < most) out.push(`Your account's own open limit is $${account.maxOpenUsd}, under the $${most} most open set here, and your bots share it. The account's limit wins. Change it in Settings if you want the maker to reach further.`)
  if (account && account.cashUsd !== null && account.cashUsd < most) out.push(`Kalshi holds $${account.cashUsd.toFixed(2)} in cash, under the $${most} most open set here. Requests the cash cannot cover are turned down.`)
  const caps = (label: string, fill: number, game: number, open: number): void => {
    if (game < fill) out.push(`${label}: the most on one game ($${game}) is under the most a fill ($${fill}), so any request over $${game} is turned down.`)
    if (open < fill) out.push(`${label}: the most open ($${open}) is under the most a fill ($${fill}), so any request over $${open} is turned down.`)
    else if (open < fill * 2) out.push(`${label}: quotes still out count as open, so $${open} leaves room for only one quote of $${fill} at a time.`)
  }
  if (s.differentGames || s.sameGamePairs || s.bigParlays) caps('Other combos', s.maxFillUsd, s.maxGameUsd, s.maxOpenUsd)
  if (s.sameGamePairs && s.minLegs > 2) out.push(`Same game pairs are on, but the fewest legs is ${s.minLegs}, so none will be quoted.`)
  if (s.differentGames && s.minLegs > 4) out.push(`Different game combos stop at 4 legs, but the fewest legs is ${s.minLegs}, so none will be quoted.`)
  if (s.oneGame) {
    if (!s.oneGameSports.length) out.push('One game parlays are on with no sport picked, so none will be quoted.')
    caps('One game parlays', s.oneGameMaxFillUsd, s.oneGameMaxGameUsd, s.oneGameMaxOpenUsd)
  }
  if (!s.oneGame && !s.differentGames && !s.sameGamePairs && !s.bigParlays) out.push('Every kind of combo is switched off, so nothing will be quoted.')
  return out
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
  | 'player_prop' | 'ours_disagrees' | 'one_game_legs' | 'one_game_time' | 'overlap' | 'cash' | 'novig_unmatched' | 'novig_min_wager' | 'novig_balance'
  | BuyerSkip
export const MAKER_SKIP_WORDS: Record<MakerSkip, string> = {
  hidden_buyer: 'the buyer hides their ID',
  sharp_buyer: 'the buyer is on your sharps list',
  repeat_buyer: 'the buyer kept asking for the same parlay, past your limit',
  blocked_buyer: 'you blocked this buyer',
  novig_unmatched: "a Novig leg is not a game line the engine has matched to Kalshi",
  novig_min_wager: "Novig's smallest stake would risk more than one fill may",
  novig_balance: "the bots' Novig subaccount could not cover it",
  not_sports: 'a leg is not on one NFL or NBA game (other sports, crypto, season long markets)',
  one_game_legs: 'a one game parlay with fewer or more legs than your settings allow',
  one_game_time: 'a one game parlay outside the time you set (before or during the game), or whose start is not known',
  overlap: 'a one game parlay where one leg contains another (two rungs of one stat, a win and a cover, two totals), or a market the app does not know',
  cash: 'your Kalshi cash could not cover it',
  player_prop: 'a leg is a player prop, and props are off in your settings',
  ours_disagrees: "our own chance was further from Kalshi's fair than your settings allow",
  leg_count: 'fewer or more legs than your settings allow',
  leg_may_miss: 'the request lets a leg miss',
  too_old: 'over 15 seconds old by the time we read it',
  six_out: 'the most quotes you allow were already out',
  same_game_unmeasured: 'a same game pair the feed has not measured',
  same_game_3plus: 'a same game combo of three legs or more',
  type_off: 'that kind of combo is switched off in the settings',
  big_shared_game: 'a big parlay with legs sharing a game (they move together)',
  no_book: 'a leg had no two sided book',
  wide_book: "a leg's book was wider than your settings allow",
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
  /one game parlay of/.test(skip) ? 'one_game_legs' : /legs overlap/.test(skip) ? 'overlap' : /its game/.test(skip) ? 'one_game_time' : /player prop/.test(skip) ? 'player_prop' : /miss/.test(skip) ? 'leg_may_miss' : /big parlay/.test(skip) ? 'big_shared_game' : /more than two/.test(skip) ? 'same_game_3plus' : /legs$/.test(skip) ? 'leg_count'
    : /not one NFL/.test(skip) ? 'not_sports' : /not measured/.test(skip) ? 'same_game_unmeasured' : 'type_off'
export const quoteSkip = (skip: string): MakerSkip => /own chance/.test(skip) ? 'ours_disagrees' : /wide/.test(skip) ? 'wide_book' : /long a shot/.test(skip) ? 'long_shot' : 'too_likely'

// ── Novig's combo requests (docs.novig.com/api/rfq, read 2026-12-21) ────
// Novig's price is the chance the parlay wins, what the requester stakes for
// a $1 payout, and the lowest price wins; the maker holds the other side of
// the pot and pays no fee. Prices sit on Novig's grid: 0.001 steps up to
// 0.050, 0.005 steps to 0.945, 0.001 steps to 0.999.
export function novigTickUp(p: number): number | null {
  if (!(p > 0) || p > 0.999) return null
  const step = p <= 0.05 ? 0.001 : p <= 0.945 ? 0.005 : 0.001
  let t = Math.ceil(p / step - 1e-9) * step
  if (p > 0.05 && p < 0.055) t = 0.055
  if (p > 0.945 && t < 0.95) t = 0.95
  t = Math.round(t * 1000) / 1000
  return t >= 0.001 && t <= 0.999 ? t : null
}
// The quote for a Novig request from the same legs, link and margin as a
// Kalshi quote: the lowest price at which holding the other side still keeps
// the margin, rounded up to the grid, and the most stake that risks at most
// `riskUsd` (the maker's collateral is the stake times (1 − price) / price).
export function novigQuote(q: Pick<MakerQuote, 'noKeepC'>, riskUsd: number): { price: number; maxWager: number; worstUsd: number } | null {
  const price = novigTickUp(1 - q.noKeepC / 100)
  if (price === null || price >= 0.999 || !(riskUsd > 0)) return null
  const maxWager = Math.floor((riskUsd * price) / (1 - price) * 100) / 100
  if (!(maxWager > 0)) return null
  return { price, maxWager, worstUsd: novigCollateral(maxWager, price) }
}
// What a stake at a price puts at risk for the maker, and the pot it pays.
export const novigCollateral = (wager: number, price: number): number => Math.round((wager * (1 - price)) / price * 100) / 100
export const novigPot = (wager: number, price: number): number => Math.round((wager / price) * 100) / 100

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
export const comboKind = (legs: { contract: string }[]): string => isOneGame(legs) ? 'one game parlay' : [...new Set(legs.map((l) => legKind(l.contract)))].sort().join(' + ')

export interface MakerFill { games?: string[]; at: number; title: string; kind: string; side: 'yes' | 'no'; contracts: number; priceC: number; costUsd: number; feeUsd: number; pnlUsd: number | null }
export interface MakerFillGroup { kind: string; games?: number; n: number; costUsd: number; feeUsd: number; settled: number; won: number; pnlUsd: number }
export function summarizeFills(fills: MakerFill[]): MakerFillGroup[] {
  const g = new Map<string, MakerFillGroup>()
  const r2 = (x: number): number => Math.round(x * 100) / 100
  for (const f of fills) {
    const x = g.get(f.kind) ?? { kind: f.kind, n: 0, costUsd: 0, feeUsd: 0, settled: 0, won: 0, pnlUsd: 0 }
    x.n++; x.costUsd = r2(x.costUsd + f.costUsd); x.feeUsd = r2(x.feeUsd + f.feeUsd)
    if (f.pnlUsd !== null) { x.settled++; x.pnlUsd = r2(x.pnlUsd + f.pnlUsd); if (f.pnlUsd > 0) x.won++ }
    g.set(f.kind, x)
  }
  // Fills on one game win and lose together, so its games are counted beside them.
  for (const x of g.values()) { const games = new Set(fills.filter((f) => f.kind === x.kind).flatMap((f) => f.games ?? [])); if (games.size) x.games = games.size }
  return [...g.values()].sort((a, b) => b.n - a.n)
}

export interface MakerEvent { at: number; kind: 'seen' | 'skipped' | 'quoted' | 'pulled' | 'accepted' | 'confirmed' | 'declined' | 'filled' | 'checked' | 'error' | 'on' | 'off'; title: string; detail: string }
export interface MakerState {
  // Who has been asking (main/combos/buyers.ts). Null until it is running.
  buyers: BuyersView | null
  account: MakerAccount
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
  // Novig's combo requests, on their own switch (2026-12-21).
  novig: { on: boolean; connected: boolean; problem: string | null; counts: { seen: number; quoted: number; accepted: number; confirmed: number; rejected: number; filled: number } }
}
