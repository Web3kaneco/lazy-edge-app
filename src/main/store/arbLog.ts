// What the arb scanner saw (data/arbScan.ts), kept on this computer only:
// one file per UTC day under arbs/, one line per scan and one per pair priced
// under $1. Read only: nothing here places or moves anything.
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import type { ArbScan } from '../data/arbScan'

const dir = (): string => join(app.getPath('userData'), 'arbs')

export function logArbScan(scan: ArbScan, now = Date.now()): void {
  try {
    mkdirSync(dir(), { recursive: true })
    const at = new Date(now).toISOString()
    const lines = [JSON.stringify({
      type: 'scan', at, games: scan.games, compared: scan.compared,
      candidates: scan.candidates.length, confirmed: scan.candidates.filter((c) => c.confirmed).length,
      closest: scan.closest.map((p) => ({ label: `${p.game} ${p.label}`, costC: p.costC, live: p.live })),
      errors: scan.errors.slice(0, 5)
    })]
    for (const c of scan.candidates) lines.push(JSON.stringify({ type: 'arb', at, ...c }))
    appendFileSync(join(dir(), `${at.slice(0, 10)}.jsonl`), lines.join('\n') + '\n')
  } catch {
    // The log is for measuring; trading never waits on it.
  }
}
