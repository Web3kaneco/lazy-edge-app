// The API's NFL slips and same game pairs under our rules, for the NFL slips
// bot and the combo picker alike (2026-12-03: "same rules"), so both
// see the same chance on the same slip and differ only in who presses Buy.
//
// Each slip's legs are mapped to Kalshi's rungs (shared/nflcombos.ts), each
// leg's live ask is read, each leg's chance goes through ruleChance
// (shared/parlays.ts), and the slip's chance is priced again by the API on
// those chances, so the legs moving together still count. A slip with a leg
// past 20 points of gap, a leg with no rung or no ask, or a chance the API
// will not price is left out, with why.
import { kalshiGameCode, kalshiRungs, mapLeg, NFL_PROP_SERIES, nflSlips, type KalshiRung, type MappedLeg, type Slip } from '@shared/nflcombos'
import { nflPriceBody, pricedApart, PRICED_APART, pricedChance, ruleChance, type PickLeg, type RecordShift } from '@shared/parlays'
import { lazyedge } from '../data/lazyedge'
import { HttpError } from '../data/http'
import type { NflMarketMap } from '../data/normalize'
import type { KalshiVenue } from '../venues/kalshi'

// The Kalshi game code for an NFL game still to kick off, or null.
export function nflGameCodeFrom(maps: Record<string, NflMarketMap>, gameId: string, now = Date.now()): string | null {
  const m = maps[gameId]
  if (!m) return null
  const kick = m.kickoff ? Date.parse(m.kickoff) : NaN
  if (!Number.isFinite(kick) || kick <= now || ['IN_PROGRESS', 'HALFTIME', 'FINAL'].some((s) => String(m.status ?? '').toUpperCase().includes(s))) return null
  return kalshiGameCode(m.kalshi_moneyline_home ?? m.kalshi_moneyline_away)
}

export interface RuledSlip {
  slip: Slip
  legs: MappedLeg[]
  // Each leg's chance under our rules, in order, and what cut it.
  notes: string[][]
  legsPriceC: number
  // Our chance every leg hits, priced together on the ruled chances.
  chance: number
  edgePp: number
}
export interface SkippedSlip { slip: Slip; outcome: 'unmapped' | 'no_price' | 'rules' | 'unpriced'; why: string; legs?: MappedLeg[]; fault?: string }

// Why a price call gave no chance, in words. A refusal and an outage looked the
// same until 2026-12-30, so about 1,000 refusals of our own request went unseen.
export function priceFault(err: unknown): string {
  if (err instanceof HttpError) return err.status < 500 && err.status !== 429 ? `the API refused the request (${err.status}: ${err.body.replace(/\s+/g, ' ').slice(0, 120)})` : `the API could not answer (${err.status})`
  return `no answer from the API (${(err as Error).message.slice(0, 80)})`
}

// The API's answer for one set of chances, kept ten minutes: the bot asks
// every two minutes and the picker on every refresh. No answer at all is asked
// again after one minute.
const priced = new Map<string, { at: number; p: number | null; fault: string | null; keepMs: number }>()
export async function slipChance(legs: Pick<PickLeg, 'player' | 'stat' | 'over' | 'line' | 'gameId' | 'ourP'>[]): Promise<{ p: number | null; fault: string | null }> {
  const body = nflPriceBody(legs as PickLeg[])
  const key = JSON.stringify(body)
  const hit = priced.get(key)
  if (hit && Date.now() - hit.at < hit.keepMs) return hit
  let p: number | null = null
  let fault: string | null = null
  let keepMs = 10 * 60_000
  try {
    const answer = await lazyedge.nflParlayPrice(body)
    if (pricedApart(answer, legs)) { fault = PRICED_APART; keepMs = 15_000 }
    else {
      p = pricedChance(answer)
      if (p === null) fault = 'the API answered with no chance for these legs'
    }
  } catch (err) {
    fault = priceFault(err)
    if (!fault.includes('refused')) keepMs = 60_000
  }
  const out = { at: Date.now(), p, fault, keepMs }
  priced.set(key, out)
  if (priced.size > 500) priced.delete(priced.keys().next().value!)
  return out
}

