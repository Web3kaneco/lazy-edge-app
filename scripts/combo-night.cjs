// Do Kalshi parlay buyers lose more than the price they paid says? A fair
// check for one night (2026-12-08: "In my mind we lean a lot onto
// those big parlays"). Public market data only, no key.
//
//   node scripts/combo-night.cjs 26DEC07 [out.json]
//
// Fair because: only combos whose every leg is an NFL or NBA game market of
// that one date, read across the whole night of settlements (18:00 that day to
// 14:00 the next, UTC), so a winner (settles after its last game) and a loser
// (settles the moment a leg misses) are both caught. Every winner is graded,
// and a random sample of losers stands for all of them by weight. The price is
// the combo's opening trades, the parlay purchase itself (first 2 minutes).
const fs = require('fs')
const BASE = 'https://api.elections.kalshi.com/trade-api/v2'
const date = process.argv[2]
const out = process.argv[3]
if (!/^\d{2}[A-Z]{3}\d{2}$/.test(date || '')) { console.error('usage: node scripts/combo-night.cjs 26DEC07 [out.json]'); process.exit(1) }
const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 }
const day = Date.UTC(2000 + Number(date.slice(0, 2)), MONTHS[date.slice(2, 5)], Number(date.slice(5, 7)))
const LOSER_SAMPLE = 400
const PAGES_PER_HOUR = 40
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function get(path) {
  for (let i = 0; i < 6; i++) {
    const r = await fetch(BASE + path)
    if (r.status === 429) { await wait(2000 * (i + 1)); continue }
    if (!r.ok) throw new Error(`${r.status} ${path.slice(0, 80)}`)
    return r.json()
  }
  throw new Error('rate limited')
}
const GAME = /^\d{2}[A-Z]{3}\d{2}[A-Z]{4,8}$/
const gameOf = (t) => String(t.split('-')[1] ?? '')
const ofTheNight = (t) => /^KX(NFL|NBA)/.test(t) && GAME.test(gameOf(t)) && gameOf(t).startsWith(date)
const kindOf = (t) => { const s = t.split('-')[0]; return /GAME$/.test(s) ? 'winner' : /SPREAD$/.test(s) ? 'spread' : /TOTAL$/.test(s) ? 'total' : 'prop' }
const fee = (c) => 3.5 * (c / 100) * (1 - c / 100)

;(async () => {
  const found = new Map()
  let pages = 0, capped = 0
  for (let h = 18; h < 38; h++) {
    const lo = Math.floor((day + h * 3600_000) / 1000), hi = lo + 3600
    let cursor = '', n = 0
    const seen = new Set()
    do {
      if (seen.has(cursor)) break
      seen.add(cursor)
      if (n >= PAGES_PER_HOUR) { capped++; break }
      const r = await get(`/markets?series_ticker=KXMVECROSSCATEGORY&status=settled&limit=1000&min_close_ts=${lo}&max_close_ts=${hi}${cursor ? `&cursor=${cursor}` : ''}`)
      n++; pages++
      for (const m of r.markets ?? []) {
        const legs = m.mve_selected_legs ?? []
        if (legs.length < 2 || !legs.every((l) => ofTheNight(l.market_ticker))) continue
        if (!(Number(m.volume_fp) > 0) || (m.result !== 'yes' && m.result !== 'no')) continue
        found.set(m.ticker, { ticker: m.ticker, open: Date.parse(m.open_time), result: m.result, legs: legs.length, games: new Set(legs.map((l) => gameOf(l.market_ticker))).size, sport: legs.every((l) => /^KXNBA/.test(l.market_ticker)) ? 'NBA' : legs.every((l) => /^KXNFL/.test(l.market_ticker)) ? 'NFL' : 'mixed', kind: [...new Set(legs.map((l) => kindOf(l.market_ticker)))].sort().join('+'), legTickers: legs.map((l) => [l.market_ticker, String(l.side).toLowerCase()]) })
      }
      cursor = r.cursor
      await wait(120)
    } while (cursor)
  }
  const all = [...found.values()]
  const winners = all.filter((c) => c.result === 'yes')
  const losers = all.filter((c) => c.result === 'no')
  const sample = losers.sort(() => Math.random() - 0.5).slice(0, LOSER_SAMPLE)
  const loserWeight = sample.length ? losers.length / sample.length : 0
  console.error(`${date}: ${pages} pages${capped ? ` (${capped} hours capped at ${PAGES_PER_HOUR} pages)` : ''}; ${all.length} traded combos of that night, ${winners.length} hit; grading all hits and ${sample.length} misses (each standing for ${loserWeight.toFixed(1)})`)
  const rows = []
  for (const c of [...winners, ...sample]) {
    try {
      const r = await get(`/markets/trades?ticker=${c.ticker}&limit=200`)
      for (const t of (r.trades ?? []).filter((t) => Date.parse(t.created_time) <= c.open + 120_000)) {
        if (t.taker_side !== 'yes' && t.taker_side !== 'no') continue
        const paid = t.taker_side === 'yes' ? Number(t.yes_price_dollars) * 100 : 100 - Number(t.yes_price_dollars) * 100
        const hit = c.result === t.taker_side ? 1 : 0
        rows.push({ ...c, w: c.result === 'yes' ? 1 : loserWeight, taker: t.taker_side, paid, hit, count: Number(t.count_fp), sellerC: paid - 100 * hit - fee(paid) })
      }
    } catch (e) { console.error(e.message) }
    await wait(120)
  }
  if (out) fs.writeFileSync(out, JSON.stringify({ date, combos: all.length, winners: winners.length, losers: losers.length, rows }))
  const line = (label, xs) => {
    const W = xs.reduce((a, x) => a + x.w, 0)
    if (!W) return
    const paid = xs.reduce((a, x) => a + x.w * x.paid, 0) / W
    const hit = (100 * xs.reduce((a, x) => a + x.w * x.hit, 0)) / W
    const keep = xs.reduce((a, x) => a + x.w * x.sellerC, 0) / W
    const hits = xs.filter((x) => x.hit).length
    console.log(`${label.padEnd(16)} buys ~${Math.round(W).toString().padStart(6)} | paid ${paid.toFixed(1).padStart(5)}c | hit ${hit.toFixed(2).padStart(6)}% (${hits} hits) | ratio ${(hit / paid).toFixed(2)} | seller keeps ${keep.toFixed(2)}c a contract after fee`)
  }
  const yes = rows.filter((r) => r.taker === 'yes')
  console.log(`\n${date}, parlay buyers (YES), weighted to the whole night:`)
  line('all', yes)
  console.log('by legs'); for (const [a, b] of [[2, 2], [3, 3], [4, 4], [5, 6], [7, 9], [10, 99]]) line(`  ${a === b ? a : `${a} to ${b}`} legs`, yes.filter((r) => r.legs >= a && r.legs <= b))
  console.log('by price'); for (const [a, b] of [[0, 2], [2, 5], [5, 10], [10, 25], [25, 50], [50, 101]]) line(`  ${a} to ${b}c`, yes.filter((r) => r.paid >= a && r.paid < b))
  console.log('by sport'); for (const s of ['NBA', 'NFL', 'mixed']) line(`  ${s}`, yes.filter((r) => r.sport === s))
  console.log('same game or not'); line('  one game', yes.filter((r) => r.games === 1)); line('  several games', yes.filter((r) => r.games > 1))
})()
