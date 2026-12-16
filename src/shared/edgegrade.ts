// How an edge is graded on a screen (the LazyEdge brand guide, 2026-12-15:
// "EDGE graded good, watch or bad with a word beside it", never colour alone).
// The edge is our chance minus the price, in points, before the fee.
//   edge     5 points or more: on our side with room for the fee
//   thin     0 to under 5: the fee takes most of it (live fills at a 3 to 6
//            point stated edge lost money in the 2026-12-14 replay)
//   against  under 0: the market beats our number
export type EdgeGrade = 'edge' | 'thin' | 'against'
export const THIN_UNDER_PP = 5

export function edgeGrade(edgePp: number): EdgeGrade {
  return edgePp >= THIN_UNDER_PP ? 'edge' : edgePp >= 0 ? 'thin' : 'against'
}
// The class that colours it: good, warn (watch) or bad.
export const EDGE_CLASS: Record<EdgeGrade, string> = { edge: 'good', thin: 'warn', against: 'bad' }

// Why there is no edge to show, in words, instead of an empty cell.
export function missingEdgeWhy(ourP: number | null | undefined, priceShown: boolean): string {
  if (ourP === null || ourP === undefined) return 'no number yet'
  if (!priceShown) return 'no price'
  return 'not measured'
}
