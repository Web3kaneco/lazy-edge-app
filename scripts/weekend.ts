// npm run weekend -- <first day> <last day> [data folder]
//
// Every trade and every passed over play across a run of trading days, in one
// HTML page under reports/weekend: live and paper apart, what won and what
// lost, and each veto graded against how its market settled (2026-12-07: "everything we vetoed and that hit, across every system").
// Kalshi's public market reads settle what the nightly cache does not have
// yet; nothing is placed or changed, and the page stays on this computer.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tradingDay } from '@shared/day'
import { missedContract, type GameLines, type NightMissed, type NightTicket } from '../src/main/report/nightly'
import { kalshiFee } from '../src/main/rules/fees'

const first = process.argv[2] ?? tradingDay(Date.now() - 2 * 86_400_000)
const last = process.argv[3] ?? tradingDay(Date.now() - 86_400_000)
const root = process.argv[4] ?? process.env.LAZY_EDGE_DATA ?? join(process.env.APPDATA ?? '', 'Lazy Edge')
const inDays = (d: string): boolean => d >= first && d <= last
const nightlyDir = resolve(process.cwd(), 'reports', 'nightly')
const outDir = resolve(process.cwd(), 'reports', 'weekend')
mkdirSync(outDir, { recursive: true })

function lines<T>(path: string): T[] {
  if (!existsSync(path)) return []
  const out: T[] = []
  for (const l of readFileSync(path, 'utf8').split('\n')) { if (!l) continue; try { out.push(JSON.parse(l)) } catch { /* a torn line */ } }
  return out
}
const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort() : [])

type Ticket = NightTicket & { botName?: string; side: string; contracts?: number; createdAt: number; legs?: { contract: string; side: string }[]; why?: string }
const latest = new Map<string, Ticket>()
const skips: { at: number; botId: string; gate: string; detail: string }[] = []
for (const f of files(join(root, 'ledger'))) {
  for (const e of lines<{ type: string; ticket?: Ticket; at: number; botId: string; gate: string; detail: string }>(join(root, 'ledger', f))) {
    if (e.type === 'ticket' && e.ticket) latest.set(e.ticket.id, e.ticket)
    else if (e.type === 'skip' && inDays(tradingDay(e.at))) skips.push(e)
  }
}
const tickets = [...latest.values()].filter((t) => inDays(tradingDay(t.createdAt))).sort((a, b) => a.createdAt - b.createdAt)

type Combo = { at: number; botId: string; key: string; outcome: string; detail: string; chance: number | null; legsPriceC: number | null; legs: { contract: string; side: string; title: string; askC?: number | null }[] }
const missed: NightMissed[] = []
const combos: Combo[] = []
for (const f of files(join(root, 'missed'))) {
  if (!inDays(f.slice(0, 10))) continue
  for (const r of lines<NightMissed & Combo & { type?: string }>(join(root, 'missed', f))) {
    if (r.type === 'combo') combos.push(r)
    else if (r.play) missed.push(r)
  }
}
type Shown = { id: string; day: string; at: number; sport: string; group: string; chance: number; estimateC: number; title: string; legs: { contract: string; side: string; askC?: number }[] }
const shown = files(join(root, 'combos-shown')).filter((f) => inDays(f.slice(0, 10))).flatMap((f) => lines<Shown>(join(root, 'combos-shown', f)))
const picks = lines<Shown & { action: string; priceC?: number }>(join(root, 'combos-picks.jsonl')).filter((p) => inDays(p.day))
const quotes = lines<{ at: number; kind: string; legsC: number; fairC: number; quoteC: number }>(join(root, 'combos-quotes.jsonl')).filter((q) => inDays(tradingDay(q.at)))

