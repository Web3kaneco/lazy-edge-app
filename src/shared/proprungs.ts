// Nearest even prop lines (2026-12-05: "we get them late at a higher
// price, do we need to go alternate rungs to get more of an even look").
//
// The props feed gives one line per player and stat, set before the tip, and
// one live chance for it. By Q2 that line has often drifted to 75 to 85c on our
// side, where our chance running 5 to 7 points hot erases the edge and one loss
// takes four wins. Live props bought at 45 to 55c made 7.1% against under 1%
// above 65c (all nights to 4 Dec).
//
// Until the feed gives a chance for every rung (asked of the API
// 2026-12-05), this estimates the rungs next to the feed's line: a normal curve
// for the player's final total, centred on the feed's projected final, with
// its spread set so the curve gives exactly the feed's chance at the feed's
// line. A player whose projection and chance disagree is refused, never
// guessed.
import type { Signal } from './signal'

export const EVEN = {
  // Our side's price, the mid, counted as near even.
  bandLo: 0.38,
  bandHi: 0.62,
  // A rung bought instead must sit tighter than that.
  pickLo: 0.4,
  pickHi: 0.6,
  // Rungs either side of the feed's line that may be estimated.
  maxRungs: 2,
  // Kalshi's book on the rung, yes ask plus no ask less 100, at most.
  maxSpreadC: 6,
  // The feed's chance this close to 50% does not show a spread.
  minAnchorGap: 0.04,
  minLineGap: 0.25,
  // Estimated chances kept inside these.
  minChance: 0.05,
  maxChance: 0.95,
  // The feed serves a live sim tick up to 150 seconds old; another rung is
  // read only from a tick this fresh, and estimated only from the live sim
  // (c2), never the fallback quarter formula (backend reply, 2026-12-05).
  maxTickAgeS: 60
} as const

// Whether a feed play's chance is from a live sim tick fresh enough to read
// another rung from.
export function freshTick(prop: { liveModel?: string | null; pricedAt?: number | null } | undefined, now: number): { ok: true } | { ok: false; why: string } {
  if (!prop?.liveModel || prop.liveModel.toLowerCase() !== 'c2') return { ok: false, why: 'not priced by the live sim' }
  if (prop.pricedAt == null) return { ok: false, why: 'tick time unknown' }
  const age = (now - prop.pricedAt) / 1000
  return age > EVEN.maxTickAgeS ? { ok: false, why: `tick ${Math.round(age)}s old` } : { ok: true }
}

// How old the in game NBA prop numbers were this cycle, and how many passed
// the fresh numbers guard, for the cycle log (2026-12-11: none passed all of
// 12-10 and nothing showed why until the next morning).
export interface PropAges { live: number; fresh: number; boxP50: number | null; boxP90: number | null; pricedP50: number | null; pricedP90: number | null }
export function propAges(signals: { lane?: string; sport?: string; phase?: string; prop?: { liveModel?: string | null; pricedAt?: number | null; statsAt?: number | null } | null }[], now: number): PropAges | null {
  const live = signals.filter((s) => s.lane === 'PROP' && s.sport === 'NBA' && s.phase === 'live' && s.prop)
  if (!live.length) return null
  const q = (xs: number[], p: number): number | null => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]!) }
  const box = live.flatMap((s) => s.prop!.statsAt != null ? [(now - s.prop!.statsAt) / 1000] : [])
  const priced = live.flatMap((s) => s.prop!.pricedAt != null ? [(now - s.prop!.pricedAt) / 1000] : [])
  return { live: live.length, fresh: live.filter((s) => freshNumbers(s.prop!, now).ok).length, boxP50: q(box, 0.5), boxP90: q(box, 0.9), pricedP50: q(priced, 0.5), pricedP90: q(priced, 0.9) }
}

