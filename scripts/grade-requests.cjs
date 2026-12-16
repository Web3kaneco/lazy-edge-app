// Which parlays beat their price, and who builds them (2026-12-09:
// "those were good parlays obviously and we should have been on the other
// side ... how can we recognize that and find those better"; 2026-12-10:
// "track everything this is the data we need to make everything better").
//
//   node scripts/grade-requests.cjs requests <log> [<log> ...] [--maker <maker.jsonl> ...] [--popular <day>-popular.json ...] [--sample N]
//   node scripts/grade-requests.cjs night <26DEC08.json>
//
// <log> is a day of the app's request log, requests/<day>.jsonl or .jsonl.gz.
// --maker adds the maker's quote checks (maker/<day>.jsonl), which say which
// requesters actually bought after a quote. --sample caps how many settled
// combos are read for trades (default 8000; every copied slip and every combo
// of a decisive buyer is always read).
//
// For each graded parlay: what the buyer paid, whether it hit, and what its
// legs cost one by one at the moment of the request. Graded four ways:
//   1. by shape (same game, an unders stack, favorites only...)
//   2. by who asks: one-time requesters, price scanners (2-leg combos at
//      1,000+ contracts asked by the hundred, almost never twice), heavy
//      requesters, regulars, and decisive buyers (bought after most of our quotes)
//   3. copied slips: one combo asked for by 50 or more different requesters
//   4. each requester with 5 or more graded parlays
// Hit rate against price under 0.8: buyers overpaid, sell those. Over 1.2:
// buyers won, buy those. Public Kalshi market data only.
const fs = require('fs')
const zlib = require('zlib')
const BASE = 'https://api.elections.kalshi.com/trade-api/v2'
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const args = process.argv.slice(2)
const mode = args[0]
const opt = (name) => { const out = []; for (let i = 1; i < args.length; i++) if (args[i] === name && args[i + 1]) out.push(args[++i]); return out }
const files = []; for (let i = 1; i < args.length; i++) { if (args[i].startsWith('--')) { i++; continue } files.push(args[i]) }
const SAMPLE = Number(opt('--sample')[0] ?? 8000)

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
const med = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null }

const gameOf = (t) => String(t.split('-')[1] ?? '')
const series = (t) => t.split('-')[0]
const teamOf = (t) => { const tail = t.split('-')[2] ?? ''; return tail.match(/^[A-Z]{2,4}?(?=[A-Z][A-Z]+\d)/)?.[0] ?? tail.slice(0, 3) }
const kindOf = (t, side) => {
  const s = series(t)
  if (/GAME$/.test(s)) return side === 'yes' ? 'win' : 'lose'
  if (/SPREAD$/.test(s)) return side === 'yes' ? 'cover' : 'no_cover'
  if (/TOTAL$/.test(s)) return side === 'yes' ? 'total_over' : 'total_under'
  return side === 'yes' ? 'prop_over' : 'prop_under'
}
// The shapes a parlay has, from its legs [contract, side, midC|null].
function tags(legs) {
  const out = []
  const n = legs.length
  out.push(n <= 2 ? '2 legs' : n <= 4 ? '3 to 4 legs' : n <= 6 ? '5 to 6 legs' : n <= 9 ? '7 to 9 legs' : '10+ legs')
  const games = new Set(legs.map(([t]) => gameOf(t)))
  out.push(games.size === 1 ? 'one game' : games.size === n ? 'every leg a different game' : 'some legs share a game')
  const sports = new Set(legs.map(([t]) => t.slice(2, 5)))
  if (sports.size > 1) out.push('NBA and NFL mixed')
  const kinds = legs.map(([t, s]) => kindOf(t, s))
  const unders = kinds.filter((k) => k === 'prop_under' || k === 'total_under').length
  const overs = kinds.filter((k) => k === 'prop_over' || k === 'total_over').length
  if (unders >= 2 && unders === n) out.push('all unders')
  else if (unders >= 2) out.push('2+ unders')
  if (overs >= 2 && overs === n) out.push('all overs')
  if (kinds.every((k) => k === 'win' || k === 'cover')) out.push('teams only')
  if (kinds.every((k) => k.startsWith('prop'))) out.push('player props only')
  const backed = new Set(legs.filter(([t, s]) => s === 'yes' && /GAME$|SPREAD$/.test(series(t))).map(([t]) => (t.split('-')[2] ?? '').replace(/\d+$/, '')))
  if (legs.some(([t, s]) => s === 'yes' && kindOf(t, s) === 'prop_over' && backed.has(teamOf(t)))) out.push('team with its own player over')
  const mids = legs.map((l) => l[2])
  if (mids.every((m) => typeof m === 'number')) {
    if (mids.every((m) => m >= 60)) out.push('every leg 60c+')
    if (mids.some((m) => m < 35)) out.push('a long shot leg (<35c)')
  }
  return out
}