// Settled sides: the nightly cache first, then Kalshi for what it lacks.
const cachePath = join(nightlyDir, 'kalshi-results.json')
const results: Record<string, 'yes' | 'no'> = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {}
const gameLines: GameLines = existsSync(join(nightlyDir, 'kalshi-game-lines.json')) ? JSON.parse(readFileSync(join(nightlyDir, 'kalshi-game-lines.json'), 'utf8')) : {}
const want = new Set<string>()
for (const m of missed) { const c = missedContract(m, gameLines); if (c && !results[c.contract]) want.add(c.contract) }
for (const c of combos) for (const l of c.legs) if (l.contract && !results[l.contract]) want.add(l.contract)
for (const s of [...shown, ...picks]) for (const l of s.legs) if (l.contract && !results[l.contract]) want.add(l.contract)
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const todo = [...want]
for (let i = 0; i < todo.length; i += 100) {
  const batch = todo.slice(i, i + 100)
  try {
    let res: Response | null = null
    for (let attempt = 0; attempt < 5; attempt++) {
      await pause(attempt ? 2000 * attempt : 300)
      res = await fetch(`https://api.elections.kalshi.com/trade-api/v2/markets?limit=200&tickers=${batch.map(encodeURIComponent).join(',')}`)
      if (res.status !== 429) break
    }
    if (!res || !res.ok) continue
    const body = await res.json() as { markets?: { ticker: string; result?: string }[] }
    for (const m of body.markets ?? []) { const r = String(m.result ?? '').toLowerCase(); if (r === 'yes' || r === 'no') results[m.ticker] = r }
  } catch { /* left unsettled */ }
}
writeFileSync(cachePath, JSON.stringify(results))

