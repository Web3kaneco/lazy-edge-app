// Combos, market first (2026-12-04: "we want to eliminate some risk
// in these and find an edge").
//
// Kalshi's prop prices have graded honest and our own leg chances have not,
// so each leg's chance here is Kalshi's mid, never our number. The one edge
// looked for is the link: how much more often two legs hit together than the
// market's chances multiplied, as the simulation measured it, trusted in full
// (2026-12-07: makers price the whole link plus about 2c, and the pairs shown
// hit 9 of 14). A combo is worth the legs' mids multiplied times that link; a
// quote up to MF.fairBandC over that is a fair price and Buy is offered, one
// MF.minBuyEdgePp under it after the fee is an edge, and above the band needs
// Buy anyway.
//
// Pairs must make sense for the player ("I like the correlated, but
// only if it makes sense"): points with threes for a shooter, points with
// rebounds for a big, points with his team winning for one of its top two
// scorers, both legs near the line and neither all but implying the other.
// And lower risk over big payouts: a fair chance of at least 25%.
//
// Pure, so the picker, the screen and the tests read the same numbers.

export const MF = {
  // The share of the measured link trusted. Half at first ("half
  // of it"), the whole link from 2026-12-07 ("Yes make that
  // change", after makers' quotes sat within about 2c of the full link).
  linkTrust: 1,
  // A quote up to this many cents over what the combo is worth is a fair
  // price ("a priced right combo is not a bad thing").
  fairBandC: 2,
  // Legs near the player's line: Kalshi's mid between these, and a book no
  // wider than maxSpreadC.
  minLegMid: 0.3,
  maxLegMid: 0.7,
  maxSpreadC: 6,
  // Where the feed says how far a leg sits from the main line: at most one rung.
  maxRungOffset: 1,
  // The lowest fair chance a combo may show with: about 3 to 1 or less.
  minChance: 0.25,
  // A quote this far under fair, after the fee, in points, is an edge.
  minBuyEdgePp: 2,
  // The simulation runs with both legs hit, and the nested share.
  minBoth: 50,
  nestedShare: 0.98,
  // A shooter: Kalshi has him at least this likely to make 2+ threes. A big:
  // at least this likely to grab 6+ rebounds. A top scorer: top two on his
  // team by our points projection.
  shooterMid: 0.45,
  bigMid: 0.45,
  bigRung: 6,
  topScorers: 2,
  // A maker's usual ask is read from at least this many of the trader's own
  // quotes of the same kind.
  minQuotes: 3,
  // Before that record, makers are taken to charge the whole measured link
  // and a little more: on 6 Dec five NFL receiver pairs were quoted at 1.48
  // to 1.55 times the legs, their full link plus 1 to 3 cents.
  priorMargin: 1.04
} as const

// What a maker will likely ask, in cents: the trader's own usual ratio for
// this kind of pair, or before that the full link plus a margin.
export function makerEstimateC(legsC: number, lift: number, ratio: number | null): { c: number; from: 'record' | 'prior' } {
  return ratio !== null ? { c: r2(legsC * ratio), from: 'record' } : { c: r2(legsC * Math.max(1, lift) * MF.priorMargin), from: 'prior' }
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null)
const r2 = (x: number): number => Math.round(x * 100) / 100
export const takerFee = (p: number): number => 0.07 * p * (1 - p)
const key = (name: string): string => name.toLowerCase().replace(/[^a-z]/g, '')

export const linkUsed = (lift: number): number => 1 + MF.linkTrust * (Math.max(1, lift) - 1)

// The legs' market chances multiplied, times the link trusted, never above the
// likelier leg.
export function fairChance(mids: number[], lift: number): number {
  const product = mids.reduce((a, p) => a * p, 1)
  return Math.min(product * linkUsed(lift), ...mids)
}

// The most counted a fair price for a combo, in cents: what it is worth plus
// the fair band. Above it, Buy needs Buy anyway.
export function maxPriceC(fair: number): number {
  return r2(Math.max(0, fair * 100 + MF.fairBandC))
}

// A price with an edge, in cents: fair less the fee less the bar.
export function edgePriceC(fair: number): number {
  return r2(Math.max(0, fair * 100 - takerFee(fair) * 100 - MF.minBuyEdgePp))
}

