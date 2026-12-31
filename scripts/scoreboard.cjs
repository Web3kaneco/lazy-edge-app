#!/usr/bin/env node
// The Edge Scoreboard (2026-12-28, piece 1 of reports/edge-scoreboard-plan.md).
//
// Grades every settled bet we hold a record of, real and paper, plus any
// backfill in <data>/scoreboard/, into buckets: sport, lane, phase, quarter,
// side, price band and gap band. Each bucket gets its record after Kalshi's fee,
// a game-clustered t score, its first half against its second half, and one
// label: WORKING, FAILING, FLAT or THIN. Then every live bot's rules are laid
// over the buckets: Working buckets no live bot buys, and Failing buckets a
// live bot does buy.
//
// Writes <data>/scoreboard/<day>.json and reports/scoreboard/<day>.md.
// Reads only the ledger, bot settings and backfill files: no keys, no vault.
//
//   node scripts/scoreboard.cjs [firstDay]        (default 2026-11-20)
const fs = require('node:fs')
const path = require('node:path')

const DATA = process.env.LAZY_EDGE_DATA || path.join(process.env.APPDATA || '', 'Lazy Edge')
const FIRST = process.argv[2] || '2026-11-20'
const MIN_N = 40
const fee = (c) => 0.07 * c * (100 - c) / 100 // Kalshi taker, cents a contract
const etDay = (ms) => new Date(ms - 5 * 3600e3).toISOString().slice(0, 10)

// ---------- rows: one per bet, deduped by day, contract and side ----------
const rows = []
const seen = new Set()
function add(r) {
  if (!(r.priceC > 0 && r.priceC < 100)) return
  const k = `${r.source}|${etDay(r.at)}|${r.contract}|${r.side}`
  if (seen.has(k)) return
  seen.add(k)
  r.netC = (r.won ? 100 : 0) - r.priceC - fee(r.priceC)
  rows.push(r)
}

const tickets = new Map()
const ledgerDir = path.join(DATA, 'ledger')
for (const f of fs.readdirSync(ledgerDir).filter((f) => f.endsWith('.jsonl') && f >= FIRST).sort()) {
  for (const line of fs.readFileSync(path.join(ledgerDir, f), 'utf8').split('\n')) {
    if (!line.startsWith('{"type":"ticket"')) continue
    try { const t = JSON.parse(line).ticket; tickets.set(t.id, t) } catch { /* torn line */ }
  }
}
const statOf = (contract, lane) => {
  if (lane !== 'PROP') return 'side'
  const s = String(contract || '').split('-')[0].replace(/^KX(NBA|NFL)/, '')
  return s.toLowerCase()
}
for (const t of tickets.values()) {
  if (t.status !== 'settled' || !(t.filledContracts > 0) || !t.play) continue
  const p = t.play
  if (p.lane === 'COMBO') continue
  const lane = p.lane
  const side = lane === 'PROP' ? `${statOf(t.contract, lane)} ${p.propOver ? 'over' : 'under'}` : 'side'
  add({
    source: t.venue === 'paper' ? 'paper' : 'real', bot: t.botName, botId: t.botId,
    at: t.createdAt, game: t.gameId || String(t.signalKey || '').split(':')[1], contract: t.contract, side: t.side,
    sport: p.sport, lane, phase: p.phase, quarter: p.phase === 'live' ? p.quarter || '?' : 'pre', kind: side,
    priceC: t.avgFillC, // The gap on the API's own chance at the price paid, whichever chance the bot read.
    gapPp: (p.rawP ?? p.ourP) == null ? null : (p.rawP ?? p.ourP) * 100 - t.avgFillC, won: t.pnlUsd > 0,
  })
}

// Backfill in the standard shape: <data>/scoreboard/backfill-std-*.json, rows
// {bot, at, game, contract, side, sport, lane, phase, kind, priceC, gapPp, won}.
// Season replays of the API's own pregame calls at Kalshi's kickoff price.
const sbDir = path.join(DATA, 'scoreboard')
for (const f of fs.existsSync(sbDir) ? fs.readdirSync(sbDir).filter((f) => /^backfill-std-.*\.json$/.test(f)) : []) {
  for (const r of JSON.parse(fs.readFileSync(path.join(sbDir, f), 'utf8'))) add({ source: 'backfill', quarter: 'pre', ...r })
}

