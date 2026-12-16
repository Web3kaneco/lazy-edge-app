// What the AI costs, counted from each answer's own token counts (2026-12-06: "get it down to $1 a day" and "they have to select it and
// understand the costs"). Every provider call records its tokens here, by
// what it was for, so the Keys screen and the desk show today's real spend
// and the desk stops its own reads at the daily limit.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { tradingDay } from '@shared/day'
import { aiCostUsd, type AiPurpose, type AiSpend } from '@shared/aicost'

type Days = Record<string, AiSpend>
const file = (): string => join(app.getPath('userData'), 'ai-usage.json')
let days: Days | null = null

function load(): Days {
  if (days) return days
  try { days = existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) as Days : {} } catch { days = {} }
  return days!
}

const empty = (): AiSpend => ({ usd: 0, calls: 0, unpriced: 0, by: {} })

export const meter = {
  record(purpose: AiPurpose, model: string, inputTokens: number, outputTokens: number): void {
    const d = load()
    const day = tradingDay(Date.now())
    const s = d[day] ?? empty()
    const usd = aiCostUsd(model, inputTokens, outputTokens)
    s.calls++
    if (usd === null) s.unpriced++
    else s.usd = Math.round((s.usd + usd) * 10000) / 10000
    const b = s.by[purpose] ?? { usd: 0, calls: 0 }
    b.calls++
    if (usd !== null) b.usd = Math.round((b.usd + usd) * 10000) / 10000
    s.by[purpose] = b
    d[day] = s
    // Two weeks is enough to say what a night costs.
    for (const k of Object.keys(d).sort().slice(0, -14)) delete d[k]
    try { writeFileSync(file(), JSON.stringify(d)) } catch { /* counted in memory */ }
  },
  today(): AiSpend { return load()[tradingDay(Date.now())] ?? empty() },
  // What the desk's own reads (watching and recaps) spent today.
  automaticToday(): number {
    const by = this.today().by
    return (by.watch?.usd ?? 0) + (by.recap?.usd ?? 0)
  }
}