// How a quote sits against what the combo is worth.
export function priceVerdict(priceC: number, fair: number): 'edge' | 'fair' | 'over' {
  return priceC <= edgePriceC(fair) ? 'edge' : priceC <= maxPriceC(fair) ? 'fair' : 'over'
}

// One side's mid and spread from its book.
export function sideMid(q: { ask: number | null; bid?: number | null } | null): { mid: number; spreadC: number } | null {
  if (!q || q.ask === null || q.bid === null || q.bid === undefined || !(q.ask > 0 && q.ask < 1) || !(q.bid > 0 && q.bid <= q.ask)) return null
  return { mid: (q.ask + q.bid) / 2, spreadC: r2((q.ask - q.bid) * 100) }
}

// ── The pairs feed, read for market first ────────────────────────────────
// `offset` is how many rungs the leg sits from the player's main line, signed
// (sim v42, 5 Dec: rung_offset_a and rung_offset_b on each pair; null on a
// team win leg or when the feed does not send it).
// `ours` is Lazy Edge's own chance of the leg's side, where the feed sends it.
export interface MfLeg { ticker: string; side: 'yes' | 'no'; label: string; rung: number | null; offset: number | null; mid: number | null; askC: number | null; bidC: number | null; ours?: number | null }
export interface MfRow {
  key: string
  type: string
  why: string
  player: string
  team: string
  gameId: string
  matchup: string
  startsAt: number | null
  lift: number
  nBoth: number | null
  legs: MfLeg[]
  // Lazy Edge's own chance both hit, priced together, where the feed sends it.
  leJoint?: number
}

const cents = (v: unknown): number | null => { const x = num(v); return x === null ? null : x <= 1 ? r2(x * 100) : x }
export function mfRows(body: unknown): MfRow[] {
  const b = body as any
  const rows: any[] = Array.isArray(b) ? b : Array.isArray(b?.combos) ? b.combos : []
  const out: MfRow[] = []
  for (const r of rows) {
    const lift = num(r?.lift)
    const legs: MfLeg[] = (Array.isArray(r?.legs) ? r.legs : []).map((l: any, i: number) => {
      // YES legs until sim v43, which sends both-NO pairs with a side column:
      // read on the leg, else on the row.
      const side: 'yes' | 'no' = String(l?.side ?? r?.side ?? 'yes').toLowerCase() === 'no' ? 'no' : 'yes'
      const yesMid = num(l?.kalshi_mid)
      return {
        ticker: typeof l?.ticker === 'string' ? l.ticker : '', side, label: String(l?.label ?? l?.ticker ?? ''), rung: num(l?.rung),
        offset: num(l?.rung_offset) ?? num(r?.[`rung_offset_${i === 0 ? 'a' : 'b'}`]),
        mid: yesMid === null ? null : side === 'yes' ? yesMid : 1 - yesMid, askC: cents(l?.kalshi_ask), bidC: cents(l?.kalshi_bid),
        ours: num(l?.ours)
      }
    })
    if (legs.length !== 2 || lift === null || !(lift > 0) || legs.some((l) => !l.ticker)) continue
    const tip = Date.parse(String(r?.tip ?? ''))
    out.push({
      key: legs.map((l) => `${l.ticker}:${l.side}`).sort().join('+'), type: String(r?.type ?? ''), why: String(r?.why ?? ''),
      player: String(r?.player ?? ''), team: String(r?.team ?? ''), gameId: String(r?.game_id ?? ''), matchup: String(r?.matchup ?? ''),
      startsAt: Number.isFinite(tip) ? tip : null, lift, nBoth: num(r?.n_both), legs
    })
  }
  return out
}

