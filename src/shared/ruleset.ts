// The measured defaults (decision 16). Shipped inside the executable so the app
// works offline, refreshed from the API when it can be reached, and always
// overridden by the user's own settings. Each number cites where it was earned
// in the Lazy Edge server engine so a change can be argued with evidence rather than taste.
import type { AccountSettings, BotSettings } from './schema'

export const RULESET_VERSION = '2026-10-24.1'

export const FEES = {
  // Server engine: taker fee 0.07 * C * p * (1 - p), raw, verified against
  // 28 real fills on 2026-08-31.
  kalshiTakerCoef: 0.07,
  // Maker fee was 25% of taker on KXMLBGAME and 0 on KXMLBTOTAL. The
  // conservative 25% is the default, never a guess of zero.
  kalshiMakerRate: 0.25,
  // Polymarket's CLOB charges no trading fee on most markets. A per market
  // fee rate, when the venue reports one, wins over this.
  polymarketFeeRate: 0
} as const

export const DEFAULT_ACCOUNT: AccountSettings = {
  killSwitch: false,
  venues: {
    paper: { startingBalanceUsd: 1000 },
    kalshi: { environment: 'production' },
    polymarket: { accountType: 'email' }
  },
  accountDailyDrawdownUsd: 50, // the server engine default
  accountMaxOpenExposureUsd: 200,
  accountMaxGamePct: 0.1,
  novigMaxOpenUsd: 25,
  // Off until the user sets it: up 20%, then cash out on a 5 point give back.
  profitLock: { enabled: false, watch: 'live', upPct: 20, trailPct: 5 }
}

export function defaultBot(id: string, name: string): BotSettings {
  return {
    id,
    name,
    enabled: false, // the user switches every bot on themselves (decision 12)
    mode: 'paper',
    decider: { kind: 'rules' },
    market: {
      sports: ['NBA', 'NFL'], // NBA is the core product
      lanes: ['MONEYLINE', 'SPREAD', 'TOTAL'],
      phase: 'both',
      quarters: ['Q1', 'Q2', 'Q3', 'Q4'],
      labels: ['PRICE_GAP', 'MEASURED'],
      venues: [],
      propTopPlayers: null,
      propSidesOff: [],
      propLine: 'api'
    },
    entry: {
      minEdgePp: 5, // the server engine default
      maxEdgePp: null,
      underEdgePp: null,
      underFirstMin: null,
      astUnderRoomOff: null,
      closeQ4Within: null,
      number: 'honest',
      minEvCents: 0.5, // MLB_MIN_EV_C
      edgeHaircut: 0.5, // MLB_EDGE_HAIRCUT, the 811 fill forensic
      priceBandC: [25, 75], // the hot plays work
      maxPriceAgeS: 180, // the API's own freshness rule
      requireTrigger: false,
      measuredOnly: false,
      minChancePct: { pregame: 0, Q1: 0, Q2: 0, Q3: 0, Q4: 0 },
      maxTrailing: { Q1: null, Q2: null, Q3: null, Q4: null },
      favoritesOnly: false,
      basis: 'edge',
      run: null,
      pickGapPp: null,
      maxSpreadC: null,
      midBandC: null,
      c2Build: null,
      pregameWindowMin: 15,
      orderType: 'take',
      bidRestS: 300,
      joinC: 1
    },
    size: {
      kellyMultiplier: 0.25, // the strategy plan's kelly_fraction default
      bankrollUsd: 0,
      maxTradeUsd: 10, // MLB_MAX_TRADE_USD
      minTradeUsd: 1, // MLB_MIN_TRADE_USD
      maxContracts: 100,
      maxGameEquityPct: 0.35, // MLB_MAX_GAME_EQUITY_PCT, the 255 contract weeks
      sizing: 'kelly',
      doubleOnTrends: false,
      fixedContracts: null,
      noGameCap: false
    },
    // Held to settlement until the user picks an exit; +10c is the scalp target.
    exit: { mode: 'hold', targetC: 10, afterMin: 15, atQuarterEnd: false, runWithin: 3, runStop: 5 },
    // Used only with COMBO in the lanes.
    combo: { legs: 2, maxPerDay: 5, only: false, source: 'built', apiLegs: [2, 3, 4] },
    guards: {
      noEntryFinalS: 90, // the overtime wipeout
      noOvertime: true,
      onePositionPerMarket: true, // the backtest harness
      noOpposingBets: true, // the 2026-11-14 ledger audit: both moneylines, both sides of one rung
      oneEntryPerGame: false,
      onePerPlayerStat: false,
      add: null,
      autoCancelS: 120, // the server engine default
      maxDailyDrawdownUsd: 50, // the server engine default
      maxTradesPerDay: 40
    },
    pollS: 15
  }
}