// ── helpers ────────────────────────────────────────────────────────────────
const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const money = (n: number): string => `${n < 0 ? '−' : n > 0 ? '+' : ''}$${Math.abs(n).toFixed(2)}`
const cls = (n: number): string => (n > 0.004 ? 'good' : n < -0.004 ? 'bad' : '')
const pct = (n: number): string => `${Math.round(n * 100)}%`
const et = (ms: number): string => new Date(ms).toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' })
const isLive = (t: Ticket): boolean => t.venue !== 'paper'
const filled = (t: Ticket): boolean => t.filledContracts > 0
const settled = (t: Ticket): boolean => filled(t) && t.pnlUsd !== null
const priceOf = (t: Ticket): number => t.avgFillC ?? t.limitPriceC
const botName = new Map<string, string>()
for (const t of latest.values()) if (t.botName) botName.set(t.botId, t.botName)
try {
  for (const f of readdirSync(join(root, 'settings', 'bots'))) {
    const b = JSON.parse(readFileSync(join(root, 'settings', 'bots', f), 'utf8')) as { id: string; name: string }
    botName.set(b.id, b.name)
  }
} catch { /* names from the tickets */ }
const nameOf = (id: string): string => botName.get(id) ?? id
const table = (head: string[], rows: string[][], numeric: number[] = []): string =>
  rows.length
    ? `<div class="scroll"><table><thead><tr>${head.map((h, i) => `<th${numeric.includes(i) ? ' class="n"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${numeric.includes(i) ? ' class="n"' : ''}>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    : '<p class="muted">Nothing.</p>'
const tags = (t: { play?: { sport?: string; lane?: string; phase?: string; quarter?: string | null } | null }): string =>
  [t.play?.sport, t.play?.lane, t.play?.phase === 'live' ? t.play?.quarter ?? 'in game' : t.play?.phase].filter(Boolean).join(' · ')

// ── trades ─────────────────────────────────────────────────────────────────
interface Sum { placed: number; filled: number; settled: number; won: number; lost: number; staked: number; pnl: number; expected: number; open: number; errors: number }
const sumOf = (ts: Ticket[]): Sum => {
  const f = ts.filter(filled), s = f.filter(settled)
  return {
    placed: ts.length, filled: f.length, settled: s.length,
    won: s.filter((t) => (t.pnlUsd ?? 0) > 0).length, lost: s.filter((t) => (t.pnlUsd ?? 0) <= 0).length,
    staked: f.reduce((a, t) => a + (t.filledContracts * priceOf(t)) / 100, 0),
    pnl: s.reduce((a, t) => a + (t.pnlUsd ?? 0), 0),
    expected: s.reduce((a, t) => a + (t.evCents * t.filledContracts) / 100, 0),
    open: f.length - s.length, errors: ts.filter((t) => !filled(t) && t.error).length
  }
}
const sumRow = (label: string, s: Sum): string[] => [label, String(s.placed), String(s.filled), String(s.settled), `${s.won}-${s.lost}`, s.settled ? pct(s.won / s.settled) : '', money(s.staked), `<b class="${cls(s.pnl)}">${money(s.pnl)}</b>`, money(s.expected), s.staked ? `${((s.pnl / s.staked) * 100).toFixed(1)}%` : '', String(s.open), String(s.errors)]
const SUM_HEAD = ['', 'Placed', 'Filled', 'Settled', 'W-L', 'Won', 'Staked', 'P&L', 'Expected', 'ROI', 'Open', 'Not filled, with an error']
const days = [...new Set(tickets.map((t) => tradingDay(t.createdAt)))].sort()

const byBot = (ts: Ticket[]): [string, Ticket[]][] => {
  const m = new Map<string, Ticket[]>()
  for (const t of ts) m.set(t.botId, [...(m.get(t.botId) ?? []), t])
  return [...m.entries()].sort((a, b) => sumOf(b[1]).pnl - sumOf(a[1]).pnl)
}
const resultCell = (t: Ticket): string =>
  !filled(t) ? `<span class="muted">${esc(t.error ? t.error.replace(/\{.*\}/, '').slice(0, 90) : t.status)}</span>`
    : t.pnlUsd === null ? '<span class="muted">open</span>'
      : (t.pnlUsd > 0 ? '<b class="good">won</b>' : '<b class="bad">lost</b>')
const tradeRows = (ts: Ticket[]): string[][] => ts.map((t) => [
  esc(et(t.createdAt)), esc(nameOf(t.botId)), esc(t.title) + (t.legs?.length ? ` <span class="muted">(${t.legs.length} legs)</span>` : ''), esc(tags(t)),
  esc(t.venue), filled(t) ? `${t.filledContracts} at ${priceOf(t).toFixed(0)}c` : `0 of ${t.contracts ?? ''}`,
  t.play?.ourP != null ? pct(t.play.ourP) : '', t.evCents != null ? `${t.evCents.toFixed(1)}c` : '', resultCell(t),
  t.pnlUsd != null ? `<span class="${cls(t.pnlUsd)}">${money(t.pnlUsd)}</span>` : ''
])
const TRADE_HEAD = ['When (ET)', 'Bot', 'Trade', 'Kind', 'Venue', 'Filled', 'Our chance', 'EV a contract', 'Result', 'P&L']

const live = tickets.filter(isLive), paper = tickets.filter((t) => !isLive(t))
const errorsLive = new Map<string, { n: number; bots: Set<string> }>()
for (const t of live) if (!filled(t) && t.error) {
  const k = t.error.replace(/\{.*\}/, '').replace(/\d+(\.\d+)?/g, '#').slice(0, 120)
  const e = errorsLive.get(k) ?? { n: 0, bots: new Set() }
  e.n++; e.bots.add(nameOf(t.botId)); errorsLive.set(k, e)
}

// ── vetoes ─────────────────────────────────────────────────────────────────
interface Veto { m: NightMissed; contract: string; side: string; p: number; result: 'yes' | 'no' | null; hit: boolean | null; netC: number | null; flat: number | null }
const seen = new Set<string>()
const vetoes: Veto[] = []
for (const m of missed) {
  const k = `${m.botId}|${m.gate}|${m.signalKey}`
  if (seen.has(k)) continue
  seen.add(k)
  const c = missedContract(m, gameLines)
  const p = m.play.marketP
  if (!c || p == null || p <= 0.01 || p >= 0.99) continue
  const r = results[c.contract] ?? null
  const hit = r ? r === c.side : null
  const net = hit === null ? null : (hit ? 1 : 0) - p - kalshiFee(p)
  vetoes.push({ m, contract: c.contract, side: c.side, p, result: r, hit, netC: net === null ? null : net * 100, flat: net === null ? null : (5 / p) * net })
}
const gateWords: Record<string, string> = {
  min_edge: 'edge under the minimum', max_edge: 'edge over the maximum', min_chance: 'chance under the minimum', no_venue: 'no venue could take it',
  quarter_not_enabled: 'quarter switched off', prop_not_top: 'player outside the top players', no_reading: 'no live reading', final_seconds: 'final seconds',
  pregame_wait: 'too early before the game', label_not_enabled: 'kind of signal switched off', label_never_traded: 'kind never traded', clock_unknown: 'game clock unknown',
  under_edge: 'under side short of its edge', not_our_pick: 'not our pick', pick_only: 'only our pick', no_trigger: 'no trigger', game_cap: 'game cap reached',
  opposes_position: 'against a position held', held_by_other_bot: 'another bot holds it', max_trades_today: 'daily trade cap', prop_side_off: 'prop side switched off',
  stale_numbers: 'numbers too old', prop_line: 'too far from the line', game_entered: 'already in this game', overtime: 'overtime', kelly_zero: 'sizing said zero'
}
const gw = (g: string): string => `${esc(g)}<div class="muted small">${esc(gateWords[g] ?? '')}</div>`
interface VSum { n: number; settled: number; hit: number; perC: number; flat: number; hitWithEdge: number; withEdge: number; edgeFlat: number }
const vsum = (vs: Veto[]): VSum => {
  const s = vs.filter((v) => v.hit !== null)
  const e = s.filter((v) => (v.m.play.edgePp ?? 0) >= 3)
  return {
    n: vs.length, settled: s.length, hit: s.filter((v) => v.hit).length,
    perC: s.length ? s.reduce((a, v) => a + v.netC!, 0) / s.length : 0, flat: s.reduce((a, v) => a + v.flat!, 0),
    withEdge: e.length, hitWithEdge: e.filter((v) => v.hit).length, edgeFlat: e.reduce((a, v) => a + v.flat!, 0)
  }
}
const groups = new Map<string, Veto[]>()
for (const v of vetoes) { const k = `${v.m.botId}|${v.m.gate}`; groups.set(k, [...(groups.get(k) ?? []), v]) }
const botMode = new Map<string, string>()
try {
  for (const f of readdirSync(join(root, 'settings', 'bots'))) {
    const b = JSON.parse(readFileSync(join(root, 'settings', 'bots', f), 'utf8')) as { id: string; mode: string; enabled: boolean }
    botMode.set(b.id, `${b.mode}${b.enabled ? '' : ', off'}`)
  }
} catch { /* modes unknown */ }

// ── combos ─────────────────────────────────────────────────────────────────
const comboHit = (legs: { contract: string; side: string }[]): boolean | null => {
  let all = true
  for (const l of legs) {
    const side = l.side === 'OVER' ? 'yes' : l.side === 'UNDER' ? 'no' : l.side
    const r = l.contract ? results[l.contract] : undefined
    if (!r) return null
    if (r !== side) all = false
  }
  return all
}
const hitCell = (h: boolean | null): string => (h === null ? '<span class="muted">not settled</span>' : h ? '<b class="good">every leg hit</b>' : '<span class="bad">missed</span>')

// ── page ───────────────────────────────────────────────────────────────────
const S: string[] = []
const liveS = sumOf(live), paperS = sumOf(paper)
const settledV = vetoes.filter((v) => v.hit !== null)
S.push(`<h1>Every trade and every veto, ${esc(first)} to ${esc(last)}</h1>`)
S.push(`<p class="lede">Trading days run through the night, so Sunday's late games count to Sunday. Live is real money on Kalshi or Novig; paper is priced off the live books. A veto is a play a bot looked at and passed on; it is graded as if bought at the price the market showed when the bot passed, after Kalshi's fee, at $5 a play.</p>`)
S.push(`<div class="cards">
<div class="card"><div class="k">Live</div><div class="v ${cls(liveS.pnl)}">${money(liveS.pnl)}</div><div class="muted">${liveS.won}-${liveS.lost} on ${liveS.settled} settled, ${liveS.placed - liveS.filled} not filled</div></div>
<div class="card"><div class="k">Paper</div><div class="v ${cls(paperS.pnl)}">${money(paperS.pnl)}</div><div class="muted">${paperS.won}-${paperS.lost} on ${paperS.settled} settled</div></div>
<div class="card"><div class="k">Vetoes graded</div><div class="v">${settledV.length}</div><div class="muted">${pct(settledV.filter((v) => v.hit).length / Math.max(1, settledV.length))} hit, of ${vetoes.length} plays passed on</div></div>
<div class="card"><div class="k">Combos</div><div class="v">${tickets.filter((t) => t.legs?.length).length} bought</div><div class="muted">${combos.length} bot attempts refused, ${shown.length} shown on Combos</div></div>
</div>`)

S.push('<h2>Live and paper, by night</h2>')
S.push(table(SUM_HEAD, [
  ...days.map((d) => sumRow(`Live ${d}`, sumOf(live.filter((t) => tradingDay(t.createdAt) === d)))), sumRow('<b>Live, weekend</b>', liveS),
  ...days.map((d) => sumRow(`Paper ${d}`, sumOf(paper.filter((t) => tradingDay(t.createdAt) === d)))), sumRow('<b>Paper, weekend</b>', paperS)
], [1, 2, 3, 6, 7, 8, 9, 10, 11]))

S.push('<h2>Each bot</h2>')
S.push(table(['Bot', 'Mode', ...SUM_HEAD.slice(1)], byBot(tickets).map(([id, ts]) => { const r = sumRow(esc(nameOf(id)), sumOf(ts)); return [r[0]!, isLive(ts[0]!) ? 'live' : 'paper', ...r.slice(1)] }), [2, 3, 4, 7, 8, 9, 10, 11, 12]))

if (errorsLive.size) {
  S.push('<h2>Live orders that never filled</h2>')
  S.push(table(['Why', 'Orders', 'Bots'], [...errorsLive.entries()].sort((a, b) => b[1].n - a[1].n).map(([k, e]) => [esc(k), String(e.n), esc([...e.bots].join(', '))]), [1]))
}

S.push('<h2>Every live trade</h2>')
S.push(table(TRADE_HEAD, tradeRows(live)))

S.push('<h2>Every paper trade, by bot</h2>')
for (const [id, ts] of byBot(paper)) {
  const s = sumOf(ts)
  S.push(`<details><summary><b>${esc(nameOf(id))}</b> · ${s.won}-${s.lost} · <span class="${cls(s.pnl)}">${money(s.pnl)}</span> · ${s.placed} placed</summary>${table(TRADE_HEAD, tradeRows(ts))}</details>`)
}

S.push('<h2>Vetoes, graded</h2>')
S.push('<p>Each row is one bot and one reason. A reason that shows a profit here cost money by saying no; one that shows a loss saved money. "With a 3+ edge" is the plays where our number was at least 3 points over the price, the ones the bot was closest to taking.</p>')
const vRows = [...groups.entries()].map(([k, vs]) => ({ k, vs, s: vsum(vs) })).filter((g) => g.s.settled > 0).sort((a, b) => b.s.flat - a.s.flat)
S.push(table(['Bot', 'Mode', 'Reason', 'Plays', 'Settled', 'Hit', 'A contract', 'At $5 a play', 'With a 3+ edge: hit', 'At $5'], vRows.map(({ k, s }) => {
  const [bot, gate] = k.split('|') as [string, string]
  return [esc(nameOf(bot)), esc(botMode.get(bot) ?? ''), gw(gate), String(s.n), String(s.settled), `${s.hit} (${pct(s.hit / s.settled)})`, `<span class="${cls(s.perC)}">${s.perC.toFixed(1)}c</span>`, `<b class="${cls(s.flat)}">${money(s.flat)}</b>`, s.withEdge ? `${s.hitWithEdge} of ${s.withEdge}` : '', s.withEdge ? `<span class="${cls(s.edgeFlat)}">${money(s.edgeFlat)}</span>` : '']
}), [3, 4, 5, 6, 7, 9]))

S.push('<h2>Every veto that hit</h2>')
S.push('<p>By bot and reason, the plays that would have won, biggest return first. Long shots that hit lead each list, so read the price beside each.</p>')
for (const { k, vs, s } of vRows) {
  const hits = vs.filter((v) => v.hit).sort((a, b) => b.flat! - a.flat!)
  if (!hits.length) continue
  const [bot, gate] = k.split('|') as [string, string]
  S.push(`<details><summary><b>${esc(nameOf(bot))}</b> · ${esc(gate)} · ${hits.length} hit of ${s.settled} · <span class="${cls(s.flat)}">${money(s.flat)} at $5 a play, misses included</span></summary>${table(
    ['When (ET)', 'Play', 'Kind', 'Price', 'Our chance', 'Edge', 'Why passed', 'At $5'],
    hits.map((v) => [esc(et(v.m.at)), esc(v.m.title), esc(tags(v.m)), `${Math.round(v.p * 100)}c`, v.m.play.ourP != null ? pct(v.m.play.ourP) : '', v.m.play.edgePp != null ? `${v.m.play.edgePp.toFixed(1)}` : '', esc(v.m.detail).slice(0, 140), `<span class="good">${money(v.flat!)}</span>`]),
    [3, 4, 5, 7])}</details>`)
}

if (skips.length) {
  const m = new Map<string, number>()
  for (const s of skips) m.set(`${s.botId}|${s.gate}`, (m.get(`${s.botId}|${s.gate}`) ?? 0) + 1)
  S.push('<h2>Bot level holds</h2><p>Times a bot stopped before looking at plays at all, such as a daily cap or the kill switch.</p>')
  S.push(table(['Bot', 'Reason', 'Times'], [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => { const [b, g] = k.split('|') as [string, string]; return [esc(nameOf(b)), esc(g), String(n)] }), [2]))
}

S.push('<h2>Combos</h2>')
const comboTickets = tickets.filter((t) => t.legs?.length)
S.push('<h3>Bought</h3>')
S.push(table(TRADE_HEAD, tradeRows(comboTickets)))
S.push('<h3>Bot combo attempts that were refused</h3>')
const comboSeen = new Set<string>()
S.push(table(['When (ET)', 'Bot', 'Combo', 'Chance', 'Legs one by one', 'Why refused', 'How it came out'], combos.filter((c) => { const k = `${c.botId}|${c.key}|${c.outcome}`; if (comboSeen.has(k)) return false; comboSeen.add(k); return true })
  .map((c) => [esc(et(c.at)), esc(nameOf(c.botId)), esc(c.legs.map((l) => l.title).join(' + ')), c.chance != null ? pct(c.chance) : '', c.legsPriceC != null ? `${c.legsPriceC.toFixed(1)}c` : '', esc(c.detail).slice(0, 160), hitCell(comboHit(c.legs))])))
S.push('<h3>Shown on the Combos screen</h3>')
S.push(table(['When (ET)', 'Sport', 'Group', 'Combo', 'Chance', 'Worth or estimate', 'How it came out'], shown.map((s) => [esc(et(s.at)), esc(s.sport), esc(s.group), esc(s.title), pct(s.chance), `${s.estimateC.toFixed(1)}c`, hitCell(comboHit(s.legs))])))
if (quotes.length) {
  S.push('<h3>Maker quotes asked for</h3>')
  S.push(table(['When (ET)', 'Kind', 'Legs one by one', 'Fair', 'Quote', 'Quote over fair'], quotes.map((q) => [esc(et(q.at)), esc(q.kind), `${q.legsC.toFixed(1)}c`, `${q.fairC.toFixed(1)}c`, `${q.quoteC.toFixed(1)}c`, `<span class="bad">${(q.quoteC - q.fairC).toFixed(1)}c</span>`]), [2, 3, 4, 5]))
}

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Weekend review</title>
<style>
:root{--bg:#fbfbfa;--fg:#1d1d1f;--muted:#6e6e73;--line:#e3e3e6;--card:#fff;--good:#1a7f37;--bad:#c62828;--head:#f2f2f4}
@media (prefers-color-scheme:dark){:root{--bg:#161618;--fg:#ececef;--muted:#9a9aa1;--line:#2c2c31;--card:#1f1f23;--good:#4ec36b;--bad:#ff6b6b;--head:#232327}}
body{background:var(--bg);color:var(--fg);font:14px/1.5 -apple-system,"Segoe UI",system-ui,sans-serif;margin:0;padding:24px 16px 80px;max-width:1280px;margin:auto}
h1{font-size:24px;margin:0 0 6px}h2{font-size:18px;margin:32px 0 8px}h3{font-size:15px;margin:18px 0 6px}
.lede{color:var(--muted);max-width:820px}.muted{color:var(--muted)}.small{font-size:12px}.good{color:var(--good)}.bad{color:var(--bad)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:18px 0}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}.k{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.04em}.v{font-size:24px;font-weight:600;margin:2px 0}
.scroll{overflow-x:auto;border:1px solid var(--line);border-radius:10px;background:var(--card);margin:6px 0 12px}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{padding:6px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{background:var(--head);font-weight:600;position:sticky;top:0}td.n,th.n{text-align:right;white-space:nowrap}tr:last-child td{border-bottom:0}
details{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:8px 12px;margin:6px 0}summary{cursor:pointer}
</style></head><body>${S.join('\n')}<p class="muted small">Built ${esc(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' }))} ET from this computer's records; ${todo.length} results read from Kalshi.</p></body></html>`
const out = join(outDir, `${first}_to_${last}.html`)
writeFileSync(out, html)
console.log(`${out}: ${tickets.length} tickets (${live.length} live), ${vetoes.length} vetoes (${settledV.length} settled), ${combos.length} combo attempts, ${shown.length} shown`)
