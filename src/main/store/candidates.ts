// Writes the candidate log (shared/candidates.ts) beside the ledger, one file
// a trading day in candidates/<day>.jsonl, a row each time a bot's look at an
// NBA market changes. A day's file stops at MAX_LINES so a busy slate can never
// fill the disk; the nightly run turns it into reports/api/<day>-nba-candidates.csv.
// Rows are held and written every two seconds off the engine's cycle: the
// first look at a slate can be thousands of rows at once, and a cycle must
// never wait on the disk (12-18: slow reads made 13 to 80s cycles).
import { app } from 'electron'
import { createReadStream } from 'node:fs'
import { appendFile, mkdir, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tradingDay } from '@shared/day'
import { CANDIDATE_COLUMNS, candidateKey, candidateRow, fingerprint, type SeenBook } from '@shared/candidates'
import type { Signal } from '@shared/signal'

// Each line is the row's values in CANDIDATE_COLUMNS order, about 350 bytes,
// so a capped night is about 350 MB; a file older than KEEP_DAYS is removed,
// its CSV in reports/api being the copy that is kept. 200,000 rows ran out at
// 9:05 PM ET on 12-22, so the late games and every 4th quarter went unlogged
// (12-23: "paper trades we seem to get no usable data"); six prop bots each
// log the same rungs. A million rows, kept a week, is at most about 2.5 GB.
// It filled again at 9:04 PM on 12-23, so from 12-24 a row is written only on
// a change that matters (fingerprint in shared/candidates.ts), about a quarter
// as many rows. The limit went to three million the same day (the backtests
// team: "raise the limit or split the file so the whole night is saved"):
// replayed, 12-23's first million rows are about 228,000 under the new
// fingerprint, so a whole night sits far under it, and the cap stays only as
// the disk's guard, at most about 1 GB a day.
export const MAX_LINES = 3_000_000
const KEEP_DAYS = 7
const FLUSH_MS = 2000
const dir = (): string => join(app.getPath('userData'), 'candidates')

let day = ''
let maxLines = MAX_LINES
let lines = 0
let capped = false
let last = new Map<string, string>()
const pending = new Map<string, string[]>()
let timer: ReturnType<typeof setTimeout> | null = null
let writing: Promise<void> = Promise.resolve()

function flush(): void {
  timer = null
  const batch = [...pending.entries()]
  pending.clear()
  writing = writing.then(async () => {
    try {
      await mkdir(dir(), { recursive: true })
      for (const [d, rows] of batch) await appendFile(join(dir(), `${d}.jsonl`), rows.join(''))
    } catch {
      // A record that cannot be written never stops trading.
    }
  })
}

// After a restart the day's file is already part written: its lines count
// toward the cap, so a night restarted twice still stops at MAX_LINES.
function countExisting(d: string): void {
  let n = 0
  createReadStream(join(dir(), `${d}.jsonl`))
    .on('data', (chunk) => { for (const b of chunk as Buffer) if (b === 10) n++ })
    .on('end', () => { if (day === d) lines += n })
    .on('error', () => { /* no file yet */ })
}

// The line the nightly run reads to say a night's file is partial (12-21,
// asked by the backtests team). An object, so it is never read as a row.
export const capMarker = (now: number): string => `${JSON.stringify({ capped_at_utc: new Date(now).toISOString(), max_rows: maxLines })}\n`

async function prune(today: string): Promise<void> {
  try {
    const cutoff = new Date(Date.parse(`${today}T12:00:00Z`) - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10)
    for (const f of await readdir(dir())) if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) < cutoff) await unlink(join(dir(), f))
  } catch {
    // No folder yet, or a file in use: tried again tomorrow.
  }
}

export const candidates = {
  // `force` writes a buy even when it looks like the last row.
  note(bot: { name: string; mode: string }, signal: Signal, decision: string, book: SeenBook | null, fill?: { contracts: number | null; paidC: number | null }, force = false, now = Date.now()): void {
    try {
      const d = tradingDay(now)
      if (d !== day) { day = d; lines = 0; capped = false; last = new Map(); countExisting(d); void prune(d) }
      if (lines >= maxLines) {
        // Once a night, so the morning's file can say it is partial. A restart
        // past the cap writes a second marker; the nightly run reads the first.
        if (!capped) { capped = true; pending.set(d, [...(pending.get(d) ?? []), capMarker(now)]); timer ??= setTimeout(flush, FLUSH_MS) }
        return
      }
      const row = candidateRow({ at: now, signal, bot, decision, book, contracts: fill?.contracts, paidC: fill?.paidC })
      if (!row) return
      const key = candidateKey(bot.name, row)
      const print = fingerprint(row)
      if (!force && last.get(key) === print) return
      last.set(key, print)
      const rows = pending.get(d) ?? []
      rows.push(`${JSON.stringify(CANDIDATE_COLUMNS.map((c) => row[c]))}\n`)
      lines++
      pending.set(d, rows)
      timer ??= setTimeout(flush, FLUSH_MS)
    } catch {
      // A record that cannot be written never stops trading.
    }
  },
  // Tests only: write what is held now, and a small cap.
  async flushNow(): Promise<void> { if (timer) { clearTimeout(timer); flush() } await writing },
  setCapForTest(n: number): void { maxLines = n }
}
