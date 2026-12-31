import { describe, expect, it } from 'vitest'
import { CANDIDATE_COLUMNS, candidateKey, candidateRow, candidatesCsv, fingerprint, quarterClock } from '../src/shared/candidates'
import { nbaProps } from '../src/main/data/normalize'
import type { Signal } from '../src/shared/signal'

// The backtests team's candidate log spec (2026-12-21). Fake game and player.
const contract = 'KXNBAREB-99JAN01AAABBB-AAAPLAYER1-8'
const prop = (o: Partial<Signal> = {}): Signal => ({
  key: `nba:401909331:PROP:${contract}`, sport: 'NBA', lane: 'PROP', phase: 'live', gameId: '401909331', title: 'AAA @ BBB Player One under 7.5 rebounds',
  signalType: 'BUY_UNDER', explicitSide: 'no', ourP: 0.7, rawP: 0.74, marketP: 0.62, edgePp: 8, label: 'PRICE_GAP', kelly: null, trigger: false, measured: false,
  clock: { period: 3, secondsRemaining: 720 + 252, overtime: false }, quotes: [{ venue: 'kalshi', contract, side: 'no', ask: 0.64, bid: 0.6, askSize: 40, priceAgeS: 0 }],
  prop: { line: 7.5, soFar: 4, over: false, teamLead: 3, player: 'Player One', stat: 'reb', liveModel: 'c2', pricedAt: Date.parse('2099-01-01T01:00:00Z'), statsAt: 0, athleteId: '123', build: 'v14', chanceSource: 'sim_runs' },
  score: { home: 61, away: 58 }, why: null, receivedAt: 0, ...o
})
const book = { bidC: 60, bidSize: null, askC: 64, askSize: 40, at: Date.parse('2099-01-01T01:00:05Z') }
const bot = { name: 'NBA Props', mode: 'live' }
const at = Date.parse('2099-01-01T01:00:06Z')

