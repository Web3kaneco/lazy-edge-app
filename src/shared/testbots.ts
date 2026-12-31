// Paper test bots the app adds once, switched on, for a test set with the
// API's backtests team. Each is added a single time (settings.ts seedTestBots):
// one the user deletes or changes stays as the user left it.
import { BotSettings } from './schema'

// Second half unders (2026-12-24, the backtests team's spec). On 372 of last season's
// games the rule made about 6.5c a contract after the fee; this season's
// early numbers are weaker, so it runs on paper, unchanged, for 100 games.
//   1. In game NBA player props on points, rebounds, assists or threes:
//      overs switched off, and any other stat is refused because its side
//      cannot be read while sides are off.
//   2. From the start of the 3rd quarter to 3:00 left in the 4th, no overtime.
//   3. Our chance on the under 3+ points above Kalshi's ask, before the fee
//      (the API's own chance, no haircut).
//   4. The book 6c wide or less, its middle 5 to 95c.
//   5. c2 build v16, the chance at most 75s old (the fresh number rule every
//      in game prop already meets, with its 45s box score limit).
// One entry per player and stat a game, the first look that passes, the
// biggest gap first; 10 contracts every time, held to the end. Every other
// filter is off, the game cap included.
export const SECOND_HALF_UNDERS_ID = 'bot-second-half-unders'
export function secondHalfUnders(): BotSettings {
  return BotSettings.parse({
    id: SECOND_HALF_UNDERS_ID,
    name: 'NBA Second Half Unders',
    enabled: true,
    mode: 'paper',
    decider: { kind: 'rules' },
    market: {
      sports: ['NBA'],
      lanes: ['PROP'],
      phase: 'live',
      quarters: ['Q3', 'Q4'],
      labels: ['PRICE_GAP'],
      venues: ['kalshi'],
      propTopPlayers: null,
      propSidesOff: ['PTS over', 'REB over', 'AST over', '3PM over'],
      propLine: 'api'
    },
    entry: {
      minEdgePp: 3,
      maxEdgePp: null,
      minEvCents: 0,
      edgeHaircut: 1,
      priceBandC: [1, 99],
      maxPriceAgeS: 180,
      requireTrigger: false,
      measuredOnly: false,
      minChancePct: { pregame: 0, Q1: 0, Q2: 0, Q3: 0, Q4: 0 },
      maxTrailing: { Q1: null, Q2: null, Q3: null, Q4: null },
      favoritesOnly: false,
      basis: 'edge',
      run: null,
      pickGapPp: null,
      maxSpreadC: 6,
      midBandC: [5, 95],
      c2Build: 'v16',
      pregameWindowMin: null,
      underEdgePp: null,
      underFirstMin: null,
      astUnderRoomOff: null,
      closeQ4Within: null,
      number: 'api',
      orderType: 'take',
      bidRestS: 300,
      joinC: 1
    },
    size: {
      kellyMultiplier: 0.25,
      bankrollUsd: 0,
      maxTradeUsd: 10,
      minTradeUsd: 1,
      maxContracts: 10,
      maxGameEquityPct: 1,
      sizing: 'flat',
      doubleOnTrends: false,
      fixedContracts: 10,
      noGameCap: true
    },
    exit: { mode: 'hold', targetC: 10, afterMin: 15, atQuarterEnd: false, runWithin: 3, runStop: 5 },
    combo: { legs: 2, maxPerDay: 5, only: false, source: 'built', apiLegs: [2, 3, 4] },
    guards: {
      noEntryFinalS: 180,
      noOvertime: true,
      onePositionPerMarket: true,
      noOpposingBets: false,
      oneEntryPerGame: false,
      onePerPlayerStat: true,
      add: null,
      autoCancelS: 120,
      maxDailyDrawdownUsd: 10000,
      maxTradesPerDay: 1000
    },
    pollS: 15
  })
}
