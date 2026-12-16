// Do we beat Kalshi's price moves? For every filled in game NBA prop and
// spread ticket (live and paper), Kalshi's mid on the side bought 1, 3 and 5
// minutes after the fill, against the price paid, from Kalshi's public minute
// candles. Positive means the market moved our way after we bought: we were
// ahead of it. Also the box score's age when bought, night by night, to see
// whether the faster feed shows up. Read only.
//
//   node scripts/markout.mjs [first-day] [last-day]
// with LAZY_EDGE_DATA set to the app's data folder. Candles are cached in
// reports/nightly/markout-candles.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.env.LAZY_EDGE_DATA
if (!root) { console.error('set LAZY_EDGE_DATA'); process.exit(1) }
const from = process.argv[2] ?? '2026-11-24', to = process.argv[3] ?? '9999-12-31'
const cache = join('reports', 'nightly', 'markout-candles')
mkdirSync(cache, { recursive: true })
const day = (ms) => new Date(ms - 4 * 3600_000).toLocaleDateString('en-CA', { timeZone: 'America/New_York' })
const lines = (p) => readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)

const tickets = new Map()
for (const f of readdirSync(join(root, 'ledger')).filter((f) => f.endsWith('.jsonl'))) for (const r of lines(join(root, 'ledger', f))) if (r.type === 'ticket') tickets.set(r.ticket.id, r.ticket)
const mine = [...tickets.values()].filter((t) => t.filledContracts > 0 && t.avgFillC && t.play?.phase === 'live' && t.play?.sport === 'NBA' && ['PROP', 'SPREAD'].includes(t.play?.lane) && /^KXNBA/.test(t.contract) && day(t.createdAt) >= from && day(t.createdAt) <= to)

async function candles(ticker, at) {
  const f = join(cache, `${ticker}.json`)
  if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'))
  const series = ticker.split('-')[0]
  // The whole game: from three hours before this fill to three hours after.
  const s = Math.floor(at / 1000) - 3 * 3600, e = Math.floor(at / 1000) + 3 * 3600
  try {
    const res = await fetch(`https://api.elections.kalshi.com/trade-api/v2/series/${series}/markets/${ticker}/candlesticks?start_ts=${s}&end_ts=${e}&period_interval=1`)
    if (!res.ok) return null
    const b = await res.json()
    const cs = (b?.candlesticks ?? []).map((c) => ({ ts: c.end_period_ts, ask: Number(c.yes_ask?.close_dollars), bid: Number(c.yes_bid?.close_dollars) })).filter((c) => c.ask > 0 && c.bid > 0)
    writeFileSync(f, JSON.stringify(cs))
    await new Promise((r) => setTimeout(r, 120))
    return cs
  } catch { return null }
}
// The side's mid at the first candle closing at or after a moment.
function midAt(cs, ms, side) {
  const c = cs.find((x) => x.ts * 1000 >= ms)
  if (!c || c.ts * 1000 - ms > 120_000) return null
  const yes = (c.ask + c.bid) / 2
  return side === 'yes' ? yes : 1 - yes
}

const rows = []
for (const t of mine) {
  const cs = await candles(t.contract, t.createdAt)
  if (!cs) continue
  const paid = t.avgFillC / 100
  const at = (m) => { const v = midAt(cs, t.createdAt + m * 60_000, t.side); return v === null ? null : (v - paid) * 100 }
  const m0 = at(0); const drift = (m) => { const v = at(m); return v === null || m0 === null ? null : v - m0 }
  rows.push({ night: day(t.createdAt), live: t.venue !== 'paper', lane: t.play.lane, m0, est: t.play?.propFrom != null, m1: at(1), m3: at(3), m5: at(5), d5: drift(5), d10: drift(10), stats: t.play?.trail?.statsAgeS ?? null, priced: t.play?.trail?.pricedAgeS ?? null, pnl: t.pnlUsd })
}

const avg = (v) => v.length ? (v.reduce((a, x) => a + x, 0) / v.length) : null
const f1 = (x) => x === null ? '   -' : `${x >= 0 ? '+' : ''}${x.toFixed(1)}`
const med = (v) => { const s = v.filter((x) => x !== null).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null }
// Paid over the mid is what crossing the spread cost; the move is how the
// mid went after the fill, on our side. Beating the market is a positive move.
const pick = (v, f) => v.map(f).filter((x) => x !== null)
const line = (label, v) => {
  const st = pick(v, (r) => r.stats)
  return `${label.padEnd(20)} ${String(v.length).padStart(4)} fills ${String(v.filter((r) => r.live).length).padStart(3)} live   paid over mid ${f1(avg(pick(v, (r) => r.m0 === null ? null : -r.m0)))}c   move 5m ${f1(avg(pick(v, (r) => r.d5)))}c  10m ${f1(avg(pick(v, (r) => r.d10)))}c   box score ${st.length ? `median ${med(st)}s, ${Math.round(100 * st.filter((x) => x >= 30).length / st.length)}% 30s+` : '-'}`
}
for (const lane of ['PROP', 'SPREAD']) {
  const v = rows.filter((r) => r.lane === lane)
  if (!v.length) continue
  console.log(`\n${lane}, night by night`)
  for (const night of [...new Set(v.map((r) => r.night))].sort()) console.log(line(night, v.filter((r) => r.night === night)))
  console.log(line('all nights', v))
  if (lane === 'PROP') for (const [label, ok] of [['box score under 20s', (s) => s < 20], ['box score 20 to 29s', (s) => s >= 20 && s < 30], ['box score 30s+', (s) => s >= 30]]) console.log(line(label, v.filter((r) => r.stats !== null && ok(r.stats))))
  if (lane === 'PROP' && v.some((r) => r.est)) { console.log(line('near even, estimated', v.filter((r) => r.est))); console.log(line("the feed's line", v.filter((r) => !r.est))) }
}