// Where a bot prices and, when live, trades (the owner, 2026-11-20): a bot's mode
// is the only switch between practice and real money, and the venues follow
// the keys the user has saved. A venue with no key can never be chosen, so a
// live bot cannot be left pointing at nowhere by one wrong chip.
import type { AccountSettings, BotSettings, VenueId } from './schema'

export type RealVenue = Exclude<VenueId, 'paper'>
export const REAL_VENUES: readonly RealVenue[] = ['kalshi', 'polymarket', 'novig']
export const VENUE_NAMES: Record<RealVenue, string> = { kalshi: 'Kalshi', polymarket: 'Polymarket', novig: 'Novig' }
// Venues a bot uses only when it names them (the owner, 2026-12-02: Novig went live
// the night its orders were built, so no bot reaches it by default).
export const OPT_IN_VENUES: readonly RealVenue[] = ['novig']

// The real venues the bot names that have a key, or every keyed venue when it
// names none that do, leaving out the opt in venues. Empty only when no key
// is saved at all.
export function botVenues(bot: Pick<BotSettings, 'market'>, keyed: readonly RealVenue[]): RealVenue[] {
  const chosen = REAL_VENUES.filter((v) => bot.market.venues.includes(v) && keyed.includes(v))
  if (chosen.some((v) => !OPT_IN_VENUES.includes(v))) return chosen
  const rest = REAL_VENUES.filter((v) => keyed.includes(v) && !OPT_IN_VENUES.includes(v))
  // Naming only Novig still keeps the other keyed venues, so a prop with no
  // Novig market is bought where it is listed: Novig is an extra, never a
  // switch that silently stops the bot.
  return [...rest, ...chosen]
}

// Novig as Home's top row shows it, before Novig is a venue bots trade on:
// whether keys are saved, which environment, what kind of key, the balance
// and, when the last read failed, why in plain words.
export interface NovigReading {
  configured: boolean
  environment: 'paper' | 'production'
  kind: 'trading' | 'management' | null
  balanceUsd: number | null
  subaccounts: number
  error: string | null
  at: number | null
}

export interface VenueReading {
  configured: boolean
  balanceUsd: number | null
}

// Why a live bot that is switched on cannot place a real order right now, in
// plain words, or null when nothing stands in its way. Paper bots and bots
// that are off have nothing to report.
export function liveProblem(
  bot: Pick<BotSettings, 'enabled' | 'mode' | 'market' | 'size'>,
  account: Pick<AccountSettings, 'killSwitch'>,
  venues: Partial<Record<RealVenue, VenueReading>>
): string | null {
  if (!bot.enabled || bot.mode !== 'live') return null
  if (account.killSwitch) return 'The kill switch is on, so no real order is sent until you release it.'
  // The venues are read once the engine runs; before that nothing is known.
  if (!REAL_VENUES.some((v) => venues[v])) return null
  const keyed = REAL_VENUES.filter((v) => venues[v]?.configured)
  const use = botVenues(bot, keyed)
  if (!use.length) return 'No Kalshi or Polymarket key is saved, so this bot has nowhere to send an order. Add one on the Keys screen.'
  const funded = use.filter((v) => (venues[v]?.balanceUsd ?? null) !== null && venues[v]!.balanceUsd! >= bot.size.minTradeUsd)
  if (funded.length) return null
  const names = use.map((v) => VENUE_NAMES[v]).join(' or ')
  const unread = use.every((v) => venues[v]?.balanceUsd === null || venues[v]?.balanceUsd === undefined)
  return unread
    ? `Your ${names} balance has not been read yet, so nothing is sent until it is. Start the engine, or check the key on the Keys screen.`
    : `Your ${names} balance is under the $${bot.size.minTradeUsd} smallest trade, so nothing can be sent.`
}
