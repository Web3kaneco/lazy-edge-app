// What parlay buyers put in their parlays, and how each kind of leg did: one
// night's graded combos (scripts/combo-night.cjs output with legTickers) with
// every leg's own result read from Kalshi's public market data.
//
//   node scripts/combo-legs.cjs night-26DEC08.json
const fs = require('fs')
const BASE = 'https://api.elections.kalshi.com/trade-api/v2'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const data = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
// One row per combo (its first YES buy), weighted to the night.
const combos = new Map()
for (const r of data.rows) if (r.taker === 'yes' && r.legTickers && !combos.has(r.ticker)) combos.set(r.ticker, r)
const series = (t) => t.split('-')[0]
const legKind = (t, side) => {
  const s = series(t)
  if (/GAME$/.test(s)) return 'team to win'
  if (/SPREAD$/.test(s)) return side === 'yes' ? 'team to cover' : 'team not to cover'
  if (/1QTOTAL$|1HTOTAL$/.test(s)) return side === 'yes' ? 'part game total over' : 'part game total under'
  if (/TOTAL$/.test(s)) return side === 'yes' ? 'game total over' : 'game total under'
  return side === 'yes' ? 'player prop over' : 'player prop under'
}
;(async () => {
  const legs = new Map()
  for (const c of combos.values()) for (const [t] of c.legTickers) legs.set(t, null)
  let i = 0
  for (const t of legs.keys()) {
    try { const r = await (await fetch(`${BASE}/markets/${t}`)).json(); legs.set(t, r.market?.result ?? null) } catch { /* unknown */ }
    if (++i % 100 === 0) console.error(`legs read ${i} of ${legs.size}`)
    await wait(110)
  }
  const kinds = new Map()
  const add = (k, w, hit, inWinner) => {
    const x = kinds.get(k) ?? { w: 0, hitW: 0, n: 0, inWinners: 0 }
    x.w += w; x.n++; if (hit) x.hitW += w; if (inWinner) x.inWinners++
    kinds.set(k, x)
  }
  let legsW = 0, missFirst = new Map()
  for (const c of combos.values()) {
    const won = c.result === 'yes'
    for (const [t, side] of c.legTickers) {
      const res = legs.get(t)
      if (res !== 'yes' && res !== 'no') continue
      add(legKind(t, side), c.w, res === side, won)
      legsW += c.w
    }
  }
  console.log(`${combos.size} parlays (${[...combos.values()].filter((c) => c.result === 'yes').length} hit), ${legs.size} distinct legs`)
  console.log('kind of leg                share of legs   that leg hit   legs in winning parlays')
  for (const [k, x] of [...kinds].sort((a, b) => b[1].w - a[1].w)) {
    console.log(`${k.padEnd(26)} ${(100 * x.w / legsW).toFixed(1).padStart(6)}%      ${(100 * x.hitW / x.w).toFixed(1).padStart(6)}%      ${x.inWinners}`)
  }
  // The legs most often in parlays, and how they did.
  const use = new Map()
  for (const c of combos.values()) for (const [t, side] of c.legTickers) { const k = `${t}:${side}`; use.set(k, (use.get(k) ?? 0) + c.w) }
  console.log('\nmost picked legs:')
  for (const [k, w] of [...use].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
    const [t, side] = k.split(':')
    console.log(`  ~${Math.round(w).toString().padStart(5)} parlays  ${side.toUpperCase().padEnd(3)} ${t.padEnd(48)} ${legs.get(t) === side ? 'HIT' : legs.get(t) ? 'missed' : '?'}`)
  }
})()
