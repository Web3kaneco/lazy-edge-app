// Why a bot took a play or passed on it, as a sentence a person can read
// (2026-12-31). The rules write short codes and figures ("min_edge",
// "-0.50pp < 0pp"); those stay in the ledger for grading, and every screen
// reads them through here. A detail this file does not know is shown as it is,
// after the check's own name, never dropped or guessed at.
import { GATES, words } from './gatewords'
import { VENUE_NAMES } from './venues'
import type { PlayTags } from './signal'
import type { PlayRules } from './review'

const n1 = (x: number): string => String(Math.round(x * 10) / 10)
const pts = (x: number): string => `${n1(x)} ${n1(x) === '1' ? 'point' : 'points'}`
const usd = (x: number): string => `$${x.toFixed(2)}`
const venueName = (v: string): string => (v === 'paper' ? 'Paper' : VENUE_NAMES[v as keyof typeof VENUE_NAMES] ?? words(v))

// A detail read with a pattern, or null when it is not in that shape.
type Reader = [RegExp, (...m: string[]) => string]
const READERS: Record<string, Reader[]> = {
  min_edge: [[/^(-?[\d.]+)pp < (-?[\d.]+)pp$/, (e, need) => {
    const edge = Number(e), min = Number(need)
    const now = Math.abs(edge) < 0.05 ? 'The price is the same as our number' : edge < 0 ? `The price is ${pts(-edge)} higher than our number` : `Our number is only ${pts(edge)} above the price`
    return min > 0 ? `${now}; this bot needs ours to be ${pts(min)} above` : now
  }]],
  max_edge: [[/^our ([\d.]+)% is ([\d.]+) points above ([\d.]+)c, over ([\d.]+)$/, (our, gap, price, most) =>
    `Our ${our}% is ${pts(Number(gap))} above the ${price}c price, past this bot's limit of ${most}; the market likely knows more`]],
  q1_big_gap: [[/^Q1, our ([\d.]+)% is ([\d.]+) points above ([\d.]+)c/, (our, gap, price) =>
    `First quarter, and our ${our}% is ${pts(Number(gap))} above the ${price}c price; gaps that big have lost this early`]],
  min_chance: [[/^([\d.]+)% < ([\d.]+)%$/, (our, need) => `Our chance is ${our}%; this bot needs ${need}%`]],
  not_our_pick: [[/^([\d.]+)% to pay out$/, (p) => `We give this side ${p}%, so it is not our pick`]],
  not_favorite: [[/^([\d.]+)% to win$/, (p) => `The market gives this team ${p}% to win; this bot backs favorites only`]],
  trailing: [[/^down (\d+), most allowed (\d+)$/, (d, most) => `The team is down ${d}; this bot allows ${most} at most`]],
  final_seconds: [
    [/^(\d+)s left$/, (s) => `Only ${Number(s) >= 120 ? `${n1(Number(s) / 60)} minutes` : `${s} seconds`} left in the game, too late for this bot`],
    [/^unknown/, () => 'The time left in the game is not known']
  ],
  close_game: [
    [/^the 4th quarter with the game within (\d+); skipped within (\d+)$/, (lead, most) => `Fourth quarter and the score is ${lead === '0' ? 'tied' : `within ${lead}`}; this bot skips these when it is within ${most}`],
    [/^the 4th quarter, and the score is not known$/, () => 'Fourth quarter, and the score is not known']
  ],
  quarter_not_enabled: [[/^(Q[1-4]|OT)$/, (q) => `This bot does not buy in ${q === 'OT' ? 'overtime' : q}`]],
  stale_numbers: [
    [/^box score (\d+)s old, over (\d+)s$/, (s, most) => `The player's box score was ${s} seconds old; the limit is ${most}`],
    [/^chance worked out (\d+)s ago, over (\d+)s$/, (s, most) => `Our chance was worked out ${s} seconds ago; the limit is ${most}`]
  ],
  under_edge: [[/^under at (-?[\d.]+) points over ([\d.]+)c, unders only ([\d.]+) to ([\d.]+)$/, (gap, price, lo, hi) =>
    `Our number is ${pts(Math.abs(Number(gap)))} ${Number(gap) < 0 ? 'below' : 'above'} the ${price}c price on this under; this bot buys unders at ${lo} to ${hi}`]],
  under_late: [[/^([\d.]+) minutes into the quarter, unders only in the first ([\d.]+)$/, (at, most) => `${at} minutes into the quarter; this bot buys unders only in the first ${most}`]],
  ast_under_room: [[/^(-?\d+) more assists and the under still wins; skipped at (\d+) to (\d+)$/, (room, lo, hi) =>
    `The player could add ${room} more ${room === '1' ? 'assist' : 'assists'} and the under still wins; this bot skips assist unders with ${lo} to ${hi} to spare`]],
  prop_not_top: [
    [/^ranked (\d+) in the game, top (\d+) only$/, (r, top) => `Number ${r} in the game by projected points; this bot trades the top ${top}`],
    [/^no projection/, () => 'The player has no projection, so cannot be ranked in the game']
  ],
  prop_side_off: [[/^(?!stat or side)(.+)$/, (side) => `${side} is switched off for this bot`]],
  pregame_wait: [[/^starts in (-?\d+) min, enters in the last (\d+)$/, (m, window) => `Starts in ${m} minutes; this bot buys in the last ${window}`]],
  player_stat_entered: [[/^already bought (.+) on this game$/, () => 'Already bought this player and stat in this game']],
  position_open: [[/./, () => 'This bot already holds this bet']],
  opposes_position: [[/./, () => 'This bot already holds the other side of this']],
  held_by_other_bot: [[/^(.+?) already holds this (?:bet|pick) with real money/, (bot) => `${bot} already holds this bet with real money`]],
  game_entered: [[/^(\d+) entry today$/, () => 'This bot already bought on this game today']],
  add_quarter: [[/^(.+), adds only in (.+)$/, (q, list) => `${q === 'quarter unknown' ? 'The quarter is not known' : `It is ${q}`}; this bot adds to a bet only in ${list}`]],
  add_done: [[/./, () => 'This bot already added to its bet on this game today']],
  add_price: [[/^([\d.]+)c, adds only at ([\d.]+)c or less$/, (p, most) => `It costs ${p}c now; this bot adds only at ${most}c or less`]],
  add_edge: [[/^our ([\d.]+)% is (-?[\d.]+) points above ([\d.]+)c, adds need ([\d.]+)$/, (our, gap, price, need) => `Our ${our}% is ${Number(gap) < 0 ? `${pts(-Number(gap))} below` : `only ${pts(Number(gap))} above`} the ${price}c price; adding needs ${need}`]],
  bot_drawdown: [[/^(-?[\d.]+)$/, (x) => `This bot is ${Number(x) < 0 ? `down ${usd(-Number(x))}` : `at ${usd(Number(x))}`} today and hit its daily stop`]],
  account_drawdown: [[/^(-?[\d.]+)$/, (x) => `Your account is ${Number(x) < 0 ? `down ${usd(-Number(x))}` : `at ${usd(Number(x))}`} today and hit its daily stop`]],
  game_cap: [[/^\$([\d.]+) \+ \$([\d.]+) > \$([\d.]+)$/, (has, more, cap) => `This bot has $${has} on this game; $${more} more would pass its $${cap} limit`]],
  account_game_cap: [[/^every bot together: \$([\d.]+) \+ \$([\d.]+) > \$([\d.]+)/, (has, more, cap) => `Your live bots together have $${has} on this game; $${more} more would pass your $${cap} limit`]],
  account_exposure: [[/^\$([\d.]+)$/, (x) => `Your open trades would reach $${x}, past your account limit`]],
  size_too_small: [
    [/^(\d+) contracts at ([\d.]+)c is \$([\d.]+), \$(-?[\d.]+) available$/, (n, p, want, have) => `${n} contracts at ${p}c cost $${want} and only $${have} is available`],
    [/^\$(-?[\d.]+) at ([\d.]+)c$/, (have, p) => `$${have} does not buy one contract at ${p}c`]
  ],
  kelly_zero: [[/./, () => 'After the safety cut there is no edge left to size a bet on']],
  run_deficit: [[/^down (-?\d+), buys down (\d+) to (\d+)$/, (d, lo, hi) => `${Number(d) < 0 ? `The team is ahead by ${-Number(d)}` : d === '0' ? 'The score is tied' : `The team is down ${d}`}; this bot buys teams down ${lo} to ${hi}`]],
  run_cover: [[/^gets back within 3 (\d+)% of the time, under (\d+)%$/, (p, need) => `Teams in this spot get back within 3 points ${p}% of the time; this bot needs ${need}%`]],
  run_not_on: [[/^cut (-?\d+) points in the last 3 minutes, needs (\d+)$/, (cut, need) => `The team has cut ${cut} points in the last 3 minutes; this bot needs ${need}`]]
}