// What the feeds say about each player, for whether a pair makes sense.
export interface PlayerFacts { shooter: Set<string>; big: Set<string>; topScorer: Set<string> }
export function playerFacts(rows: MfRow[], props: unknown): PlayerFacts {
  const shooter = new Set<string>(), big = new Set<string>(), topScorer = new Set<string>()
  for (const r of rows) for (const l of r.legs) {
    if (l.side !== 'yes' || l.mid === null || l.rung === null) continue
    if (/^KXNBA3PT-/.test(l.ticker) && l.rung >= 2 && l.mid >= MF.shooterMid) shooter.add(key(r.player))
    if (/^KXNBAREB-/.test(l.ticker) && l.rung >= MF.bigRung && l.mid >= MF.bigMid) big.add(key(r.player))
  }
  // Top two on each team by our points projection.
  for (const g of Array.isArray(props) ? props as any[] : []) {
    const byTeam = new Map<string, { name: string; proj: number }[]>()
    for (const p of Array.isArray(g?.players) ? g.players : []) {
      const proj = num(p?.projection)
      if (proj === null || !p?.player_name || /\bOUT\b|INACTIVE/i.test(String(p?.availability ?? ''))) continue
      const t = String(p?.team ?? '')
      byTeam.set(t, [...(byTeam.get(t) ?? []), { name: String(p.player_name), proj }])
    }
    for (const list of byTeam.values()) list.sort((a, b) => b.proj - a.proj).slice(0, MF.topScorers).forEach((x) => topScorer.add(key(x.name)))
  }
  return { shooter, big, topScorer }
}

// Whether the link makes sense for this player, in words for the card.
export function pairSense(r: Pick<MfRow, 'type' | 'player'>, facts: PlayerFacts): { ok: boolean; why: string } {
  const k = key(r.player)
  if (r.type === 'P_p3') return facts.shooter.has(k) ? { ok: true, why: `${r.player} is a shooter, so a big scoring night comes with more threes` } : { ok: false, why: `${r.player} is not a regular shooter (Kalshi has him under ${Math.round(MF.shooterMid * 100)}% for 2+ threes)` }
  if (r.type === 'P_pr') return facts.big.has(k) ? { ok: true, why: `${r.player} is a big, so a big night tends to bring both points and boards` } : { ok: false, why: `${r.player} is not a big (Kalshi has him under ${Math.round(MF.bigMid * 100)}% for ${MF.bigRung}+ rebounds)` }
  if (r.type === 'G_pw') return facts.topScorer.has(k) ? { ok: true, why: `${r.player} is one of his team's top two scorers, so his big night and a win go together` } : { ok: false, why: `${r.player} is not one of his team's top two scorers` }
  return { ok: false, why: `a kind of pair not checked yet (${r.type || 'unknown'})` }
}

// NFL pairs (2026-12-06): the feed sends only kinds whose link passed this
// season's check (use_rho above 0), each a football reason legs move
// together: one receiver's catches and yards, or a quarterback's yards with
// his own pass catcher's. Any other kind is left out until it is named here.
export function nflPairSense(type: string, players: string[], words: string): { ok: boolean; why: string } {
  const [a, b] = players
  if (/^P1/.test(type) && a) return { ok: true, why: `${a}'s catches and yards rise together: more catches, more yards` }
  if (/^T1/.test(type) && a && b) return { ok: true, why: `${b} catches ${a}'s passes, so a big passing day lifts both` }
  return { ok: false, why: `a kind of NFL pair not checked yet (${words || type || 'unknown'})` }
}

// ── A maker's usual ask, from the trader's own quotes ────────────────────
// Every price asked for is kept on the trader's computer: what the legs cost
// one by one, the link, what fair was, and what the best maker asked.
export interface QuoteRecord { at: number; kind: string; legsC: number; lift: number; fairC: number; quoteC: number }
export function makerRatio(history: QuoteRecord[], kind: string, now = Date.now()): { ratio: number; n: number } | null {
  const xs = history.filter((q) => q.kind === kind && q.legsC > 0 && q.quoteC > 0 && now - q.at < 30 * 86_400_000).map((q) => q.quoteC / q.legsC).sort((a, b) => a - b)
  if (xs.length < MF.minQuotes) return null
  return { ratio: r2(xs[Math.floor(xs.length / 2)]!), n: xs.length }
}