describe('candidate log (2026-12-21)', () => {
  it('writes the team columns for an in game prop, the served chance and the book', () => {
    const r = candidateRow({ at, signal: prop(), bot, decision: 'min_edge', book })!
    expect(r).toMatchObject({
      logged_at_utc: '2099-01-01T01:00:06.000Z', espn_game_id: '401909331', kalshi_ticker: contract, market: 'prop', player: 'Player One', athlete_id: '123',
      stat: 'rebounds', line: 7.5, side: 'under', contract_side: 'no', quarter: 'Q3', clock: '4:12', home_score: 61, away_score: 58, player_count: 4,
      api_chance: 0.74, api_row_time_utc: '2099-01-01T01:00:00.000Z', live_model: 'c2', c2_build: 'v14', chance_source: 'c2', api_chance_source: 'sim_runs',
      api_mid: 0.62, best_bid_c: 60, best_ask_c: 64, best_ask_size: 40, book_time_utc: '2099-01-01T01:00:05.000Z', bot: 'NBA Props', paper_or_real: 'real',
      decision: 'min_edge', contracts: null, price_paid_c: null
    })
    expect(Object.keys(r)).toEqual([...CANDIDATE_COLUMNS])
  })

  it('marks a rung the bot estimated, and a pregame play, with no live fields', () => {
    const est = candidateRow({ at, signal: prop({ prop: { ...prop().prop!, estFrom: 6.5 } }), bot, decision: 'bought', book })!
    expect(est).toMatchObject({ chance_source: 'estimated', api_chance: 0.7 })
    const pre = candidateRow({ at, signal: prop({ phase: 'pregame', clock: null }), bot: { name: 'P', mode: 'paper' }, decision: 'price_band', book: null })!
    expect(pre).toMatchObject({ chance_source: 'pregame', quarter: null, clock: null, home_score: null, player_count: null, best_ask_c: null, paper_or_real: 'paper' })
  })

  it('covers NBA game lines and leaves out other sports and combos', () => {
    const ml = candidateRow({ at, signal: prop({ lane: 'MONEYLINE', prop: undefined, quotes: [{ venue: 'kalshi', contract: 'KXNBAGAME-99JAN01AAABBB-BBB', side: 'yes', ask: 0.55, askSize: 10, priceAgeS: 0 }] }), bot, decision: 'bought', book, contracts: 9, paidC: 55 })!
    expect(ml).toMatchObject({ market: 'moneyline', side: 'yes', player: null, contracts: 9, price_paid_c: 55 })
    expect(candidateRow({ at, signal: prop({ sport: 'NFL' }), bot, decision: 'x', book })).toBeNull()
    expect(candidateRow({ at, signal: prop({ lane: 'COMBO' }), bot, decision: 'x', book })).toBeNull()
  })

  it('counts a change in the chance or the book, not in the clock or the times', () => {
    const a = candidateRow({ at, signal: prop(), bot, decision: 'min_edge', book })!
    const later = candidateRow({ at: at + 9000, signal: prop({ clock: { period: 3, secondsRemaining: 900, overtime: false } }), bot, decision: 'min_edge', book: { ...book, at: at + 9000 } })!
    expect(fingerprint(later)).toBe(fingerprint(a))
    expect(candidateKey('NBA Props', later)).toBe(candidateKey('NBA Props', a))
    expect(fingerprint(candidateRow({ at, signal: prop({ rawP: 0.75 }), bot, decision: 'min_edge', book })!)).not.toBe(fingerprint(a))
    expect(fingerprint(candidateRow({ at, signal: prop(), bot, decision: 'min_edge', book: { ...book, askC: 65 } })!)).not.toBe(fingerprint(a))
  })

  // 12-23: a million rows were full by 9:04 PM ET, every basket rewriting every rung.
  it('does not count a basket, a size or minutes, and writes a settings refusal once a quarter', () => {
    const a = candidateRow({ at, signal: prop(), bot, decision: 'min_edge', book })!
    const basket = candidateRow({ at, signal: prop({ score: { home: 63, away: 58 }, prop: { ...prop().prop!, minutes: 25 } }), bot, decision: 'min_edge', book: { ...book, askSize: 7, bidC: 59 } })!
    expect(fingerprint(basket)).toBe(fingerprint(a))
    const off = (o: Partial<Signal>, askC: number) => fingerprint(candidateRow({ at, signal: prop(o), bot, decision: 'quarter_not_enabled', book: { ...book, askC } })!)
    expect(off({ rawP: 0.5 }, 40)).toBe(off({}, 64))
    expect(off({ clock: { period: 4, secondsRemaining: 600, overtime: false } }, 64)).not.toBe(off({}, 64))
  })

  it('with no edge, writes again only when the edge crosses 5 points', () => {
    const at64 = (rawP: number, askC = 64) => fingerprint(candidateRow({ at, signal: prop({ rawP }), bot, decision: 'min_edge', book: { ...book, askC } })!)
    expect(at64(0.62)).toBe(at64(0.61)) // -2 and -3
    expect(at64(0.62, 63)).toBe(at64(0.62)) // a cent on the ask, still no edge
    expect(at64(0.58)).not.toBe(at64(0.62)) // -6 crosses -5
    expect(at64(0.66)).not.toBe(at64(0.62)) // now above the ask
    expect(at64(0.66)).not.toBe(at64(0.67)) // above the ask, every point counts
  })

  it('reads the clock left in the quarter', () => {
    expect(quarterClock({ period: 4, secondsRemaining: 75, overtime: false })).toBe('1:15')
    expect(quarterClock({ period: 1, secondsRemaining: 2880, overtime: false })).toBe('12:00')
    expect(quarterClock({ period: 5, secondsRemaining: 100, overtime: true })).toBeNull()
  })

  it('writes a CSV with the team header and quotes a comma', () => {
    const r = candidateRow({ at, signal: prop({ prop: { ...prop().prop!, player: 'One, Jr.' } }), bot, decision: 'bought', book })!
    const csv = candidatesCsv([r])
    expect(csv.split('\n')[0]).toBe(CANDIDATE_COLUMNS.join(','))
    expect(csv).toContain('"One, Jr."')
  })

  it('opens feed text that looks like a formula with a quote mark, and leaves numbers alone', () => {
    const r = candidateRow({ at, signal: prop({ prop: { ...prop().prop!, player: '=HYPERLINK("x")', build: '-v14' } }), bot, decision: 'bought', book, contracts: -1 })!
    const csv = candidatesCsv([r])
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
    expect(csv).toContain(",'-v14,")
    expect(csv).toContain(',-1,')
  })

  it("carries the feed row's score onto an NBA prop", () => {
    const s = nbaProps([{ game_id: '401909331', home_team: 'POR', away_team: 'DEN', period: 3, clock: '6:00', is_pregame: false, home_score: 70, away_score: 64,
      players: [{ player_name: 'Sam Shooter', team: 'POR', availability: null, projection: 18, current_rebounds: 4, market_line: null, ast_market_line: null, '3pm_market_line': null,
        reb_market_line: 7.5, reb_likelihood_over: 0.3, reb_projected_final: 6.4, live_model: 'c2' }] }], 0).signals[0]!
    expect(s.score).toEqual({ home: 70, away: 64 })
  })

  it('logs minutes played, and c2 rest of game minutes and rate once the feed sends them', () => {
    const row = (extra: Record<string, unknown>) => nbaProps([{ game_id: '401909331', home_team: 'POR', away_team: 'DEN', period: 3, clock: '6:00', is_pregame: false,
      players: [{ player_name: 'Sam Shooter', team: 'POR', availability: null, projection: 18, current_rebounds: 4, minutes_played: 22, market_line: null, ast_market_line: null, '3pm_market_line': null,
        reb_market_line: 7.5, reb_likelihood_over: 0.3, reb_projected_final: 6.4, live_model: 'c2', ...extra }] }], 0).signals[0]!
    const served = candidateRow({ at, signal: row({ rest_min_proj: 11.5, reb_rate_per_min_proj: 0.21 }), bot, decision: 'min_edge', book })!
    expect(served).toMatchObject({ minutes_played: 22, rest_min_proj: 11.5, rate_per_min_proj: 0.21 })
    expect(candidateRow({ at, signal: row({}), bot, decision: 'min_edge', book })).toMatchObject({ minutes_played: 22, rest_min_proj: null, rate_per_min_proj: null })
  })
})