function show(label, xs) {
  if (!xs.length) return
  const W = xs.reduce((a, x) => a + x.w, 0)
  const paid = xs.reduce((a, x) => a + x.w * x.paid, 0) / W
  const hit = (100 * xs.reduce((a, x) => a + x.w * x.hit, 0)) / W
  const withLegs = xs.filter((x) => x.legsC !== null)
  const vsLegs = withLegs.length ? (100 * withLegs.reduce((a, x) => a + x.hit, 0) / withLegs.length) / (withLegs.reduce((a, x) => a + x.legsC, 0) / withLegs.length) : null
  const hits = xs.filter((x) => x.hit).length
  const verdict = hits < 5 ? 'too few hits to read' : hit / paid < 0.8 ? 'buyers overpay: sell these' : hit / paid > 1.2 ? 'buyers win: buy these' : 'near fair'
  console.log(`${label.padEnd(36)} ${String(xs.length).padStart(6)} | paid ${paid.toFixed(1).padStart(5)}c | hit ${hit.toFixed(1).padStart(5)}% (${String(hits).padStart(4)}) | vs price ${(hit / paid).toFixed(2)}${vsLegs === null ? '' : ` | vs legs ${vsLegs.toFixed(2)}`} | ${verdict}`)
}

async function gradeRequests() {
  const reqs = files.flatMap(readLines).filter((r) => !r.misses && Array.isArray(r.legs))
  // Who bought after our quotes, from the maker's checks.
  const quoted = new Map()
  for (const c of opt('--maker').flatMap(readLines)) { const x = quoted.get(c.creatorId) ?? { q: 0, t: 0 }; x.q++; if (c.outcome !== 'no_trade') x.t++; quoted.set(c.creatorId, x) }
  const decisive = new Set([...quoted].filter(([, x]) => x.q >= 5 && x.t / x.q >= 0.5).map(([id]) => id))

  // Each requester's group, from how they ask.
  const who = new Map()
  for (const r of reqs) {
    const w = who.get(r.creator) ?? { n: 0, markets: new Set(), twoLeg: 0, size: [] }
    w.n++; w.markets.add(r.market); if (r.legs.length === 2) w.twoLeg++; if (r.contracts) w.size.push(r.contracts)
    who.set(r.creator, w)
  }
  const groupOf = (id) => {
    if (id === null) return 'copied slips seen only in the tally'
    if (decisive.has(id)) return 'decisive buyers'
    const w = who.get(id)
    if (!w || w.n === 1) return 'one-time requesters'
    if (w.n >= 300 && w.twoLeg / w.n >= 0.8 && (med(w.size) ?? 0) >= 1000 && w.markets.size / w.n >= 0.9) return 'price scanners'
    if (w.n >= 300) return 'heavy requesters'
    return 'regular requesters'
  }
  const groupCount = {}
  for (const id of who.keys()) { const g = groupOf(id); groupCount[g] = (groupCount[g] ?? 0) + 1 }

  // One entry per combo market: its first request, everyone who asked.
  const byMarket = new Map()
  for (const r of [...reqs].sort((a, b) => a.at - b.at)) {
    const m = byMarket.get(r.market) ?? { ...r, creators: new Set(), times: [] }
    m.creators.add(r.creator); m.times.push(r.createdAt)
    byMarket.set(r.market, m)
  }
  // The app's whole-day tally of combos by different requesters
  // (requests/<day>-popular.json, beta.47 and later): their real counts, and
  // the copied slips the log's per-minute cap left out.
  for (const f of opt('--popular')) {
    for (const x of JSON.parse(fs.readFileSync(f, 'utf8')).top ?? []) {
      const m = byMarket.get(x.market)
      if (m) { m.count = Math.max(m.creators.size, x.requesters); m.window = [x.firstAt, x.lastAt] }
      else byMarket.set(x.market, { market: x.market, creator: null, legs: x.legs, creators: new Set(), times: [], count: x.requesters, window: [x.firstAt, x.lastAt] })
    }
  }
  for (const m of byMarket.values()) m.count = m.count ?? m.creators.size
  console.error(`${reqs.length} requests, ${who.size} requesters, ${byMarket.size} combos`)

  // Results 100 at a time.
  const result = new Map()
  const tickers = [...byMarket.keys()]
  for (let i = 0; i < tickers.length; i += 100) {
    try {
      const j = await get(`/markets?limit=100&tickers=${tickers.slice(i, i + 100).join(',')}`)
      for (const m of j.markets ?? []) if (m.result === 'yes' || m.result === 'no') result.set(m.ticker, m.result)
    } catch { /* skipped */ }
    if (i % 5000 === 0) console.error(`results ${i} of ${tickers.length}, ${result.size} settled`)
    await wait(60)
  }
  // Which settled combos to read trades for: every copied slip and every
  // combo of a decisive buyer, then a random sample of the rest.
  const settled = [...byMarket.values()].filter((m) => result.has(m.market))
  const must = settled.filter((m) => m.count >= 50 ||[...m.creators].some((c) => decisive.has(c)))
  const mustSet = new Set(must)
  const rest = settled.filter((m) => !mustSet.has(m)).sort(() => Math.random() - 0.5).slice(0, Math.max(0, SAMPLE - must.length))
  console.error(`${settled.length} settled; reading trades for ${must.length + rest.length}`)

  const parlays = []
  let i = 0
  for (const m of [...must, ...rest]) {
    i++
    try {
      const tr = await get(`/markets/trades?ticker=${m.market}&limit=1000`)
      // The purchases: YES buys within a minute of a request for it.
      const near = (ms) => m.times.some((at) => ms >= at - 2000 && ms <= at + 60_000) || (m.window && ms >= m.window[0] - 2000 && ms <= m.window[1] + 60_000)
      const buys = (tr.trades ?? []).filter((t) => t.taker_side === 'yes' && near(Date.parse(t.created_time)))
      if (!buys.length) continue
      const paid = med(buys.map((t) => Number(t.yes_price_dollars) * 100))
      const mids = m.legs.map((l) => l[2])
      const legsC = mids.every((x) => typeof x === 'number') ? mids.reduce((a, x) => a * (x / 100), 1) * 100 : null
      parlays.push({ market: m.market, creator: m.creator, creators: m.creators, count: m.count, w: 1, buys: buys.length, paid, hit: result.get(m.market) === 'yes' ? 1 : 0, legsC, legs: m.legs })
    } catch { /* skipped */ }
    if (i % 500 === 0) console.error(`trades ${i} of ${must.length + rest.length}`)
    await wait(110)
  }

  console.log(`${parlays.length} graded parlays (${parlays.filter((p) => p.hit).length} hit), from ${settled.length} settled combos\n`)
  console.log('1. By shape')
  const rows = new Map()
  for (const p of parlays) for (const t of ['all', ...tags(p.legs)]) rows.set(t, [...(rows.get(t) ?? []), p])
  for (const [t, xs] of [...rows].sort((a, b) => b[1].length - a[1].length)) show(t, xs)

  console.log(`\n2. By who asks (requesters in each group: ${Object.entries(groupCount).map(([g, n]) => `${g} ${n}`).join(', ')})`)
  const groups = new Map()
  for (const p of parlays) { const g = groupOf(p.creator); groups.set(g, [...(groups.get(g) ?? []), p]) }
  for (const [g, xs] of [...groups].sort((a, b) => b[1].length - a[1].length)) show(g, xs)

  console.log('\n3. Copied slips (asked for by 50+ different requesters)')
  const copied = parlays.filter((p) => p.count >= 50).sort((a, b) => b.count - a.count)
  show('all copied slips', copied)
  for (const p of copied.slice(0, 25)) console.log(`  ${String(p.count).padStart(5)} asked, ${String(p.buys).padStart(4)} buys at ${p.paid.toFixed(1)}c${p.legsC === null ? '' : `, legs ${p.legsC.toFixed(1)}c`}: ${p.hit ? 'HIT ' : 'miss'} | ${p.legs.map(([t, s]) => `${s === 'no' ? 'NO ' : ''}${t.replace(/^KX/, '')}`).join(' + ')}`)

  console.log('\n4. Requesters with 5+ graded parlays (ids shortened)')
  const byCreator = new Map()
  for (const p of parlays) for (const c of p.creators) if (c === p.creator || decisive.has(c)) byCreator.set(c, [...(byCreator.get(c) ?? []), p])
  for (const [c, xs] of [...byCreator].filter(([, xs]) => xs.length >= 5).sort((a, b) => b[1].length - a[1].length).slice(0, 40)) show(`  ${c.slice(0, 8)} ${groupOf(c)}`, xs)
}

async function gradeNight() {
  const night = JSON.parse(fs.readFileSync(files[0], 'utf8'))
  const seen = new Set()
  const parlays = []
  for (const r of night.rows) {
    if (r.taker !== 'yes' || !r.legTickers || seen.has(r.ticker)) continue
    seen.add(r.ticker)
    parlays.push({ market: r.ticker, creator: null, w: r.w, paid: r.paid, hit: r.hit, legsC: null, legs: r.legTickers.map(([t, s]) => [t, s, null]) })
  }
  const rows = new Map()
  for (const p of parlays) for (const t of ['all', ...tags(p.legs)]) rows.set(t, [...(rows.get(t) ?? []), p])
  console.log(`${parlays.length} graded parlays (${parlays.filter((p) => p.hit).length} hit)\n`)
  for (const [t, xs] of [...rows].sort((a, b) => b[1].length - a[1].length)) show(t, xs)
}

;(mode === 'requests' ? gradeRequests() : gradeNight()).catch((err) => { console.error(err); process.exit(1) })