// Fresh numbers only, for every in game NBA prop (2026-12-06).
// Plays priced off a box score 30 seconds or more old lost 15% while fresher
// ones won (nightly, all nights to 4 Dec), and in game props slipped to -1.4%
// in the week to 6 Dec. A prop is traded only on a live sim (c2) chance at
// most 75 seconds old (60 until 2026-12-23), from a box line at most 30 seconds old; the fallback
// quarter formula, or a time the feed does not give, is refused.
// The box limit went from 30s to 45s on 2026-12-12: on 12-11 the box
// was under 30s in a third of live minutes, under 45s in 88%, and props passed
// over at 30 to 40s old would have made about 11c a contract.
// The chance limit went from 60s to 75s on 2026-12-23: the API's live sim
// refreshes about every 30s, but about every 61s in stoppages, so on 12-22
// every chance refused for age was 61 to 74s old, the newest it had (its
// backtests team's reply, and our candidate log); a usable number came a
// median 11s later.
export const FRESH = { maxPricedS: 75, maxBoxS: 45 } as const
export function freshNumbers(prop: { liveModel?: string | null; pricedAt?: number | null; statsAt?: number | null } | undefined, now: number): { ok: true } | { ok: false; why: string } {
  if (!prop?.liveModel || prop.liveModel.toLowerCase() !== 'c2') return { ok: false, why: prop?.liveModel ? `priced by the ${prop.liveModel} fallback, not the live sim` : 'not priced by the live sim' }
  if (prop.pricedAt == null) return { ok: false, why: 'when the chance was worked out is not known' }
  const priced = (now - prop.pricedAt) / 1000
  if (priced > FRESH.maxPricedS) return { ok: false, why: `chance worked out ${Math.round(priced)}s ago, over ${FRESH.maxPricedS}s` }
  if (prop.statsAt == null) return { ok: false, why: 'when the box score was read is not known' }
  const box = (now - prop.statsAt) / 1000
  if (box > FRESH.maxBoxS) return { ok: false, why: `box score ${Math.round(box)}s old, over ${FRESH.maxBoxS}s` }
  return { ok: true }
}