// One venue's reason for not taking the order, from the router's short text.
function venueReason(venue: string, why: string): string {
  const v = venueName(venue)
  const m = (re: RegExp): string | null => why.match(re)?.[1] ?? null
  let x: string | null
  if ((x = m(/^ev (-?[\d.]+)c$/)) !== null) return Number(x) < 0 ? `At ${v}'s price this loses about ${n1(-Number(x)) === '0' ? 'nothing or a little' : `${n1(-Number(x))}c`} a contract after the fee` : `At ${v}'s price only ${n1(Number(x))}c a contract is left after the fee, under this bot's minimum`
  if ((x = m(/^edge (-?[\d.]+)pp$/)) !== null) return Number(x) < 0 ? `${v}'s price is ${pts(-Number(x))} higher than our number` : `Our number is only ${pts(Number(x))} above ${v}'s price, under this bot's minimum`
  if ((x = m(/^gap (-?[\d.]+)pp under/)) !== null) return `Our number is ${Number(x) < 0 ? `${pts(-Number(x))} below` : `only ${pts(Number(x))} above`} ${v}'s price; this bot needs ${pts(Number(m(/under ([\d.]+)pp$/) ?? 0))}`
  if ((x = m(/^band ([\d.]+)c$/)) !== null) return `${v}'s price of ${x}c is outside this bot's price range`
  if ((x = m(/^book (\d+)c wide$/)) !== null) return `${v}'s buy and sell prices are ${x}c apart, too far for this bot`
  if ((x = m(/^middle ([\d.]+)c$/)) !== null) return `The middle of ${v}'s prices, ${x}c, is outside this bot's range`
  if ((x = m(/^cap (\$[\d.]+)$/)) !== null) return `Your ${x} limit on ${v} is full`
  if (why === 'stale') return `${v}'s price was too old to trade on`
  if (why === 'no_ask') return `Nobody is selling this on ${v}`
  if (why.startsWith('no bid')) return `Nobody is buying this on ${v}, so its price cannot be trusted`
  if (why === 'unfunded') return `Not enough cash on ${v}`
  if (why === 'no key') return `No ${v} key is in use for this bot`
  if (why === 'side_conflict') return `${v} lists this from the other side`
  return `${v}: ${why}`
}