// Backfill: the API's NFL pregame winner picks at Kalshi's kickoff ask.
const bf = path.join(DATA, 'scoreboard', 'backfill-nfl-pregame-picks.json')
if (fs.existsSync(bf)) {
  const wk0 = Date.parse('2026-09-10T17:00Z')
  for (const r of JSON.parse(fs.readFileSync(bf, 'utf8'))) {
    if (r.ask == null || !r.result) continue
    add({
      source: 'backfill', bot: 'API pick at kickoff', at: wk0 + 7 * 86400e3 * (r.week - 1), game: r.game_id,
      contract: r.ticker, side: 'yes', sport: 'NFL', lane: 'MONEYLINE', phase: 'pregame', quarter: 'pre', kind: 'side',
      priceC: r.ask, gapPp: r.pick_p * 100 - r.ask, won: r.result === 'yes',
    })
  }
}

// ---------- buckets ----------
const PRICE = [[1, 29], [30, 49], [50, 59], [60, 69], [70, 79], [80, 89], [90, 99]]
const GAP = [[-99, -0.01, '<0'], [0, 2.99, '0-3'], [3, 5.99, '3-6'], [6, 9.99, '6-10'], [10, 14.99, '10-15'], [15, 99, '15+']]
const priceBand = (c) => PRICE.find(([lo, hi]) => c >= lo && c <= hi + 0.99)
const gapBand = (g) => (g == null ? null : GAP.find(([lo, hi]) => g >= lo && g <= hi + 0.0099))
// Levels from coarse to fine. A bucket key names only the parts its level uses.
const LEVELS = [
  ['sport', 'lane', 'phase', 'price'],
  ['sport', 'lane', 'phase', 'price', 'gap'],
  ['sport', 'lane', 'phase', 'kind', 'price'],
  ['sport', 'lane', 'phase', 'kind', 'price', 'gap'],
  ['sport', 'lane', 'phase', 'quarter', 'price', 'gap'],
]
function parts(r) {
  const pb = priceBand(r.priceC); const gb = gapBand(r.gapPp)
  return { sport: r.sport, lane: r.lane, phase: r.phase, quarter: r.quarter, kind: r.kind, price: pb ? `${pb[0]}-${pb[1]}c` : '?', gap: gb ? `gap ${gb[2]}` : 'gap ?', _pb: pb, _gb: gb }
}

function bootLuck(list, B = 2000) {
  const byGame = new Map()
  for (const r of list) {
    const g = byGame.get(r.game) || { net: 0, staked: 0 }
    g.net += r.netC; g.staked += r.priceC
    byGame.set(r.game, g)
  }
  const games = [...byGame.values()]
  let s = 42 >>> 0
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296 }
  let le0 = 0
  for (let b = 0; b < B; b++) {
    let net = 0
    for (let i = 0; i < games.length; i++) net += games[Math.floor(rnd() * games.length)].net
    if (net <= 0) le0++
  }
  return le0 / B
}

function grade(list) {
  const n = list.length
  const won = list.filter((r) => r.won).length
  const net = list.reduce((a, r) => a + r.netC, 0)
  const staked = list.reduce((a, r) => a + r.priceC, 0)
  const byGame = {}
  for (const r of list) byGame[r.game] = (byGame[r.game] || 0) + r.netC
  const g = Object.values(byGame)
  const mu = g.reduce((a, b) => a + b, 0) / g.length
  const sd = g.length > 1 ? Math.sqrt(g.reduce((a, b) => a + (b - mu) ** 2, 0) / (g.length - 1)) : 0
  const t = sd > 0 ? mu / (sd / Math.sqrt(g.length)) : 0
  const sorted = [...list].sort((a, b) => a.at - b.at)
  const half = Math.floor(n / 2)
  const h1 = sorted.slice(0, half).reduce((a, r) => a + r.netC, 0)
  const h2 = sorted.slice(half).reduce((a, r) => a + r.netC, 0)
  const nights = {}
  for (const r of list) { const d = etDay(r.at); nights[d] = (nights[d] || 0) + r.netC }
  const nv = Object.values(nights)
  const roi = staked > 0 ? (100 * net) / staked : 0
  // Luck, as a number (2026-12-28): resample whole games with replacement and
  // count how often the return comes out at zero or below. 3% means 97 of 100
  // reshuffles of these same games still made money.
  const luck = n >= MIN_N ? bootLuck(list) : null
  let label = 'THIN'
  if (n >= MIN_N) {
    if (luck <= 0.05 && h1 > 0 && h2 > 0) label = 'WORKING'
    else if (luck <= 0.15 && h2 > 0) label = 'LIKELY'
    else if (luck >= 0.95 && h1 < 0 && h2 < 0) label = 'FAILING'
    else if (luck >= 0.85) label = 'LIKELY LOSER'
    else label = 'FLAT'
  }
  return {
    n, won, lost: n - won, games: g.length, avgPriceC: +(staked / n).toFixed(1), netPerC: +(net / n).toFixed(2), roiPct: +roi.toFixed(1),
    t: +t.toFixed(2), luckPct: luck == null ? null : +(100 * luck).toFixed(1), half1C: Math.round(h1), half2C: Math.round(h2),
    nightsUp: nv.filter((x) => x > 0).length, nights: nv.length, label,
  }
}

