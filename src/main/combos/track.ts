// The record of every combo the Combos screen showed (shared/combotrack.ts),
// kept in userData/combos-shown/<trading day>.jsonl, one line per combo per
// day, and Kalshi's results for their legs in combos-results.json. It reads
// Kalshi's public market results only; it never buys.
import { app } from 'electron'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openLegs, scoreChoices, scoreShown, type PickAction, type PickedCombo, type ShownCombo, type ShownGroup, type ShownLeg, type TrackScore } from '@shared/combotrack'
import { tradingDay } from '@shared/day'
import { legTitle, type Parlay, type PickerMode } from '@shared/parlays'
import type { KalshiVenue } from '../venues/kalshi'

const dir = (): string => join(app.getPath('userData'), 'combos-shown')
const resultsFile = (): string => join(app.getPath('userData'), 'combos-results.json')
// The trader's own buys and Not for me, kept for good, on this computer only.
const picksFile = (): string => join(app.getPath('userData'), 'combos-picks.jsonl')
const legsOf = (p: Parlay): ShownLeg[] => p.legs.map((l) => ({ contract: l.contract, side: l.side, askC: l.askC }))
// Results are read only for combos shown at least this long ago, and at most
// this many legs a look, so opening the screen never floods Kalshi.
const GRADE_AFTER_MS = 3 * 3_600_000
const READS_PER_LOOK = 60

export type { TrackScore }

export class ComboTrack {
  private seen: Set<string> | null = null
  private results: Record<string, 'yes' | 'no'> | null = null
  private grading = false

  constructor(private readonly kalshi: () => KalshiVenue) {}

  private loadSeen(): Set<string> {
    if (this.seen) return this.seen
    this.seen = new Set()
    for (const r of this.rows(2)) this.seen.add(`${r.day}|${r.id}`)
    return this.seen
  }

  // Every combo shown, as the screen showed it: under our rules a
  // recommended one or a listed one; in Show filtered out, only the ones our
  // rules leave out (the rest are already recorded from the rules view).
  record(parlays: Parlay[], mode: PickerMode): void {
    const now = Date.now()
    const day = tradingDay(now)
    const seen = this.loadSeen()
    const lines: string[] = []
    for (const p of parlays) {
      if (mode === 'all' && !p.outside) continue
      if (seen.has(`${day}|${p.id}`)) continue
      seen.add(`${day}|${p.id}`)
      const group: ShownGroup = mode === 'all' ? 'filtered' : p.recommended ? 'recommended' : 'listed'
      const row: ShownCombo = {
        id: p.id, day, at: now, sport: p.sport, group, chance: p.chance, estimateC: p.estimateC,
        title: p.legs.map(legTitle).join(' + '), legs: legsOf(p), ...(p.system ? { system: p.system } : {})
      }
      lines.push(JSON.stringify(row))
    }
    if (!lines.length) return
    try {
      mkdirSync(dir(), { recursive: true })
      appendFileSync(join(dir(), `${day}.jsonl`), `${lines.join('\n')}\n`)
    } catch { /* the next showing records it */ }
  }

  // The trader bought a combo, or marked it Not for me.
  pick(p: Parlay, action: PickAction, priceC?: number): void {
    const now = Date.now()
    const row: PickedCombo = {
      id: p.id, day: tradingDay(now), at: now, sport: p.sport, action, chance: p.chance, estimateC: p.estimateC,
      ...(priceC !== undefined ? { priceC } : {}), title: p.legs.map(legTitle).join(' + '), legs: legsOf(p), ...(p.system ? { system: p.system } : {})
    }
    try { appendFileSync(picksFile(), `${JSON.stringify(row)}\n`) } catch { /* a lost line only drops it from the card */ }
  }

  private picks(days: number): PickedCombo[] {
    if (!existsSync(picksFile())) return []
    const cutoff = Date.now() - days * 86_400_000
    const out: PickedCombo[] = []
    for (const line of readFileSync(picksFile(), 'utf8').split('\n')) {
      if (!line) continue
      try { const r = JSON.parse(line) as PickedCombo; if (r.at >= cutoff) out.push(r) } catch { /* a torn line is skipped */ }
    }
    return out
  }

  private rows(days: number): ShownCombo[] {
    if (!existsSync(dir())) return []
    const cutoff = tradingDay(Date.now() - days * 86_400_000)
    const out: ShownCombo[] = []
    for (const f of readdirSync(dir()).filter((f) => f.endsWith('.jsonl') && f.slice(0, 10) >= cutoff)) {
      for (const line of readFileSync(join(dir(), f), 'utf8').split('\n')) {
        if (!line) continue
        try { out.push(JSON.parse(line)) } catch { /* a torn line is skipped */ }
      }
    }
    return out
  }

  private loadResults(): Record<string, 'yes' | 'no'> {
    if (this.results) return this.results
    try { this.results = existsSync(resultsFile()) ? JSON.parse(readFileSync(resultsFile(), 'utf8')) : {} } catch { this.results = {} }
    return this.results!
  }

  // The score over the last `days`, reading a few more results first.
  async score(days = 30): Promise<TrackScore> {
    const rows = this.rows(days)
    const picks = this.picks(days)
    const results = this.loadResults()
    if (!this.grading) {
      this.grading = true
      try {
        // The trader's own picks are graded first: they are what the card is for.
        const old = [...picks, ...rows].filter((r) => Date.now() - r.at > GRADE_AFTER_MS)
        let changed = false
        for (const t of openLegs(old, results).slice(0, READS_PER_LOOK)) {
          const r = await this.kalshi().settlement(t)
          await new Promise((x) => setTimeout(x, 60))
          if (r) { results[t] = r; changed = true }
        }
        if (changed) writeFileSync(resultsFile(), JSON.stringify(results))
      } catch { /* graded on the next look */ } finally { this.grading = false }
    }
    const groups = scoreShown(rows, results)
    const { choices, kinds } = scoreChoices(rows, picks, results)
    return { days, groups, waiting: groups.reduce((s, g) => s + g.shown - g.settled, 0), choices, kinds }
  }
}
