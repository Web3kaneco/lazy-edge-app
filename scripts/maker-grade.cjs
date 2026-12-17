// Grades the combo maker's fills. Read only.
//
// Fair value for a fill is each leg's Kalshi mid at the fill, as the ticket's
// audit records it, multiplied together (1 minus that for a NO). "Margin" is
// fair minus the price paid, in cents: above the maker fee (about 0.4c) is a
// real edge, about zero means we fill at fair. Wins against "fair says" shows
// luck; on fewer than about 100 settled combos, margin is the better test.
//
// Usage: node scripts/maker-grade.cjs [YYYY-MM-DD ...]
// Data folder from LAZY_EDGE_DATA, else %APPDATA%\Lazy Edge. Nights run 4am to
// 4am, US Eastern.
const { readdirSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const root = process.env.LAZY_EDGE_DATA || join(process.env.APPDATA || '', 'Lazy Edge')
const only = new Set(process.argv.slice(2))
const T = new Map()
for (const f of readdirSync(join(root, 'ledger')).filter((f) => f.endsWith('.jsonl')).sort()) {
  for (const l of readFileSync(join(root, 'ledger', f), 'utf8').split('\n')) {
    if (!l.includes('Combo maker')) continue
    try { const r = JSON.parse(l); if (r.type === 'ticket') T.set(r.ticket.id, r.ticket) } catch {}
  }
}
const night = (ms) => new Date(ms - 4 * 3600_000 - 5 * 3600_000).toISOString().slice(0, 10)
const gameOf = (ticker) => (ticker.split('-')[1] || '').replace(/^\d{2}[A-Z]{3}\d{2}/, (m) => m)
const rows = []
for (const t of T.values()) {
  if (!(t.filledContracts > 0)) continue
  const audit = (t.audit || []).join(' / ')
  const legs = [...audit.matchAll(/leg (YES|NO) (\S+) mid ([\d.]+)c/g)].map((m) => ({ side: m[1], ticker: m[2], mid: Number(m[3]) / 100 }))
  if (!legs.length) continue
  const p = legs.reduce((a, l) => a * l.mid, 1)
  const fair = t.side === 'yes' ? p : 1 - p
  const paid = (t.avgFillC || 0) / 100
  const games = new Set(legs.map((l) => gameOf(l.ticker)))
  rows.push({ t, n: night(t.createdAt), fair, paid, legs: legs.length, sameGame: games.size < legs.length, settled: t.status === 'settled' && typeof t.pnlUsd === 'number' })
}
const pick = rows.filter((r) => !only.size || only.has(r.n))
const line = (name, rs) => {
  if (!rs.length) return
  const s = rs.filter((r) => r.settled)
  const c = s.reduce((a, r) => a + r.t.filledContracts, 0) || 1
  const pnl = s.reduce((a, r) => a + r.t.pnlUsd, 0)
  const won = s.filter((r) => r.t.pnlUsd > 0).length
  const fairWins = s.reduce((a, r) => a + r.fair, 0)
  const margin = (100 * rs.reduce((a, r) => a + r.fair - r.paid, 0)) / rs.length
  console.log(`${name.padEnd(26)} fills ${String(rs.length).padStart(3)}  paid ${(100 * rs.reduce((a, r) => a + r.paid, 0) / rs.length).toFixed(1).padStart(4)}c  margin ${margin >= 0 ? '+' : ''}${margin.toFixed(1)}c | settled ${String(s.length).padStart(3)} won ${String(won).padStart(3)} (fair says ${fairWins.toFixed(1)})  $${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}  ${pnl >= 0 ? '+' : ''}${((100 * pnl) / c).toFixed(1)}c a contract`)
}
console.log('--- by night')
for (const n of [...new Set(pick.map((r) => r.n))].sort()) line(n, pick.filter((r) => r.n === n))
console.log('--- all of these nights')
line('all', pick)
line('buying YES', pick.filter((r) => r.t.side === 'yes'))
line('buying NO', pick.filter((r) => r.t.side === 'no'))
for (const k of [2, 3, 4, 5]) line(`${k} legs`, pick.filter((r) => r.legs === k))
line('a game twice (same game)', pick.filter((r) => r.sameGame))
line('every leg its own game', pick.filter((r) => !r.sameGame))
for (const [lo, hi] of [[0, 40], [40, 60], [60, 80], [80, 101]]) line(`paid ${lo} to ${hi}c`, pick.filter((r) => r.paid * 100 >= lo && r.paid * 100 < hi))
const open = pick.filter((r) => !r.settled).length
if (open) console.log(`${open} still open, not in the settled figures`)