function noVenue(detail: string): string | null {
  const parts = detail.split(/, (?=(?:kalshi|novig|polymarket|paper):)/).map((p) => p.match(/^(kalshi|novig|polymarket|paper):(.*)$/s))
  if (!parts.length || parts.some((p) => !p)) return null
  const all = parts.map((p) => ({ venue: p![1]!, why: p![2]!.trim() })).filter((p) => p.why !== 'paper prices off Kalshi')
  // A venue with no key or no cash is not the news when another venue was
  // really looked at.
  const looked = all.filter((p) => p.why !== 'no key' && p.why !== 'unfunded' && p.why !== 'side_conflict')
  const say = looked.length ? looked : all
  return say.length ? [...new Set(say.map((p) => venueReason(p.venue, p.why)))].join('. ') : null
}

// Why a bot passed on a play, with the figures that decided it.
export function skipWords(gate: string | null, detail = ''): string {
  if (!gate) return detail || 'Passed'
  if (gate === 'no_venue') { const v = noVenue(detail); if (v) return v }
  for (const [re, say] of READERS[gate] ?? []) {
    const m = detail.match(re)
    if (m) return say(...m.slice(1))
  }
  const name = GATES[gate] ?? words(gate)
  return detail && detail !== gate ? `${name}: ${detail}` : name
}

// What a line on Home says under Detail: a skip in words, anything else as the
// engine wrote it.
export function detailWords(outcome: string, detail: string): string {
  return outcome.startsWith('skip:') ? skipWords(outcome.slice(5), detail) : detail
}

export interface TakenPlay {
  limitPriceC: number
  avgFillC: number | null
  filledContracts: number
  evCents: number
  legs?: unknown[]
  play?: Pick<PlayTags, 'ourP'>
  rules?: PlayRules
  add?: boolean
}

// Why a bot took a play, from what it wrote down when it bought: our chance,
// the price, what it needed, and what is at stake. A combo says its own reason
// on the ticket, and a ticket from before these were kept says nothing here.
export function takeWords(t: TakenPlay): string[] {
  const ourP = t.play?.ourP
  if (t.legs?.length || ourP === null || ourP === undefined) return []
  const price = t.avgFillC ?? t.limitPriceC
  const our = ourP * 100
  const gap = our - price
  const out: string[] = []
  const cost = t.filledContracts > 0 ? `it cost ${n1(price)}c` : `the price was ${n1(price)}c`
  const room = Math.abs(gap) < 0.05 ? 'the same as our number' : gap > 0 ? `${pts(gap)} under our number` : `${pts(-gap)} over our number`
  out.push(`${t.rules?.basis === 'pick' ? 'This is our pick. ' : ''}We gave it ${n1(our)}% to win and ${cost}, ${room}.${t.rules && t.rules.basis !== 'pick' && t.rules.minEdgePp > 0 ? ` This bot needs ${pts(t.rules.minEdgePp)}.` : ''}`)
  if (t.add) out.push('It added to a bet this bot already held on the game.')
  out.push(t.evCents > 0 ? `After the fee we expected about ${n1(t.evCents)}c a contract.` : 'After the fee we expected about nothing on it.')
  if (t.filledContracts > 0) out.push(`${t.filledContracts} ${t.filledContracts === 1 ? 'contract' : 'contracts'}: ${usd((t.filledContracts * price) / 100)} to win ${usd((t.filledContracts * (100 - price)) / 100)}, before the fee.`)
  return out
}