// ── One pair, priced ─────────────────────────────────────────────────────
export interface MfPriced {
  // Kalshi's mids multiplied, fair with the link trusted, the legs' asks
  // multiplied (the least a coherent quote can be), the most worth paying,
  // and what makers usually ask when the trader's record says.
  market: number
  fair: number
  legsC: number
  maxC: number
  // What makers likely ask: from the trader's own quotes, or the prior.
  makerC: number
  makerFrom: 'record' | 'prior'
}
export type MfVerdict = { ok: true; priced: MfPriced } | { ok: false; why: string; priced?: MfPriced }

// A pair at its books: each leg near the line with a tight book, fair at
// least MF.minChance, never nested.
// `limits` is the trader's combo risk (shared/parlays.ts COMBO_RISK): the
// legs' price band and the chance floor; without it, the low risk ones.
export function pricePair(r: Pick<MfRow, 'lift' | 'nBoth'> & { legs?: Pick<MfLeg, 'offset'>[] }, books: ({ mid: number; spreadC: number; askC: number } | null)[], ratio: number | null, limits?: { minChance: number; legLo: number; legHi: number }): MfVerdict {
  const lo = limits?.legLo ?? MF.minLegMid, hi = limits?.legHi ?? MF.maxLegMid, floor = limits?.minChance ?? MF.minChance
  if (r.nBoth !== null && r.nBoth < MF.minBoth) return { ok: false, why: `too few simulation runs with both legs (${r.nBoth})` }
  // The feed's own main line, where it says (sim v42): on it or one rung off.
  const off = r.legs?.find((l) => l.offset !== null && Math.abs(l.offset) > MF.maxRungOffset)
  if (off) return { ok: false, why: `a leg ${Math.abs(off.offset!)} rungs from the player's main line` }
  if (books.some((b) => b === null)) return { ok: false, why: 'a leg has no two sided Kalshi book' }
  const bs = books as { mid: number; spreadC: number; askC: number }[]
  const wide = bs.find((b) => b.spreadC > MF.maxSpreadC)
  if (wide) return { ok: false, why: `a leg's book is ${wide.spreadC}c wide, over ${MF.maxSpreadC}c` }
  const far = bs.find((b) => b.mid < lo || b.mid > hi)
  const mids = bs.map((b) => b.mid)
  const market = mids.reduce((a, p) => a * p, 1)
  const fair = fairChance(mids, r.lift)
  const legsC = r2(bs.reduce((a, b) => a * (b.askC / 100), 1) * 100)
  const maker = makerEstimateC(legsC, r.lift, ratio)
  const priced: MfPriced = { market, fair, legsC, maxC: maxPriceC(fair), makerC: maker.c, makerFrom: maker.from }
  if (far) return { ok: false, why: `a leg is priced ${Math.round(far.mid * 100)}c, away from the player's line (${Math.round(lo * 100)} to ${Math.round(hi * 100)}c)`, priced }
  if (market * r.lift >= MF.nestedShare * Math.min(...mids)) return { ok: false, why: 'nested: one leg all but implies the other', priced }
  if (fair < floor) return { ok: false, why: `fair chance ${(fair * 100).toFixed(1)}%, under the ${Math.round(floor * 100)}% floor`, priced }
  return { ok: true, priced }
}

// The card's sentence: what the market says, what the link adds, the most
// worth paying, and what makers have asked.
export function mfWords(p: MfPriced, lift: number, quotes = 0): string {
  const pc = (x: number): string => `${(x * 100).toFixed(1)}%`
  const maker = p.makerFrom === 'record'
    ? `Makers have asked about ${p.makerC.toFixed(1)}c for pairs like this (your last ${quotes} quotes).`
    : `Makers likely ask about ${p.makerC.toFixed(1)}c: they usually charge for the whole link and a little more. Your own quotes take over after ${MF.minQuotes}.`
  return `Kalshi says ${pc(p.market)} for both, multiplied. They move together (lift ${lift.toFixed(2)}, counted in full), so ${pc(p.fair)}. A fair price is up to ${p.maxC.toFixed(1)}c; ${edgePriceC(p.fair).toFixed(1)}c or less is an edge after the fee. ${maker}`
}

// Whether a pair is worth a price check: the maker's likely ask at or under
// what it is worth.
export const worthPricing = (p: Pick<MfPriced, 'makerC' | 'maxC'>): boolean => p.makerC <= p.maxC
