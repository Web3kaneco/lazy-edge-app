// Why a bot would not take a play, by the gate's name, in plain words. Shared
// by the Board, the Desk and the why explainer.
export const GATES: Record<string, string> = {
  kill_switch: 'The kill switch is on',
  sport_not_enabled: 'Sport is off for this bot',
  lane_not_enabled: 'Lane is off for this bot',
  phase_not_enabled: 'Phase is off for this bot',
  label_never_traded: 'This label is never traded',
  label_not_enabled: 'Label is off for this bot',
  not_measured: 'Not a measured edge',
  no_trigger: 'No game event trigger',
  side_unresolved: 'Could not tell which side to buy, so refused',
  no_reading: 'No price yet',
  min_edge: 'Edge is under your minimum',
  clock_unknown: 'Game clock unreadable',
  overtime: 'Overtime',
  final_seconds: 'Too close to the end',
  quarter_not_enabled: 'Quarter is off for this bot',
  quarter_unknown: 'Quarter unreadable',
  min_chance: 'Chance to hit is under your minimum',
  not_favorite: 'Backs the team the market expects to lose',
  not_our_pick: 'Not our pick: our number has this side losing',
  pick_only: 'Our pick, for bots that buy on our pick',
  favorite_unknown: 'Could not read which team is favored',
  trailing: 'Backs a team further behind than you allow',
  score_unknown: 'Score unreadable',
  position_open: 'Already holds this market',
  game_entered: 'Already entered this game today',
  add_quarter: 'An add outside the quarters this bot adds in',
  add_done: 'Already added to this team today',
  add_price: 'An add priced above what this bot adds at',
  add_edge: 'An add with too little room under our number',
  opposes_position: 'Would bet against a position it holds',
  max_trades_today: 'Daily trade limit reached',
  bot_drawdown: 'Bot hit its daily drawdown stop',
  account_drawdown: 'Account hit its daily drawdown stop',
  no_venue: 'No venue passes',
  no_bankroll: 'No bankroll to size against',
  kelly_zero: 'No edge left after the haircut',
  size_too_small: 'Trade too small to place',
  game_cap: 'Would exceed the per game limit',
  account_exposure: 'Would exceed the account exposure limit',
  agent_declined: 'The agent declined',
  prop_not_top: "Not one of the game's leading players",
  prop_side_off: 'That prop stat and side are switched off for this bot',
  under_edge: "An under outside the bot's edge range for unders",
  under_late: 'An under too far into the quarter for this bot',
  ast_under_room: 'An assist under with the room left this bot skips',
  close_game: 'A spread or prop under in a close 4th quarter',
  max_edge: 'Our number is too far above the price; the market likely knows more',
  pregame_wait: 'Waiting for the last minutes before the start',
  start_unknown: "The game's start time is not known",
  held_by_other_bot: 'Another live bot already holds this bet',
  account_game_cap: 'Your live bots together already hold their share of the account on this game',
  player_stat_entered: 'Already bought this player and stat in this game',
  q1_big_gap: 'A big gap in the first quarter, where they have lost',
  c2_build: 'Priced by a build this test does not count',
  run_only: 'This bot buys comebacks only',
  not_a_run: 'Not a comeback this bot buys',
  run_unknown: 'The comeback cannot be read',
  run_deficit: 'The team is not down by what this bot buys',
  run_cover: 'Teams in this spot come back too rarely for this bot',
  run_not_on: 'The run back is not on yet',
  bot_disabled: 'The bot was switched off or taken out of live',
  terms_not_accepted: 'The terms are not accepted yet',
  prop_line: 'Not the prop line this bot buys',
  stale_numbers: "The player's numbers are too old to trade on"
}

// What a decision line says happened, in words (the brand guide, 2026-12-15:
// no code-style labels on a screen). The engine logs short codes such as
// "skip:min_edge" or "combo_skipped"; the screen shows "Skipped: The edge is
// under the bot's minimum" or "Combo skipped".
const OUTCOMES: Record<string, string> = {
  placed: 'Placed', filled: 'Filled', cancelled: 'Cancelled', rejected: 'Rejected', dry: 'Dry run',
  combo_skipped: 'Combo skipped', combo_waiting: 'Combo waiting', combo_mismatch: 'Combo did not match', combo_failed: 'Combo failed',
  cancel_failed: 'Cancel failed', exit_retry: 'Sell retried', exit_failed: 'Sell failed', exit_unconfirmed: 'Sell not confirmed yet',
  exit_run: 'Sold on the run', exit_follow: 'Following the price to sell', settled_fair: 'Settled at fair',
  reconcile_failed: 'Venue check failed', novig_paused: 'Novig paused', novig_resumed: 'Novig resumed',
  bot_error: 'Bot error', agent_error: 'AI error'
}
export const words = (code: string): string => { const s = code.replace(/_/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1) }
export function outcomeWords(outcome: string): string {
  if (outcome.startsWith('skip')) {
    const gate = outcome.split(':')[1]
    return gate ? `Skipped: ${GATES[gate] ?? words(gate)}` : 'Skipped'
  }
  return OUTCOMES[outcome] ?? words(outcome)
}
// A lane by its plain name, for a tag on a play.
export const LANE_NAMES: Record<string, string> = { MONEYLINE: 'Moneyline', SPREAD: 'Spread', TOTAL: 'Total', TEAM_TOTAL: 'Team total', PROP: 'Player prop', COMBO: 'Combo' }
export const laneName = (lane: string): string => LANE_NAMES[lane] ?? words(lane.toLowerCase())
export const phaseName = (phase: string): string => (phase === 'live' ? 'in game' : phase === 'pregame' ? 'pregame' : phase === 'both' ? 'pregame and in game' : words(phase).toLowerCase())
