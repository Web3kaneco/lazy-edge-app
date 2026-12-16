// Where Lazy Edge's prop numbers are precise and where Kalshi is (2026-12-10: "we are missing something ... it's precise and we are not
// precise yet").
//
//   node scripts/lines.cjs <lines/day.jsonl> [<lines/day.jsonl> ...] [--top N]
//
// The app's line tracker (src/main/combos/lines.ts) writes every Kalshi rung
// for every NFL and NBA player prop before the games: Lazy Edge's chance of the
// over at that rung, Kalshi's book and the crowd asking for combos with it.
// This takes each rung's last row before its game, reads Kalshi's result, and
// asks of every slice: whose chances came closer to what happened, Lazy Edge's
// or Kalshi's mid? Lower Brier is closer. A slice where Lazy Edge's side of
// Kalshi wins more than Kalshi's price says is a slice worth trusting.
//   1. all rungs, by sport
//   2. by how far Lazy Edge sits from Kalshi (the gap)
//   3. by stat
//   4. by where the rung sits: near even, middle, tails
//   5. by how Lazy Edge made the number (sim ladder, bell curve)
//   6. by the crowd: rungs the combo crowd piles onto one side of
//   7. the biggest disagreements and how they landed
// Public Kalshi market data only.
const fs = require('fs')
const zlib = require('zlib')
const BASE = 'https://api.elections.kalshi.com/trade-api/v2'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const args = process.argv.slice(2)
const files = []; let TOP = 15
for (let i = 0; i < args.length; i++) { if (args[i] === '--top') { TOP = Number(args[++i]) || TOP; continue } files.push(args[i]) }
if (!files.length) { console.error('usage: node scripts/lines.cjs <lines/day.jsonl> [...] [--top N]'); process.exit(1) }

