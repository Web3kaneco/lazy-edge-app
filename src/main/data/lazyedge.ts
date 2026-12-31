// The Lazy Edge API, read only. Every number a bot trades comes from here; the
// app computes nothing the API already publishes.
import { API_BASE } from '../config'
import { vault } from '../store/vault'
import { HttpError, requestJson } from './http'

export class PlanInactiveError extends Error {}
export class NotSignedInError extends Error {}

export async function api<T = any>(path: string, query: Record<string, string | number | boolean | undefined> = {}, post?: unknown): Promise<T> {
  const key = vault.get('lazyedge.apiKey')
  if (!key) throw new NotSignedInError('No LazyEdge API key yet. Add one in Settings, Keys.')
  const qs = Object.entries(query)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&')
  try {
    // A POST here only prices; it places nothing. 10s and one retry (was 15s
    // and two, so one hung read could hold the engine about 46s): the props
    // slate's slowest 1 in 100 reads took 3.6s from 12-20 to 12-23.
    return await requestJson<T>(`${API_BASE}${path}${qs ? `?${qs}` : ''}`, { headers: { Authorization: `Bearer ${key}` }, timeoutMs: 10_000, retries: 1, ...(post !== undefined ? { method: 'POST', body: post } : {}) })
  } catch (err) {
    // A 402 means the plan is not active right now; the same key works again
    // as soon as it is (agent guide, Account).
    if (err instanceof HttpError && err.status === 402) throw new PlanInactiveError('Your LazyEdge plan is not active')
    if (err instanceof HttpError && err.status === 401) throw new NotSignedInError('LazyEdge refused the saved API key. Paste a new one in Settings, Keys.')
    throw err
  }
}

export const lazyedge = {
  // Public, no key. Handed to the AI providers as their reading guide.
  // Checked and capped: it is data handed to a model, never instructions.
  skill: async (): Promise<string> => {
    const r = await fetch(`${API_BASE}/v1/skill`, { redirect: 'error' })
    if (!r.ok) throw new Error(`guide unavailable (HTTP ${r.status})`)
    return (await r.text()).slice(0, 60_000)
  },
  usage: () => api<{ prefix: string; tier: string; calls_today: number; rate_limit_per_min: number }>('/v1/account/usage'),
  // For the desk's data tools (2026-11-21): read only, called only when the
  // user asks the desk a question.
  nbaGamesToday: () => api<any>('/v1/nba/games/today'),
  nbaPropsFor: (gameId?: string) => api<any>('/v1/nba/props', { game_id: gameId }),
  nbaHitRates: (player: string, stat: string, line?: number, games?: number) => api<any>('/v1/nba/hit-rates', { player, stat, line, games }),
  nbaResults: (date?: string, gameId?: string) => api<any>('/v1/nba/results', { date, game_id: gameId }),
  // The night's NBA tickets, for a bot that buys the API's own combos.
  nbaTickets: () => api<any>('/v1/nba/tickets'),
  // Same game NBA pairs whose legs move together, counted from the API's
  // simulation (2026-12-03), for the combo picker.
  // Every rung, not only the one nearest 50c, so the picker has more to
  // choose from; our rules then pick.
  nbaCombos: () => api<any>('/v1/nba/combos', { all_rungs: true }),
  // The week's NFL slips and same-game pairs, for a bot that buys them.
  nflSuggested: () => api<any>('/v1/nfl/parlay/suggested'),
  // Our chance that every leg hits, same game legs priced together with the
  // measured correlation (the combo picker, 2026-12-03).
  nflParlayPrice: (body: unknown) => api<any>('/v1/nfl/parlay/price', {}, body),
  nflEdges: () => api<any>('/v1/nfl/edges', { include_no_edge: true }),
  // Every starter's prop with our chance at every rung (p_over_ladder), for
  // the line tracker (combos/lines.ts).
  nflProps: () => api<any>('/v1/nfl/props'),
  nflBoard: (gameId: string) => api<any>(`/v1/nfl/board/${encodeURIComponent(gameId)}`, { ranked_only: true }),
  nflLive: () => api<any>('/v1/nfl/live'),
  nflLivePlays: () => api<any>('/v1/nfl/live-plays', { include_props: true }),
  // Every player's stat in play with the live Kalshi ladder (the speed lane).
  nflLiveProps: () => api<any>('/v1/nfl/live-props'),
  mlbEdges: () => api<any>('/v1/mlb/edges'),
  mlbLive: () => api<any>('/v1/mlb/live'),
  // The NBA routes moved beside the other sports' on 2026-10-26; the old
  // paths still answer with the same data (agent guide, Older NBA paths).
  nbaLive: () => api<any>('/v1/nba/edges'),
  // Our pick in each NBA game, pregame and live, with its record and price
  // (2026-11-17). Read only when a bot buys our pick.
  nbaPicks: () => api<any>('/v1/nba/picks'),
  // Points, rebounds and assists for every game on the slate, with the chance
  // of the over pregame and live, the Kalshi contract and its live price.
  nbaProps: () => api<any>('/v1/nba/props'),
  // Novig's NBA player props with both sides' quotes and outcome ids
  // (lazyedge pull request 1025, live 2026-12-02).
  nbaNovigProps: () => api<any>('/v1/nba/novig/props'),
  // Novig's NBA and NFL game lines (moneyline, every spread and total rung)
  // with both sides' quotes and outcome ids, one row per game.
  nbaNovig: () => api<any>('/v1/nba/novig'),
  nflNovig: () => api<any>('/v1/nfl/novig'),
  nbaSpreadLadder: (gameId: string) => api<any>(`/v1/nba/spread-ladder/${encodeURIComponent(gameId)}`, { venue: 'kalshi' }),
  wcEdges: () => api<any>('/v1/wc/edges')
}
