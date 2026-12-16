// Do NBA Cup games go under? This season's games from Lazy Edge's graded
// results (each game's market total and final, through its public MCP
// endpoint) with ESPN's scoreboard saying which games were NBA Cup games.
// Cup games against every other game this season, so both sides show.
//
//   node scripts/cup-totals.cjs 2026-10-20 2026-12-08 [out.json]
const fs = require('fs')
const [from, to, out] = process.argv.slice(2)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function leResults(date) {
  for (let i = 0; i < 5; i++) {
    try { return await leOnce(date) } catch (e) { if (i === 4) throw e; await wait(3000 * (i + 1)) }
  }
}
async function leOnce(date) {
  const r = await fetch('https://api.lazyedge.net/v1/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'results', arguments: { sport: 'nba', date } } }) })
  const j = JSON.parse(await r.text())
  return JSON.parse(j.result.content[0].text).games ?? []
}
async function espn(date) {
  const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${date.replace(/-/g, '')}`)
  const j = await r.json()
  return (j.events ?? []).map((e) => {
    const c = e.competitions[0]
    const note = (c.notes ?? []).map((n) => n.headline).join(' ')
    return { name: e.name, scores: c.competitors.map((x) => Number(x.score)).sort((a, b) => a - b).join('-'), note }
  })
}
;(async () => {
  const rows = []
  for (let d = new Date(`${from}T12:00:00Z`); d <= new Date(`${to}T12:00:00Z`); d = new Date(d.getTime() + 86_400_000)) {
    const date = d.toISOString().slice(0, 10)
    let games = [], board = []
    try { [games, board] = await Promise.all([leResults(date), espn(date)]) } catch (e) { console.error(date, e.message); continue }
    for (const g of games) {
      const pts = String(g.final ?? '').split('-').map(Number)
      if (pts.length !== 2 || pts.some((x) => !Number.isFinite(x)) || !(g.total_line > 0)) continue
      const key = [...pts].sort((a, b) => a - b).join('-')
      const e = board.find((x) => x.scores === key)
      const total = pts[0] + pts[1]
      rows.push({ date, matchup: g.matchup, line: g.total_line, total, diff: total - g.total_line, under: total < g.total_line, push: total === g.total_line, cup: /Cup|In-Season/i.test(e?.note ?? ''), stage: e?.note ?? '', pick: g.total_pick ?? null, pickResult: g.total_result ?? null })
    }
    await wait(250)
  }
  if (out) fs.writeFileSync(out, JSON.stringify(rows, null, 1))
  const line = (label, xs) => {
    const n = xs.filter((x) => !x.push).length
    if (!n) return console.log(`${label}: none`)
    const u = xs.filter((x) => x.under).length
    const avg = xs.reduce((a, x) => a + x.diff, 0) / xs.length
    const sorted = xs.map((x) => x.diff).sort((a, b) => a - b)
    console.log(`${label.padEnd(26)} games ${String(xs.length).padStart(3)} | under ${u}-${n - u} (${Math.round((100 * u) / n)}%) | final minus line: avg ${avg.toFixed(1)}, median ${sorted[Math.floor(sorted.length / 2)].toFixed(1)}`)
  }
  console.log(`NBA totals against the market's line, ${from} to ${to} (Lazy Edge graded results, ESPN Cup tags):`)
  line('all games', rows)
  line('NBA Cup games', rows.filter((r) => r.cup))
  line('other games', rows.filter((r) => !r.cup))
  for (const st of [...new Set(rows.filter((r) => r.cup).map((r) => r.stage))]) line(`  ${st.replace(/NBA Cup - /, 'Cup ')}`, rows.filter((r) => r.stage === st))
  const cupDays = new Set(rows.filter((r) => r.cup).map((r) => r.date))
  line('other games on Cup nights', rows.filter((r) => !r.cup && cupDays.has(r.date)))
  const lePicks = rows.filter((r) => r.cup && r.pickResult)
  console.log(`Lazy Edge's own total pick in Cup games: ${lePicks.filter((r) => r.pickResult === 'win').length}-${lePicks.filter((r) => r.pickResult === 'loss').length}, picked under ${lePicks.filter((r) => r.pick === 'under').length} of ${lePicks.length}`)
  console.log('\nCup games:')
  for (const r of rows.filter((r) => r.cup)) console.log(`  ${r.date} ${r.matchup.padEnd(12)} line ${r.line} final ${r.total} ${r.push ? 'push' : r.under ? 'UNDER' : 'over'} (${r.diff > 0 ? '+' : ''}${r.diff})  ${r.stage}`)
})()