export async function ruledSlips(o: {
  body: unknown
  // The Kalshi game code for an API game id, or null once it has started.
  gameCode: (gameId: string) => string | null
  kalshi: KalshiVenue
  record: RecordShift
  // Slips of these sizes only; the likeliest first, up to `limit` priced.
  sizes?: number[]
  limit: number
  bookSlot?: () => Promise<void>
  // The picker's Show filtered out: each leg on the feed's own chance, uncut.
  // The bot never passes it.
  raw?: boolean
}): Promise<{ total: number; ruled: RuledSlip[]; skipped: SkippedSlip[] }> {
  const slips = nflSlips(o.body).filter((s) => !o.sizes || o.sizes.includes(s.legs.length))
  const skipped: SkippedSlip[] = []
  // Read every event the slips need, once.
  const rungs = new Map<string, KalshiRung[]>()
  for (const s of slips) for (const l of s.legs) {
    const code = o.gameCode(l.gameId)
    const series = NFL_PROP_SERIES[l.stat]
    if (!code || !series || rungs.has(`${series}-${code}`)) continue
    const markets = await o.kalshi.eventMarkets(`${series}-${code}`)
    if (markets) rungs.set(`${series}-${code}`, kalshiRungs(`${series}-${code}`, markets))
  }
  const mapped: { s: Slip; legs: MappedLeg[] }[] = []
  for (const s of slips) {
    const legs: MappedLeg[] = []
    let why = ''
    for (const l of s.legs) {
      const m = mapLeg(l, o.gameCode(l.gameId), (e) => rungs.get(e))
      if (!m.leg) { why = `${l.player} ${l.side.toLowerCase()} ${l.line} ${l.stat}: ${m.why}`; break }
      legs.push(m.leg)
    }
    if (!why && new Set(legs.map((l) => l.contract)).size !== legs.length) why = 'two legs on the same Kalshi market'
    if (why) { skipped.push({ slip: s, outcome: 'unmapped', why }); continue }
    mapped.push({ s, legs })
  }
  const ruled: RuledSlip[] = []
  // Live prices for the likeliest slips only, so a week of pairs does not
  // become hundreds of book reads.
  for (const { s, legs } of mapped.sort((a, b) => b.s.chance - a.s.chance).slice(0, o.limit)) {
    let stop: SkippedSlip | null = null
    const notes: string[][] = []
    for (let i = 0; i < legs.length && !stop; i++) {
      const l = legs[i]!
      await o.bookSlot?.()
      const q = await o.kalshi.quote(l.contract, l.side).catch(() => null)
      if (!q || q.ask === null) { stop = { slip: s, outcome: 'no_price', why: `${l.title} has no live ask on Kalshi`, legs }; break }
      l.askC = Math.round(q.ask * 100)
      const c = o.raw ? { p: l.ourP, gapPp: l.ourP * 100 - l.askC, notes: ["the feed's own chance, not cut by our rules"] } : ruleChance(l.ourP, l.askC, o.record)
      if ('refuse' in c) { stop = { slip: s, outcome: 'rules', why: `${l.title}: ${c.refuse}`, legs }; break }
      l.ourP = c.p
      l.edgePp = c.p * 100 - l.askC
      notes.push(c.notes)
    }
    if (stop) { skipped.push(stop); continue }
    const games = new Set(legs.map((l) => kalshiGameCode(l.contract)))
    const legsPriceC = Math.round(legs.reduce((p, l) => p * (l.askC / 100), 1) * 10000) / 100
    // Priced together by the API on our ruled chances; legs on different
    // games multiply if it cannot, legs on one game are left out.
    const apiLegs = legs.map((l, i) => ({ player: s.legs[i]!.player, stat: s.legs[i]!.stat, over: l.side === 'yes', line: l.floor, gameId: s.legs[i]!.gameId, ourP: l.ourP }))
    const together = await slipChance(apiLegs)
    const chance = together.p ?? (games.size === legs.length ? legs.reduce((p, l) => p * l.ourP, 1) : null)
    if (chance === null) { skipped.push({ slip: s, outcome: 'unpriced', why: `these legs could not be priced together: ${together.fault}`, legs, ...(together.fault ? { fault: together.fault } : {}) }); continue }
    // Measured against what an informed maker would charge, the legs one by
    // one times the same lift the chance carries (shared/parlays.ts parlayOf).
    const multiplied = legs.reduce((p, l) => p * l.ourP, 1)
    const lift = multiplied > 0 ? Math.max(1, chance / multiplied) : 1
    ruled.push({ slip: s, legs, notes, legsPriceC, chance, edgePp: chance * 100 - legsPriceC * lift })
  }
  return { total: slips.length, ruled, skipped }
}
