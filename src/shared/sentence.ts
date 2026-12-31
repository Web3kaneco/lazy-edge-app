// A bot in one plain sentence, the first line of its card (the simple app
// plan, 2026-11-21): what it buys, when, at what price, how much, and how it
// gets out. Built from the settings themselves, so it can never say something
// the bot does not do.
import { NBA_PROP_SIDES, NFL_PROP_SIDES, type BotSettings } from './schema'

const LANES: Record<string, string> = { MONEYLINE: 'moneylines', SPREAD: 'spreads', TOTAL: 'totals', TEAM_TOTAL: 'team totals', PROP: 'player props', COMBO: 'combos' }
const list = (xs: string[]): string => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`)
const usd = (n: number): string => `$${Number.isInteger(n) ? n : n.toFixed(2)}`

const STAT_NAME: Record<string, string> = { PTS: 'point', REB: 'rebound', AST: 'assist', '3PM': 'three', 'RUSH YDS': 'rushing yard', 'REC YDS': 'receiving yard', CATCHES: 'catch', 'PASS YDS': 'passing yard' }
const sideName = (s: string): string => s.replace(/^(.*) (over|under)$/, (_, stat: string, side: string) => `${STAT_NAME[stat] ?? stat} ${side}s`)

export function botSentence(b: BotSettings): string {
  const sports = list(b.market.sports)
  const comboOnly = b.combo.only && b.market.lanes.includes('COMBO')
  const phase = b.market.phase === 'pregame' ? 'before the game' : b.market.phase === 'live' ? 'in game' : 'before and during the game'
  const inGame = b.market.phase !== 'pregame'
  const quarters = inGame && b.market.quarters.length < 4 ? `, in ${list(b.market.quarters)} only` : ''
  const props = b.market.lanes.includes('PROP')
  const top = props && b.market.propTopPlayers !== null ? `, on the top ${b.market.propTopPlayers} players in each game` : ''
  // Only the sides of a sport the bot trades are listed.
  const sidesOff = b.market.propSidesOff.filter((s) => (b.market.sports.includes('NBA') && (NBA_PROP_SIDES as readonly string[]).includes(s)) || (b.market.sports.includes('NFL') && (NFL_PROP_SIDES as readonly string[]).includes(s)))
  const off = props && sidesOff.length ? `, never ${list(sidesOff.map(sideName))}` : ''
  const even = props && inGame && b.market.propLine === 'even' ? ', in game props only on lines near even' : ''
  const unders = even + (props && b.entry.underEdgePp ? `, unders only at an edge of ${b.entry.underEdgePp[0]} to ${b.entry.underEdgePp[1]} points` : '')
    + (props && b.entry.underFirstMin !== null && b.market.phase !== 'pregame' ? `, in game unders only in the first ${b.entry.underFirstMin} minutes of a quarter` : '')
    + (props && b.entry.astUnderRoomOff && b.market.phase !== 'pregame' && !b.market.propSidesOff.includes('AST under') ? `, no assist unders with ${b.entry.astUnderRoomOff[0]} to ${b.entry.astUnderRoomOff[1]} more to spare` : '')
  const closeWhat = [b.market.lanes.includes('SPREAD') ? 'spreads' : null, props ? 'prop unders' : null].filter(Boolean) as string[]
  const close = b.entry.closeQ4Within !== null && inGame && b.market.sports.includes('NBA') && closeWhat.length && b.market.quarters.includes('Q4')
    ? `, no NBA ${list(closeWhat)} in a 4th quarter within ${b.entry.closeQ4Within} points` : ''

  let what: string
  if (comboOnly) {
    const sizes = [...b.combo.apiLegs].sort()
    const legs = sizes.length === 3 ? '' : ` of ${list(sizes.map(String))} legs`
    what = b.combo.source === 'api'
      ? `Buys the API's ${sports} combos${legs} as they are, up to ${b.combo.maxPerDay} a day`
      : b.combo.source === 'mixed'
        ? `Builds ${b.combo.legs} leg NBA and NFL combos from LazyEdge's measured legs, at or under fair, up to ${b.combo.maxPerDay} a day`
        : `Builds ${b.combo.legs} leg ${sports} combos from its own plays, up to ${b.combo.maxPerDay} a day`
  } else {
    const lanes = list(b.market.lanes.map((l) => LANES[l] ?? l.toLowerCase()))
    what = `${b.entry.basis === 'pick' ? 'Buys our pick on' : 'Trades'} ${sports} ${lanes} ${phase}${quarters}${top}${off}${unders}${close}${b.entry.number === 'api' ? ", on the API's own chance" : ''}`
  }

  const floors = (inGame ? (['Q1', 'Q2', 'Q3', 'Q4'] as const).filter((q) => b.market.quarters.includes(q)) : []).map((q) => b.entry.minChancePct[q])
  const pre = b.market.phase !== 'live' ? [b.entry.minChancePct.pregame] : []
  const chances = [...pre, ...floors]
  const chance = chances.length && chances.every((c) => c === chances[0]) && chances[0]! > 0 ? `${chances[0]}% or more to hit` : null
  const edge = comboOnly && b.combo.source === 'api' ? null
    : b.entry.basis === 'pick'
      ? (b.entry.pickGapPp !== null ? `when our chance is ${b.entry.pickGapPp} points above the price` : null)
      : `when our chance beats the price by ${b.entry.minEdgePp}${b.entry.maxEdgePp !== null ? ` to ${b.entry.maxEdgePp}` : ''} points`
  const when = [edge, chance].filter(Boolean)
  const [lo, hi] = b.entry.priceBandC
  const price = `priced ${lo}c to ${hi}c`
  const window = b.market.phase !== 'live' && b.entry.pregameWindowMin !== null && !comboOnly ? `, in the last ${b.entry.pregameWindowMin} minutes before the start` : ''

  const money = b.size.sizing === 'flat'
    ? b.size.doubleOnTrends ? `${usd(b.size.maxTradeUsd)} a trade, ${usd(b.size.maxTradeUsd * 2)} on a proven trend` : `${usd(b.size.maxTradeUsd)} a trade`
    :`Up to ${usd(b.size.maxTradeUsd)} a trade, sized by Kelly`
  const exit = b.exit.mode === 'hold' ? 'held to the end'
    : b.exit.mode === 'follow' ? 'sold once our number falls to the market price'
    : b.exit.mode === 'run' ? `sold once the team is back within ${b.exit.runWithin} points, or ${b.exit.runStop} further behind`
    : b.exit.mode === 'time' ? `sold after ${b.exit.afterMin} minutes${b.exit.atQuarterEnd ? ' or at the end of the quarter' : ''}`
      : `sold once it is up ${b.exit.targetC}c`

  const a = b.guards.add
  const adds = a && inGame && !comboOnly ? ` Adds once a game to a team it holds, in ${list(a.quarters)}, at ${a.maxPriceC}c or less and ${a.minEdgePp}+ points under our number, up to ${usd(a.maxUsd)}.` : ''
  const first = `${what}${when.length ? `, ${when.join(' and ')}` : ''}, ${price}${window}.`
  return `${first} ${money.charAt(0).toUpperCase()}${money.slice(1)}, ${exit}.${adds}`
}
