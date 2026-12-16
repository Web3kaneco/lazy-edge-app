// One venue's recent record, for the panel a Home card opens (2026-12-11: "click on novig and see recent w/l on that platform and know
// more about the trades recently very easily, same with kalshi"). Read from
// this computer's ledger: settled trades only count toward wins and losses.
import { tradingDay } from './day'

export interface VenueTicket {
  id: string; botName: string; title: string; venue: string; side: 'yes' | 'no'
  filledContracts: number; avgFillC: number | null; feeUsd: number; pnlUsd: number | null
  status: string; createdAt: number; updatedAt?: number; audit?: string[]
}
export interface VenueWindow { label: string; settled: number; won: number; lost: number; pnlUsd: number; stakedUsd: number }
export interface VenueBot { bot: string; settled: number; won: number; pnlUsd: number }
export interface VenueRecord { windows: VenueWindow[]; recent: VenueTicket[]; byBot: VenueBot[]; open: number }

// A credit Kalshi paid (/portfolio/credit_history), and each month's rewards
// beside the combo volume behind them (2026-12-11: "a reward for
// combo maker activity for liquidity, try and measure this"). A reason that
// names a month ("Combo Prop Liquidity Nov 2026") counts for that month;
// otherwise the month it was paid.
export interface KalshiCredit { id: string; type: string; status: string; reason: string; amountUsd: number; at: number }
export interface ComboTicket { botId: string; venue: string; contract: string; legs?: unknown[]; filledContracts: number; avgFillC: number | null; createdAt: number }
export interface RewardMonth { month: string; rewardsUsd: number; reasons: string[]; makerContracts: number; makerUsd: number; takerContracts: number; takerUsd: number; per100Usd: number | null }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const monthOf = (ms: number): string => new Date(ms).toISOString().slice(0, 7)
export function creditMonth(c: Pick<KalshiCredit, 'reason' | 'at'>): string {
  const m = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(20\d\d)\b/.exec(c.reason)
  return m ? `${m[2]}-${String(MONTHS.indexOf(m[1]!) + 1).padStart(2, '0')}` : monthOf(c.at)
}
const isCombo = (t: ComboTicket): boolean => t.venue === 'kalshi' && t.filledContracts > 0 && t.avgFillC !== null && ((t.legs?.length ?? 0) >= 2 || /^KXMVE/.test(t.contract))
export function rewardMonths(credits: KalshiCredit[], tickets: ComboTicket[]): RewardMonth[] {
  const rows = new Map<string, RewardMonth>()
  const row = (month: string): RewardMonth => rows.get(month) ?? (rows.set(month, { month, rewardsUsd: 0, reasons: [], makerContracts: 0, makerUsd: 0, takerContracts: 0, takerUsd: 0, per100Usd: null }), rows.get(month)!)
  for (const c of credits.filter((c) => c.status !== 'failed')) {
    const r = row(creditMonth(c)); r.rewardsUsd = r2(r.rewardsUsd + c.amountUsd); if (!r.reasons.includes(c.reason)) r.reasons.push(c.reason)
  }
  for (const t of tickets.filter(isCombo)) {
    const r = row(monthOf(t.createdAt)); const usd = t.filledContracts * t.avgFillC! / 100
    if (t.botId === 'combo-maker') { r.makerContracts = r2(r.makerContracts + t.filledContracts); r.makerUsd = r2(r.makerUsd + usd) } else { r.takerContracts = r2(r.takerContracts + t.filledContracts); r.takerUsd = r2(r.takerUsd + usd) }
  }
  for (const r of rows.values()) { const vol = r.makerUsd + r.takerUsd; r.per100Usd = vol > 0 && r.rewardsUsd > 0 ? r2(100 * r.rewardsUsd / vol) : null }
  return [...rows.values()].sort((a, b) => b.month.localeCompare(a.month))
}

// Why a trade went to the venue it did (2026-12-11: "why we use
// each service, we search for the lowest price, I would like to see what the
// price comparison was"). Read back from the order's audit, where the router
// writes every venue it weighed: "compared kalshi 55.0c ev 0.86c; novig 55.0c
// ev 1.85c" or "novig:cap $25". EV is after each venue's own fee, so the same
// price can still favour the venue with the lower fee.
export interface VenueOffer { venue: string; c: number | null; evC: number | null; why: string | null }
export interface VenueChoice { chosen: VenueOffer; others: VenueOffer[] }
export function venueChoice(audit: readonly string[] | undefined, venue: string): VenueChoice | null {
  const line = audit?.find((a) => a.startsWith('compared '))
  if (!line) return null
  const offers = line.slice('compared '.length).split('; ').map((part): VenueOffer | null => {
    const priced = /^(\w+) ([\d.]+)c ev (-?[\d.]+)c$/.exec(part)
    if (priced) return { venue: priced[1]!, c: Number(priced[2]), evC: Number(priced[3]), why: null }
    const refused = /^(\w+):(.+)$/.exec(part)
    if (!refused) return null
    // A refusal that names a price ("kalshi:edge 1.2pp", "novig:band 91c") still
    // says the venue had a quote; keep the price where the reason gives one.
    const price = /^band (\d+)c$/.exec(refused[2]!)
    return { venue: refused[1]!, c: price ? Number(price[1]) : null, evC: null, why: refused[2]! }
  }).filter((o): o is VenueOffer => o !== null)
  const chosen = offers.find((o) => o.venue === venue && o.why === null)
  if (!chosen) return null
  return { chosen, others: offers.filter((o) => o !== chosen && o.venue !== 'paper') }
}

