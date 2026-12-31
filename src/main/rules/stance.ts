// Which way a Kalshi contract bets, so a bot never bets against a position it
// already holds on the same game. Read from the ticker alone, by Kalshi's own
// naming: the series ends in GAME, SPREAD, TEAMTOTAL or TOTAL, and the last
// segment is a team code, a rung, or both ("-DAL", "-DEN11", "-IND24", "-49").
//
// A game has two teams, so YES on one team is the same bet as NO on the
// other. Two side bets agree when they name the same team on the same side,
// or different teams on different sides; anything else bets both ways, like
// YES on both moneylines or "A by over 3.5" with "A not by over 9.5". A
// ticker the table does not know has no stance and is never blocked by it.
import type { ContractSide } from '@shared/signal'

export interface Position { contract: string; side: ContractSide }

interface Stance { family: string; team: string | null }

export function stanceOf(contract: string): Stance | null {
  const parts = contract.toUpperCase().split('-')
  if (parts.length < 3) return null
  const series = parts[0]!
  const m = /^([A-Z]*)(\d*)$/.exec(parts[parts.length - 1]!)
  if (!m) return null
  const team = m[1] || null
  if (/TEAMTOTAL$/.test(series)) return team ? { family: `team_total:${team}`, team } : null
  if (/TOTAL$/.test(series)) return { family: 'total', team: null }
  if (/(GAME|SPREAD)$/.test(series)) return team ? { family: 'sides', team } : null
  return null
}

export function opposes(a: Position, b: Position): boolean {
  // The other side of the very same contract always bets against it, whatever
  // the market, player props included.
  if (a.contract.toUpperCase() === b.contract.toUpperCase()) return a.side !== b.side
  const x = stanceOf(a.contract)
  const y = stanceOf(b.contract)
  if (!x || !y || x.family !== y.family) return false
  if (x.family === 'sides') return (x.team === y.team) !== (a.side === b.side)
  return a.side !== b.side
}

// The Kalshi contract a Novig trade is the twin of: the signal's Kalshi quote
// on the same side, which pays exactly when the Novig outcome does. Null for a
// trade not on Novig, or a signal with no Kalshi quote on that side.
export function kalshiTwin(signal: { quotes: readonly { venue: string; contract: string; side: ContractSide }[] }, d: { venue: string; priceSource: string; side: ContractSide }): string | null {
  if (d.venue !== 'novig' && d.priceSource !== 'novig') return null
  return signal.quotes.find((q) => q.venue === 'kalshi' && q.side === d.side)?.contract ?? null
}

// The held position that is this very bet under another name, or null: the
// same contract and side, or the other team's game winner on the other side
// (YES on IND wins is NO on TEN wins). Spread rungs are left out on purpose:
// "IND by over 3.5" and "TEN not by over 6.5" lean the same way but pay on
// different scores. On 2026-12-20 a pregame bot bought IND wins on Novig and
// NO TEN wins on Kalshi, one bet twice, and both lost.
export function sameBetAs(p: Position, held: readonly Position[]): Position | null {
  const isGame = (c: string): boolean => /GAME$/.test(c.toUpperCase().split('-')[0] ?? '')
  return held.find((h) => {
    if (h.contract.toUpperCase() === p.contract.toUpperCase()) return h.side === p.side
    if (!isGame(h.contract) || !isGame(p.contract) || gameCode(h.contract) !== gameCode(p.contract)) return false
    const x = stanceOf(h.contract)
    const y = stanceOf(p.contract)
    return Boolean(x?.team && y?.team && x.team !== y.team && h.side !== p.side)
  }) ?? null
}

// The held position this one would bet against, or null.
export function opposedBy(p: Position, held: readonly Position[]): Position | null {
  return held.find((h) => opposes(p, h)) ?? null
}

const gameCode = (contract: string): string => String(contract.split('-')[1] ?? '').toUpperCase()

// Whether a combo the maker would hold bets against a game line we already
// hold on the same game (2026-12-09: "make sure we don't auto go
// against ourselves"). Holding YES on a combo bets for each leg; holding NO
// bets against each leg, since NO pays when any leg misses. Player props have
// no stance and are never checked: it is fine to hold those against a
// combo, as they trade in game. Returns the held contract it would oppose.
export function comboOpposes(legs: readonly Position[], hold: ContractSide, held: readonly Position[]): string | null {
  for (const l of legs) {
    if (!stanceOf(l.contract)) continue
    const lean: Position = { contract: l.contract, side: hold === 'yes' ? l.side : l.side === 'yes' ? 'no' : 'yes' }
    const hit = held.find((h) => gameCode(h.contract) === gameCode(l.contract) && opposes(lean, h))
    if (hit) return `${hit.side.toUpperCase()} ${hit.contract}`
  }
  return null
}
