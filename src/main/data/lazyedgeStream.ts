// Lazy Edge's own NBA stream (2026-12-08: "we can use the lazy
// edge web socket also if that's faster"). The API's guide says the stream is
// no faster than polling its rows every two seconds; what it adds is each new
// score "within a few seconds of the basket" as a SCORE_UPDATE. A player's
// points move only on a score, so the speed lane reads the props feed the
// moment one arrives instead of waiting for its next 3 second read.
//
// One of the four stream connections a key may hold. Sign in within 10
// seconds with {"type":"AUTH","key":...}; the text `ping` is answered `pong`.
// A release on the API's side closes every connection: reconnect.
import WebSocket from 'ws'
import { API_BASE } from '../config'
import { vault } from '../store/vault'

export interface ScoreUpdate { gameId: string; period: number | null; clock: string | null; home: number | null; away: number | null; seenAt: number; at: number }

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

// The scores in one SCORE_UPDATE message.
export function readScores(m: any, at = Date.now()): ScoreUpdate[] {
  if (m?.type !== 'SCORE_UPDATE' || !Array.isArray(m.scores)) return []
  return m.scores.flatMap((s: any) => s?.game_id === undefined ? [] : [{
    gameId: String(s.game_id), period: num(s.period), clock: s.clock === undefined || s.clock === null ? null : String(s.clock),
    home: num(s.home_score), away: num(s.away_score), seenAt: Date.parse(String(s.seen_at ?? '')) || at, at
  }])
}

export class LazyEdgeNbaStream {
  private ws: WebSocket | null = null
  private wanted = false
  private retryMs = 2000
  private ping: ReturnType<typeof setInterval> | null = null
  private fns = new Set<(s: ScoreUpdate) => void>()
  connectedAt: number | null = null
  lastScoreAt: number | null = null
  problem: string | null = null

  onScore(fn: (s: ScoreUpdate) => void): () => void { this.fns.add(fn); return () => this.fns.delete(fn) }
  connected(): boolean { return this.connectedAt !== null }

  start(): void {
    if (this.wanted) return
    this.wanted = true
    this.connect()
  }

  stop(): void {
    this.wanted = false
    this.clear()
    this.ws?.close()
    this.ws = null
  }

  private clear(): void { if (this.ping) clearInterval(this.ping); this.ping = null; this.connectedAt = null }

  private connect(): void {
    if (!this.wanted) return
    const key = vault.get('lazyedge.apiKey')
    if (!key) { this.problem = 'No LazyEdge API key yet.'; this.retry(); return }
    const url = `${API_BASE.replace(/^https:/, 'wss:').replace(/\/$/, '')}/v1/nba/ws/edges`
    const ws = new WebSocket(url, { handshakeTimeout: 10_000 })
    this.ws = ws
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'AUTH', key }))
      this.connectedAt = Date.now()
      this.problem = null
      this.retryMs = 2000
      this.ping = setInterval(() => { try { ws.send('ping') } catch { /* closing */ } }, 25_000)
    })
    ws.on('message', (data: Buffer) => {
      const text = data.toString()
      if (text === 'pong') return
      let m: any
      try { m = JSON.parse(text) } catch { return }
      for (const s of readScores(m)) { this.lastScoreAt = s.at; for (const fn of this.fns) fn(s) }
    })
    ws.on('error', (err) => { this.problem = `LazyEdge stream: ${err.message.slice(0, 120)}` })
    ws.on('close', (code) => {
      if (this.ws !== ws) return
      this.ws = null
      this.clear()
      // 4005: the plan behind the key does not include the stream; asking
      // again will not change that, so the lane keeps to its 3 second reads.
      if (code === 4005) { this.problem = "Your LazyEdge plan does not include the live stream, so the tracker reads every 3 seconds instead."; this.wanted = false; return }
      if (code >= 4000) this.problem = `The LazyEdge stream closed (code ${code}); trying again.`
      this.retry()
    })
  }

  private retry(): void {
    if (!this.wanted) return
    const ms = this.retryMs
    this.retryMs = Math.min(60_000, this.retryMs * 2)
    setTimeout(() => this.connect(), ms)
  }
}
