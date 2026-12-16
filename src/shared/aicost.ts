// AI prices and what each AI job is for (2026-12-06). Pure, so the meter,
// the screens and the tests read the same numbers.

// What a call was for. Questions run only when the trader asks; watching and
// recaps run on their own, so only those count toward the daily limit.
export type AiPurpose = 'questions' | 'watch' | 'recap' | 'trades'

export interface AiSpend { usd: number; calls: number; unpriced: number; by: Partial<Record<AiPurpose, { usd: number; calls: number }>> }

// The trader's choices, set on the Keys screen. Watching and recaps are off
// until switched on; questions answer only when asked.
export interface AiUses { questions: boolean; watch: boolean; recap: boolean; capUsd: number }
export const AI_USES_DEFAULT: AiUses = { questions: true, watch: false, recap: false, capUsd: 1 }

// Claude's prices, dollars per million tokens in and out (Claude API, 2026).
// Thinking counts as output. Another provider's price is not known here, so
// its calls are counted but not priced.
const PRICES: [RegExp, number, number][] = [
  [/^claude-opus-5-5/, 4, 20],
  [/^claude-sonnet-5-5/, 2, 10],
  [/^claude-haiku-5-5/, 0.1, 0.5],
  // A model on this computer costs nothing per token.
  [/^ollama:/, 0, 0]
]

export function aiCostUsd(model: string, inputTokens: number, outputTokens: number): number | null {
  const p = PRICES.find(([re]) => re.test(model))
  if (!p) return null
  return (inputTokens * p[1] + outputTokens * p[2]) / 1_000_000
}

// The trader's saved choices read safely: missing parts take the defaults,
// and the daily limit stays between 10 cents and $20.
export function readUses(v: Partial<AiUses> | null | undefined): AiUses {
  const u = { ...AI_USES_DEFAULT, ...(v ?? {}) }
  const cap = Number(u.capUsd)
  return { questions: Boolean(u.questions), watch: Boolean(u.watch), recap: Boolean(u.recap), capUsd: Number.isFinite(cap) ? Math.min(20, Math.max(0.1, Math.round(cap * 100) / 100)) : AI_USES_DEFAULT.capUsd }
}

// ── When the desk's AI reads on its own ───────────────────────────────────
// Before 6 Dec it read every ten minutes whenever a bot held anything, and
// four old ungraded tickets kept it reading all day and night on Opus. Now:
// only when Watch is on, only while a game is live, only when something
// changed since its last read, at most every 20 minutes and 15 times a day,
// and never past the day's limit.
export const WATCH = { everyMs: 20 * 60_000, maxReads: 15 } as const

// What has to change for another read: today's trades, today's settled
// trades, and the open positions.
export const deskPrint = (o: { tradesToday: number; settledToday: number; open: number }): string => `${o.tradesToday}|${o.settledToday}|${o.open}`

export type WatchVerdict = { read: true } | { read: false; why: 'off' | 'no live games' | 'limit' | 'reads' | 'too soon' | 'nothing changed' }
export function watchDecision(s: { uses: AiUses; liveGames: number; now: number; lastAiAt: number | null; lastPrint: string | null; print: string; readsToday: number; spentToday: number }): WatchVerdict {
  if (!s.uses.watch) return { read: false, why: 'off' }
  if (s.liveGames <= 0) return { read: false, why: 'no live games' }
  if (s.spentToday >= s.uses.capUsd) return { read: false, why: 'limit' }
  if (s.readsToday >= WATCH.maxReads) return { read: false, why: 'reads' }
  if (s.lastAiAt !== null && s.now - s.lastAiAt < WATCH.everyMs) return { read: false, why: 'too soon' }
  if (s.lastPrint !== null && s.print === s.lastPrint) return { read: false, why: 'nothing changed' }
  return { read: true }
}

// The written recap uses the AI only when switched on and under the limit.
export const aiRecap = (uses: AiUses, spentToday: number): boolean => uses.recap && spentToday < uses.capUsd

export const usdText = (x: number): string => `$${x.toFixed(2)}`