function bucketize(list) {
  const out = []
  for (const level of LEVELS) {
    const m = new Map()
    for (const r of list) {
      const p = parts(r)
      if (level.includes('gap') && !p._gb) continue
      if (level.includes('kind') && r.lane !== 'PROP') continue
      if (level.includes('quarter') && r.phase !== 'live') continue
      const key = level.map((k) => p[k]).join(' · ')
      if (!m.has(key)) m.set(key, { key, level: level.join(','), dims: Object.fromEntries(level.map((k) => [k, p[k]])), pb: p._pb, gb: p._gb, rows: [] })
      m.get(key).rows.push(r)
    }
    for (const b of m.values()) out.push({ ...b, ...grade(b.rows), rows: undefined })
  }
  return out
}

// What the bets themselves say (paper and backfill), and what real money made.
const tested = rows.filter((r) => r.source !== 'real')
const real = rows.filter((r) => r.source === 'real')
const buckets = bucketize(tested)
const realBuckets = new Map(bucketize(real).map((b) => [b.key, b]))

// ---------- lay every live bot over the buckets ----------
const bots = fs.readdirSync(path.join(DATA, 'settings', 'bots')).filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(DATA, 'settings', 'bots', f), 'utf8')))
const live = bots.filter((b) => b.enabled && b.mode === 'live')
function covers(b, bk) {
  const d = bk.dims; const m = b.market; const e = b.entry
  if (!m.sports.includes(d.sport) || !m.lanes.includes(d.lane)) return false
  if (m.phase !== 'both' && m.phase !== d.phase) return false
  if (d.quarter && d.quarter !== 'pre' && !m.quarters.includes(d.quarter)) return false
  const [lo, hi] = e.priceBandC
  const mid = (bk.pb[0] + bk.pb[1]) / 2
  if (mid < lo || mid > hi) return false
  if (bk.gb) {
    const gmid = bk.gb[2] === '<0' ? -2 : bk.gb[2] === '15+' ? 17 : (bk.gb[0] + bk.gb[1]) / 2
    const need = e.basis === 'pick' ? Math.max(0, e.pickGapPp ?? 0) : e.minEdgePp
    if (gmid < need) return false
    if (e.maxEdgePp != null && gmid > e.maxEdgePp) return false
  }
  if (d.kind && d.lane === 'PROP') {
    const [stat, side] = d.kind.split(' ')
    const name = { pts: 'PTS', reb: 'REB', ast: 'AST', '3pt': '3PM' }[stat] || stat.toUpperCase()
    if ((m.propSidesOff || []).includes(`${name} ${side}`)) return false
  }
  return true
}
const fine = buckets.filter((b) => b.level.includes('gap'))
const working = fine.filter((b) => b.label === 'WORKING' || b.label === 'LIKELY').sort((a, b) => b.netPerC * Math.sqrt(b.n) - a.netPerC * Math.sqrt(a.n))
const failing = fine.filter((b) => b.label === 'FAILING' || b.label === 'LIKELY LOSER').sort((a, b) => a.netPerC * Math.sqrt(a.n) - b.netPerC * Math.sqrt(b.n))
const coveredBy = (bk) => live.filter((b) => covers(b, bk)).map((b) => b.name)

// Each live bot's own real record, and where its money went by label.
const labelOf = new Map(fine.filter((b) => b.level === 'sport,lane,phase,price,gap').map((b) => [b.key, b.label]))
const botReport = live.map((b) => {
  const mine = real.filter((r) => r.botId === b.id)
  const by = { WORKING: 0, LIKELY: 0, FLAT: 0, 'LIKELY LOSER': 0, FAILING: 0, THIN: 0, UNGRADED: 0 }
  for (const r of mine) {
    const p = parts(r)
    const k = ['sport', 'lane', 'phase', 'price', 'gap'].map((x) => p[x]).join(' · ')
    by[labelOf.get(k) || 'UNGRADED'] += r.priceC
  }
  const tot = Object.values(by).reduce((a, x) => a + x, 0) || 1
  return { name: b.name, id: b.id, real: mine.length ? grade(mine) : null, moneyByLabelPct: Object.fromEntries(Object.entries(by).map(([k, v]) => [k, Math.round((100 * v) / tot)])) }
})

