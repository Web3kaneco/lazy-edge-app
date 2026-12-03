// Open trades for Home (the owner, 2026-12-02: "I have money in play but can't see
// what it is"). The venue's own positions are the truth, since they include
// trades placed from another computer; the ledger adds which bot made each
// one and what the play was. Paper trades exist only in the ledger.

export interface VenuePosition {
  venue: string
  contract: string
  side: 'yes' | 'no'
  contracts: number
  // What the position cost, as the venue reports it.
  costUsd: number | null
  // The market's own name, read when the ledger has no ticket for it.
  title?: string | null
  // What the contracts could be sold for now: the best bid on the held side.
  valueUsd?: number | null
}

export interface OpenTradeTicket {
  venue: string
  contract: string
  side: 'yes' | 'no'
  botName: string
  title: string
  createdAt: number
  status: string
  filledContracts: number
  costUsd: number
  pnlUsd: number | null
}

export interface OpenTrade {
  venue: string
  contract: string
  side: 'yes' | 'no'
  contracts: number
  costUsd: number | null
  valueUsd: number | null
  title: string
  // Every bot whose open ticket is on this position; empty when none is
  // (placed from another computer, or by hand on the venue).
  bots: string[]
  placedAt: number | null
}

const HOLDS = ['filled', 'partial']

export function openTrades(positions: VenuePosition[], tickets: OpenTradeTicket[]): OpenTrade[] {
  const out: OpenTrade[] = []
  for (const p of positions) {
    if (p.contracts <= 0) continue
    // A Novig contract is one outcome, so its side is the ticket's.
    const sideOk = (t: OpenTradeTicket): boolean => p.venue === 'novig' || t.side === p.side
    const mine = tickets
      .filter((t) => t.venue === p.venue && t.contract === p.contract && sideOk(t) && HOLDS.includes(t.status) && t.filledContracts > 0)
      .sort((a, b) => b.createdAt - a.createdAt)
    out.push({
      venue: p.venue, contract: p.contract, side: p.venue === 'novig' ? mine[0]?.side ?? p.side : p.side, contracts: p.contracts,
      costUsd: p.costUsd, valueUsd: p.valueUsd ?? null,
      title: mine[0]?.title ?? p.title ?? p.contract,
      bots: [...new Set(mine.map((t) => t.botName))],
      placedAt: mine.length ? Math.min(...mine.map((t) => t.createdAt)) : null
    })
  }
  for (const t of tickets) {
    if (t.venue !== 'paper' || !HOLDS.includes(t.status) || t.pnlUsd !== null || t.filledContracts <= 0) continue
    out.push({ venue: 'paper', contract: t.contract, side: t.side, contracts: t.filledContracts, costUsd: t.costUsd, valueUsd: null, title: t.title, bots: [t.botName], placedAt: t.createdAt })
  }
  // Real money first, then the newest.
  return out.sort((a, b) => Number(a.venue === 'paper') - Number(b.venue === 'paper') || (b.placedAt ?? 0) - (a.placedAt ?? 0))
}

// Kalshi's GET /portfolio/positions market_positions rows. position_fp is
// signed: above zero holds YES, below zero holds NO. Amounts are dollar
// strings in the fixed point API, cents in the old one.
export function kalshiPositions(rows: Record<string, unknown>[]): VenuePosition[] {
  const n = (d: unknown, c?: unknown): number | null => {
    if (d !== undefined && d !== null && d !== '' && Number.isFinite(Number(d))) return Number(d)
    if (c !== undefined && c !== null && c !== '' && Number.isFinite(Number(c))) return Number(c) / 100
    return null
  }
  const out: VenuePosition[] = []
  for (const r of rows) {
    const pos = Number(r.position_fp ?? r.position ?? 0)
    if (!Number.isFinite(pos) || pos === 0 || !r.ticker) continue
    out.push({ venue: 'kalshi', contract: String(r.ticker), side: pos > 0 ? 'yes' : 'no', contracts: Math.abs(pos), costUsd: n(r.market_exposure_dollars, r.market_exposure) })
  }
  return out
}