// Standard normal, cumulative and its inverse (Acklam's approximation).
export function normCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z))
  const d = 0.3989422804014327 * Math.exp(-z * z / 2)
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
  return z >= 0 ? 1 - p : p
}
export function normInv(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239]
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572]
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416]
  const lo = 0.02425
  if (p < lo) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1) }
  if (p > 1 - lo) return -normInv(1 - p)
  const q = p - 0.5, r = q * q
  return (((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1)
}

export interface Curve { mean: number; sd: number }
export type CurveResult = { ok: true; curve: Curve } | { ok: false; why: string }

// The curve through the feed's one point: P(final > line) = pOver.
export function curveFrom(line: number, pOver: number, mean: number | null, soFar: number | null): CurveResult {
  if (mean === null || !Number.isFinite(mean)) return { ok: false, why: 'no projected final' }
  const left = mean - (soFar ?? 0)
  if (left < 0.3) return { ok: false, why: 'too little left to project' }
  if (Math.abs(pOver - 0.5) < EVEN.minAnchorGap || Math.abs(line - mean) < EVEN.minLineGap) return { ok: false, why: 'the feed is near 50% at its line, no spread to read' }
  const z = normInv(1 - pOver)
  const sd = (line - mean) / z
  if (!(sd > 0)) return { ok: false, why: `projection ${mean} and the feed's ${Math.round(pOver * 100)}% over ${line} disagree` }
  // A spread far off what a count with this much left can have.
  const most = 3 * Math.sqrt(Math.max(left, 1)) + 1
  if (sd < 0.5 || sd > most) return { ok: false, why: `spread ${sd.toFixed(1)} out of range` }
  return { ok: true, curve: { mean, sd } }
}

export const chanceOver = (floor: number, c: Curve): number => 1 - normCdf((floor - c.mean) / c.sd)

export interface LadderRung { ticker: string; floor: number; yesAsk: number | null; noAsk: number | null }

// One Kalshi rung's mid on a side, from both asks, with its spread in cents.
export function rungMid(r: LadderRung, side: 'yes' | 'no'): { mid: number; spreadC: number } | null {
  if (r.yesAsk === null || r.noAsk === null) return null
  const yesMid = (r.yesAsk + (1 - r.noAsk)) / 2
  const spreadC = Math.round((r.yesAsk + r.noAsk - 1) * 10000) / 100
  return { mid: side === 'yes' ? yesMid : 1 - yesMid, spreadC }
}

// The ticker without its rung: one player's ladder for one stat and game.
export const ladderPrefix = (ticker: string): string => ticker.replace(/-\d+$/, '-')
export const isNearEven = (p: number | null): boolean => p !== null && p >= EVEN.bandLo && p <= EVEN.bandHi

export interface EvenPick { ticker: string; floor: number; side: 'yes' | 'no'; ours: number; mid: number; edgePp: number; exact: boolean }
export type EvenResult = { ok: true; pick: EvenPick } | { ok: false; why: string }

// The rung priced 40 to 60c on either side with the best edge, within two
// rungs of the feed's line. Rungs the count has already passed are settled and
// skipped. When the feed sends its exact ladder (pts_rungs and the like, the
// sim's own runs counted) those chances are used and nothing is estimated;
// otherwise the curve. The backend measured on 14 nights (2026-12-05) that the
// feed's served chance is itself a normal curve on the mean, so this curve,
// fitted through it, reads the other lines the same way the feed would; the
// exact count beats both (Brier 0.1288 against 0.1313, Q4 0.1033 against 0.1131).
export function evenRung(anchor: { line: number; pOver: number; mean: number | null; soFar: number | null; exact?: readonly { line: number; pOver: number }[] | null }, ladder: readonly LadderRung[]): EvenResult {
  const exact = anchor.exact?.length ? anchor.exact : null
  let chance: (floor: number) => number | null
  if (exact) chance = (floor) => exact.find((r) => Math.abs(r.line - floor) < 0.01)?.pOver ?? null
  else {
    const c = curveFrom(anchor.line, anchor.pOver, anchor.mean, anchor.soFar)
    if (!c.ok) return c
    chance = (floor) => chanceOver(floor, c.curve)
  }
  const rungs = [...ladder].filter((r) => anchor.soFar === null || r.floor > anchor.soFar).sort((a, b) => a.floor - b.floor)
  const at = rungs.findIndex((r) => Math.abs(r.floor - anchor.line) < 0.01)
  if (at < 0) return { ok: false, why: `Kalshi lists no open rung at ${anchor.line}` }
  let best: EvenPick | null = null
  let seen = 0
  for (let i = Math.max(0, at - EVEN.maxRungs); i <= Math.min(rungs.length - 1, at + EVEN.maxRungs); i++) {
    if (i === at) continue
    const r = rungs[i]!
    const raw = chance(r.floor)
    if (raw === null) continue
    const over = Math.min(EVEN.maxChance, Math.max(EVEN.minChance, raw))
    for (const side of ['yes', 'no'] as const) {
      const m = rungMid(r, side)
      if (!m || m.spreadC > EVEN.maxSpreadC || m.mid < EVEN.pickLo || m.mid > EVEN.pickHi) continue
      seen++
      const ours = side === 'yes' ? over : 1 - over
      const edgePp = (ours - m.mid) * 100
      if (edgePp > 0 && (!best || edgePp > best.edgePp)) best = { ticker: r.ticker, floor: r.floor, side, ours, mid: m.mid, edgePp, exact: Boolean(exact) }
    }
  }
  if (best) return { ok: true, pick: best }
  return { ok: false, why: seen ? 'no rung near even shows an edge' : 'no rung near even with a tight book' }
}

// The play on the picked rung, made from the feed's play. Kalshi only: no
// other venue lists these rungs.
// How many more a player can get and an under on this line still wins: the
// line rounded up, less what he has, less one. Null when his count is unknown.
export function assistRoom(prop: { line: number; soFar: number | null }): number | null {
  if (prop.soFar == null || !Number.isFinite(prop.line)) return null
  return Math.ceil(prop.line) - prop.soFar - 1
}

export function evenSignal(s: Signal, pick: EvenPick, pOver: number): Signal {
  const over = pick.side === 'yes'
  const stat = s.prop?.stat === 'reb' ? 'rebounds' : s.prop?.stat === 'ast' ? 'assists' : s.prop?.stat === '3pm' ? 'threes' : 'points'
  const gid = s.gameId
  return {
    ...s,
    key: `nba:${gid}:PROP:${pick.ticker}`,
    title: `${s.matchup ?? ''} ${s.prop?.player ?? ''} ${over ? 'over' : 'under'} ${pick.floor} ${stat}`.replace(/\s+/g, ' ').trim(),
    signalType: over ? 'BUY_OVER' : 'BUY_UNDER',
    explicitSide: pick.side,
    ourP: pick.ours,
    marketP: pick.mid,
    edgePp: pick.edgePp,
    quotes: [{ venue: 'kalshi', contract: pick.ticker, side: pick.side, ask: null, askSize: null, priceAgeS: null }],
    why: `${Math.round(pick.ours * 100)}% to go ${over ? 'over' : 'under'} ${pick.floor}${s.prop?.soFar != null ? `, ${s.prop.soFar} so far` : ''}, ${pick.exact ? "the feed's exact chance on this rung" : `estimated from the feed's ${Math.round(pOver * 100)}% over ${s.prop?.line} and its projected ${s.prop?.mean}`}`,
    prop: { ...s.prop!, line: pick.floor, over, estFrom: s.prop?.line ?? null, ...(pick.exact ? { exactRung: true } : {}) }
  }
}

// Each live game's newest box line time (the props rows' updated_at), so the
// app knows the moment a new box score lands (2026-12-12). On 12-11 the box
// was under 30s old in only a third of live minutes, yet it arrives about 25s
// old: the bots ran on an 11 to 21s cycle and mostly read it after it went
// stale. Prop bots now run the moment a new box lands.
export function newestBoxAt(body: unknown): Map<string, number> {
  const out = new Map<string, number>()
  if (!Array.isArray(body)) return out
  for (const g of body as any[]) {
    if (g?.is_pregame !== false || g?.is_final) continue
    let newest = 0
    for (const p of Array.isArray(g.players) ? g.players : []) {
      const t = Date.parse(String(p?.updated_at ?? ''))
      if (Number.isFinite(t) && t > newest) newest = t
    }
    if (newest) out.set(String(g.game_id), newest)
  }
  return out
}