// One line for a trade: why this venue. "2c cheaper than Kalshi", "same price,
// lower fee than Kalshi (+1.0c a contract)", "Kalshi not used: Novig cap $25".
const NAMES: Record<string, string> = { kalshi: 'Kalshi', novig: 'Novig', polymarket: 'Polymarket', prophetx: 'ProphetX' }
export function choiceLine(ch: VenueChoice | null): string {
  if (!ch) return 'only venue priced'
  if (!ch.others.length) return 'only venue priced'
  return ch.others.map((o) => {
    const n = NAMES[o.venue] ?? o.venue
    if (o.why !== null) return `${n} ${whyGroup(o.why)}`
    const dc = o.c! - ch.chosen.c!
    const dev = ch.chosen.evC! - o.evC!
    if (Math.abs(dc) >= 0.05) return `${Math.abs(dc).toFixed(1).replace(/\.0$/, '')}c ${dc > 0 ? 'cheaper' : 'dearer'} than ${n} (${n} ${o.c}c)${dc < 0 ? `, lower fee wins by ${dev.toFixed(1)}c` : ''}`
    return `same ${o.c}c as ${n}, lower fee (+${dev.toFixed(1)}c a contract)`
  }).join('; ')
}

// A refusal in plain words, grouped: "edge 1.2pp" and "ev 0.3c" both mean the
// other venue's price left no edge.
export function whyGroup(why: string): string {
  if (/^stale/.test(why)) return 'price was stale'
  if (/^cap /.test(why)) return `cap reached (${why.slice(4)})`
  if (/^(edge|ev|band|gap|book)\b/.test(why)) return 'price had no edge'
  if (/unfunded/.test(why)) return 'not enough cash'
  if (/no key/.test(why)) return 'no key'
  if (/no_ask|no bid/.test(why)) return 'no price'
  return why
}

// Across a venue's trades: how often another venue was also priced, how much
// cheaper this one was, and what choosing it saved after fees, in dollars.
export interface ChoiceSummary { trades: number; compared: number; cheaper: number; sameLowerFee: number; otherBlocked: Record<string, number>; savedUsd: number; avgCheaperC: number | null }
export function choiceSummary(tickets: (VenueTicket & { audit?: string[] })[], venue: string): ChoiceSummary {
  const s: ChoiceSummary = { trades: 0, compared: 0, cheaper: 0, sameLowerFee: 0, otherBlocked: {}, savedUsd: 0, avgCheaperC: null }
  let cheaperSum = 0
  for (const t of tickets.filter((t) => t.venue === venue && t.filledContracts > 0)) {
    s.trades++
    const ch = venueChoice(t.audit, venue)
    if (!ch) continue
    const priced = ch.others.filter((o) => o.why === null)
    for (const o of ch.others.filter((o) => o.why !== null)) { const k = `${NAMES[o.venue] ?? o.venue} ${whyGroup(o.why!)}`; s.otherBlocked[k] = (s.otherBlocked[k] ?? 0) + 1 }
    if (!priced.length) continue
    s.compared++
    const next = priced.reduce((a, b) => (b.evC! > a.evC! ? b : a))
    const dc = next.c! - ch.chosen.c!
    if (dc >= 0.05) { s.cheaper++; cheaperSum += dc } else if (Math.abs(dc) < 0.05) s.sameLowerFee++
    s.savedUsd += (ch.chosen.evC! - next.evC!) * t.filledContracts / 100
  }
  s.savedUsd = r2(s.savedUsd)
  s.avgCheaperC = s.cheaper ? Math.round(10 * cheaperSum / s.cheaper) / 10 : null
  return s
}

const DAY_MS = 86_400_000
const staked = (t: VenueTicket): number => t.avgFillC === null ? 0 : t.filledContracts * t.avgFillC / 100 + (t.feeUsd ?? 0)
const r2 = (x: number): number => Math.round(x * 100) / 100

export function venueRecord(tickets: VenueTicket[], venue: string, now = Date.now(), recentN = 20): VenueRecord {
  const mine = tickets.filter((t) => t.venue === venue && t.filledContracts > 0)
  const settled = mine.filter((t) => t.pnlUsd !== null)
  const today = tradingDay(now)
  const window = (label: string, keep: (t: VenueTicket) => boolean): VenueWindow => {
    const xs = settled.filter(keep)
    return { label, settled: xs.length, won: xs.filter((t) => t.pnlUsd! > 0).length, lost: xs.filter((t) => t.pnlUsd! <= 0).length, pnlUsd: r2(xs.reduce((s, t) => s + t.pnlUsd!, 0)), stakedUsd: r2(xs.reduce((s, t) => s + staked(t), 0)) }
  }
  const windows = [
    window('Today', (t) => tradingDay(t.createdAt) === today),
    window('Last 7 days', (t) => now - t.createdAt < 7 * DAY_MS),
    window('Last 30 days', (t) => now - t.createdAt < 30 * DAY_MS)
  ]
  const bots = new Map<string, VenueBot>()
  for (const t of settled.filter((t) => now - t.createdAt < 7 * DAY_MS)) {
    const b = bots.get(t.botName) ?? { bot: t.botName, settled: 0, won: 0, pnlUsd: 0 }
    b.settled++; if (t.pnlUsd! > 0) b.won++; b.pnlUsd = r2(b.pnlUsd + t.pnlUsd!)
    bots.set(t.botName, b)
  }
  const recent = [...mine].sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt)).slice(0, recentN)
  return { windows, recent, byBot: [...bots.values()].sort((a, b) => b.settled - a.settled), open: mine.filter((t) => t.pnlUsd === null).length }
}