// ---------- write ----------
const day = etDay(Date.now())
const outJson = { day, first: FIRST, rows: { tested: tested.length, real: real.length }, buckets, botReport }
fs.mkdirSync(path.join(DATA, 'scoreboard'), { recursive: true })
fs.writeFileSync(path.join(DATA, 'scoreboard', `${day}.json`), JSON.stringify(outJson, null, 1))

const fmt = (b) => `| ${b.key} | ${b.n} | ${b.won}-${b.lost} | ${b.avgPriceC}c | ${b.netPerC > 0 ? '+' : ''}${b.netPerC}c | ${b.roiPct > 0 ? '+' : ''}${b.roiPct}% | ${b.luckPct ?? ''}% | ${b.label} | ${b.half1C > 0 ? '+' : ''}${b.half1C} / ${b.half2C > 0 ? '+' : ''}${b.half2C} | ${b.nightsUp}/${b.nights} |`
const head = '| Bucket | Bets | W-L | Avg price | Net a bet | Return | Luck | Verdict | Halves (c) | Nights up |\n|---|---|---|---|---|---|---|---|---|---|'
let md = `# Edge Scoreboard, ${day}\n\nGraded ${tested.length} tested bets (paper and backfill) and ${real.length} real ones since ${FIRST}, after Kalshi's fee. `
md += `Luck is the chance the bucket's return is really zero or worse: whole games are reshuffled 2,000 times and we count how often it still lost. WORKING: ${MIN_N}+ bets, luck 5% or less, both halves up. LIKELY: luck 15% or less, second half up. FAILING: luck 95%+ with both halves down. LIKELY LOSER: luck 85%+.\n\n`
md += `## Working, and who buys it\n\n${head.replace('| Nights up |', '| Nights up | Live bots that buy it |').replace('|---|\n', '|---|---|\n').replace(/\|---\|$/, '|---|---|')}\n`
for (const b of working.slice(0, 25)) md += `${fmt(b)} ${coveredBy(b).join(', ') || '**none**'} |\n`
if (!working.length) md += '| none yet | | | | | | | | | | |\n'
md += `\n## Failing, and who still buys it\n\n${head.replace('| Nights up |', '| Nights up | Live bots that buy it |').replace(/\|---\|$/, '|---|---|')}\n`
for (const b of failing.slice(0, 25)) md += `${fmt(b)} ${coveredBy(b).join(', ') || 'none'} |\n`
if (!failing.length) md += '| none | | | | | | | | | | |\n'
md += `\n## Live bots: their real record and where their money goes\n\n| Bot | Real bets | Return | Working | Likely | Flat | Likely loser | Failing | Thin | Ungraded |\n|---|---|---|---|---|---|---|---|---|---|\n`
for (const b of botReport) {
  const r = b.real; const m = b.moneyByLabelPct
  md += `| ${b.name} | ${r ? r.n : 0} | ${r ? `${r.roiPct > 0 ? '+' : ''}${r.roiPct}%` : ''} | ${m.WORKING}% | ${m.LIKELY}% | ${m.FLAT}% | ${m['LIKELY LOSER']}% | ${m.FAILING}% | ${m.THIN}% | ${m.UNGRADED}% |\n`
}
md += `\n## Coarse view: every lane by price\n\n${head}\n`
for (const b of buckets.filter((b) => b.level === 'sport,lane,phase,price' && b.n >= 20).sort((a, b) => a.key.localeCompare(b.key))) {
  const rb = realBuckets.get(b.key)
  md += `${fmt(b)}${rb ? ` real ${rb.n}: ${rb.roiPct > 0 ? '+' : ''}${rb.roiPct}%` : ''}\n`
}
const repDir = path.join(__dirname, '..', 'reports', 'scoreboard')
fs.mkdirSync(repDir, { recursive: true })
fs.writeFileSync(path.join(repDir, `${day}.md`), md)
console.log(`scoreboard ${day}: ${tested.length} tested, ${real.length} real, ${buckets.length} buckets, ${working.length} working, ${failing.length} failing`)
console.log(`wrote reports/scoreboard/${day}.md`)