async function get(path) {
  for (let i = 0; i < 8; i++) {
    const r = await fetch(BASE + path)
    if (r.status === 429) { await wait(1500 * (i + 1)); continue }
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  }
  throw new Error('rate limited')
}
const readLines = (f) => (f.endsWith('.gz') ? zlib.gunzipSync(fs.readFileSync(f)) : fs.readFileSync(f)).toString('utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })

;(async () => {
  // Each rung's last row before its game starts, with a Lazy Edge number and
  // a two sided Kalshi book.
  const last = new Map()
  for (const f of files) for (const r of readLines(f)) {
    if (r.startsAt && r.at >= r.startsAt) continue
    const prev = last.get(r.ticker)
    if (!prev || r.at >= prev.at) last.set(r.ticker, r)
  }
  const rows = [...last.values()].filter((r) => typeof r.le === 'number' && r.bidC != null && r.askC != null && r.askC > r.bidC && r.askC - r.bidC <= 10)
  console.log(`${last.size} rungs read, ${rows.length} with a Lazy Edge number and a Kalshi book no wider than 10c.`)

  const result = new Map()
  const tickers = rows.map((r) => r.ticker)
  for (let i = 0; i < tickers.length; i += 100) {
    const j = await get(`/markets?limit=100&tickers=${tickers.slice(i, i + 100).map(encodeURIComponent).join(',')}`)
    for (const m of j.markets ?? []) if (m.result === 'yes' || m.result === 'no') result.set(m.ticker, m.result === 'yes' ? 1 : 0)
    await wait(120)
  }
  const graded = rows.filter((r) => result.has(r.ticker)).map((r) => {
    const mid = (r.bidC + r.askC) / 200
    return { ...r, mid, hit: result.get(r.ticker), gapPp: (r.le - mid) * 100 }
  })
  console.log(`${graded.length} settled.\n`)
  if (!graded.length) return

  const pct = (x) => `${(x * 100).toFixed(1)}%`
  const sign = (x) => `${x >= 0 ? '+' : ''}${x.toFixed(1)}`
  // One slice: rungs, what Lazy Edge said, what Kalshi said, what happened,
  // whose Brier is lower, and how Lazy Edge's side did: where it leans over
  // Kalshi, the over's hit rate against its price, and the same for unders.
  function line(name, xs) {
    if (!xs.length) return
    const n = xs.length
    const avg = (f) => xs.reduce((s, r) => s + f(r), 0) / n
    const le = avg((r) => r.le), k = avg((r) => r.mid), hit = avg((r) => r.hit)
    const bLe = avg((r) => (r.le - r.hit) ** 2), bK = avg((r) => (r.mid - r.hit) ** 2)
    // Lazy Edge's side: the over where it is above Kalshi, the under where below.
    const side = xs.filter((r) => Math.abs(r.gapPp) >= 2)
    const won = side.reduce((s, r) => s + (r.gapPp > 0 ? r.hit : 1 - r.hit), 0)
    const paid = side.reduce((s, r) => s + (r.gapPp > 0 ? r.mid : 1 - r.mid), 0)
    const who = Math.abs(bLe - bK) < 0.002 ? 'level' : bLe < bK ? 'LAZY EDGE' : 'KALSHI'
    console.log(`  ${name.padEnd(30)} ${String(n).padStart(5)}  LE ${pct(le).padStart(6)}  Kalshi ${pct(k).padStart(6)}  hit ${pct(hit).padStart(6)}  closer: ${who.padEnd(9)}  LE side ${side.length ? `${won.toFixed(0)}/${side.length} won vs ${pct(paid / side.length)} paid, ${sign(((won - paid) / side.length) * 100)}c a contract` : '-'}`)
  }
  const group = (title, keyOf, order) => {
    console.log(title)
    const by = new Map()
    for (const r of graded) { const k = keyOf(r); if (k == null) continue; by.set(k, [...(by.get(k) ?? []), r]) }
    const keys = order ? order.filter((k) => by.has(k)) : [...by.keys()].sort()
    for (const k of keys) line(String(k), by.get(k))
    console.log('')
  }

  group('1. All rungs, by sport', (r) => r.sport)
  const gapBand = (r) => { const g = Math.abs(r.gapPp); return g < 2 ? 'under 2 points' : g < 5 ? '2 to 5' : g < 10 ? '5 to 10' : g < 20 ? '10 to 20' : '20 and up' }
  group('2. By the gap between Lazy Edge and Kalshi', gapBand, ['under 2 points', '2 to 5', '5 to 10', '10 to 20', '20 and up'])
  group('2b. By gap and direction (LE above Kalshi = leans over)', (r) => `${Math.abs(r.gapPp) < 2 ? 'level' : r.gapPp > 0 ? 'leans over' : 'leans under'} ${gapBand(r)}`)
  group('3. By sport and stat', (r) => `${r.sport} ${r.stat}`)
  const where = (r) => (r.mid >= 0.35 && r.mid <= 0.65 ? 'near even (35-65c)' : r.mid >= 0.15 && r.mid <= 0.85 ? 'middle (15-35, 65-85c)' : 'tails (under 15, over 85c)')
  group('4. By where the rung sits on Kalshi', where, ['near even (35-65c)', 'middle (15-35, 65-85c)', 'tails (under 15, over 85c)'])
  group('5. By how Lazy Edge made the number', (r) => `${r.sport} ${r.src ?? 'not said'}`)
  const crowdSide = (r) => {
    const t = (r.crowdYes ?? 0) + (r.crowdNo ?? 0)
    if (t < 50) return 'quiet (under 50 people)'
    const s = r.crowdYes / t
    return s >= 0.8 ? 'crowd piles on the over' : s <= 0.2 ? 'crowd piles on the under' : 'crowd split'
  }
  group('6. By the combo crowd', crowdSide, ['crowd piles on the over', 'crowd split', 'crowd piles on the under', 'quiet (under 50 people)'])

  console.log(`7. The ${TOP} biggest disagreements and how they landed`)
  for (const r of [...graded].sort((a, b) => Math.abs(b.gapPp) - Math.abs(a.gapPp)).slice(0, TOP)) {
    const right = (r.gapPp > 0) === (r.hit === 1)
    console.log(`  ${r.player} ${r.stat} over ${r.line}: LE ${pct(r.le)} vs Kalshi ${pct(r.mid)} (${sign(r.gapPp)}), ${r.hit ? 'went over' : 'stayed under'}, ${right ? 'Lazy Edge right' : 'Kalshi right'}${r.median != null ? `; LE median ${r.median}` : ''}; crowd ${r.crowdYes ?? 0} over, ${r.crowdNo ?? 0} under`)
  }
})().catch((e) => { console.error(e); process.exit(1) })
