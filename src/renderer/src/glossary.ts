// Plain English for every term a user meets on the Bots and Board screens.
// One source for the hover tips, the Board's verdicts and the Help screen, so
// a term means the same thing everywhere. Label wording follows the API guide
// (/v1/skill); everything else describes what src/main/rules/gates.ts does.

export interface Term { term: string; text: string }
export interface Section { title: string; intro?: string; terms: Term[] }

const t = (term: string, text: string): Term => ({ term, text })

// The plain name shown for each label code. The code stays what the API sends,
// the settings save and the export writes; only the screens show the name.
export const LABEL_NAMES = {
  PRICE_GAP: 'Priced under our number',
  MEASURED: 'Proven pattern',
  LEAN: 'Small gap',
  RATING_Q: 'Disagrees with sportsbooks',
  ROLE_Q: 'Player role in question',
  TAIL_RUNG: 'Side spread line',
  COMEBACK: 'NFL team behind',
  ILLIQUID: 'Too thin to trade',
  ROLE_PRICED: 'Role already priced in',
  UNPRICED: 'No price',
  NONE: 'No label'
} as const

export const labelName = (code: string): string => (LABEL_NAMES as Record<string, string | undefined>)[code.toUpperCase()] ?? code

export const GLOSSARY: Section[] = [
  {
    title: 'How a bot works',
    intro: 'A bot is a list of settings. Every cycle the engine reads the LazyEdge board, rereads the live price for each play the bot covers, and runs it through the checks below in order. The first check that fails stops the trade and is written down with its reason. A play that passes every check is placed. Nothing else decides.',
    terms: [
      t('Paper', 'Trades a local practice ledger against the real order books. No money moves. Paper results show what your settings would have done at prices that really existed. A paper bot never stops for its daily trade count or loss stop, so a test runs the whole night.'),
      t('Live', 'Sends real orders with your money to the venues you have a key for. The bot\'s mode is the only switch: pick Live and it trades, and only the kill switch stops it. A live bot that cannot trade, with no key or no balance, says so in red.'),
      t('Honest chance', 'The chance every bot check reads. It starts as our number and is only ever lowered. In NBA games from the 3rd quarter, when a team is down 5 or more, it is pulled halfway down to how often teams in that exact spot really came back. Then, once at least 10 of your own plays like it have settled, it is lowered if they won less often than we said. The edge, the minimum chance and Kelly sizing all use it, so a trailing team whose edge comes only from a hopeful number stops passing. The Board shows both numbers and why.'),
      t('Kill switch', 'Stops every live order at once and cancels any order still waiting to fill, exit sells included. Paper bots keep running.'),
      t('Day profit lock', 'Cash out all, done for you. Set on the Account screen: once the day is up your target percent, the app cashes out on its own, at once or after the day gives back a set number of points from its best. It watches live money or paper and sells only what it watches: a paper lock never touches a live position. It measures the day against the account value at its first reading, and fires at most once a day while the engine runs.'),
      t('Cash out all','Locks in where you are, across every bot at once. Every bot is switched off, the kill switch goes on, and every open position, live and paper, is sold now at the best bid, as far as the bid goes. You can choose to sell only positions in profit. Whatever cannot be sold is held to settlement, and the app lists each one and why.'),
      t('Rules engine', 'The bot trades on the numbers alone. If a play passes every setting, it is placed.'),
      t('Agent', 'Your AI model sees only plays that already passed every setting and can decline any of them. It can never add a trade or change a setting.'),
      t('Poll every', 'How often the bot checks for new plays, in seconds. Each bot keeps its own pace; none checks faster than every ten seconds.'),
      t('Hold to settlement', 'The position is kept until the market settles. This is every bot\'s exit unless you choose another.')
    ]
  },
  {
    title: 'Exit: how a bot gets out',
    intro: 'Each bot picks one. Whatever an exit has not sold when the market settles is settled like any other position. Exits work on paper and on Kalshi; anything bought elsewhere is held to settlement.',
    terms: [
      t('Exit', 'How the bot closes a position: hold it to settlement, rest a sell at a set price the moment it fills, sell at the market once the price reaches that mark, or sell at the market a set time after the entry, whatever the price.'),
      t('Sell after', 'With the time exit: minutes after the entry to sell at the bid, whatever the price, and never sooner because the gap closed. On c2 games the market moved toward our number over minutes, not seconds: in the 4th quarter about 3c after 5 minutes and 8c after 15, before costs. A sell that finds no bid tries again each cycle, and what never sells is held to settlement.'),
      t('Or at the end of the quarter', 'With the time exit: also sell when the quarter the entry was made in ends, if that comes before the minutes are up. With no readable clock only the minutes count.'),
      t('Widest book', 'The most cents the ask may sit above the bid on the side bought. A wide book costs the spread on the way in and again on the way out, which is what sank 60 second scalps. Leave it empty for no limit. With a limit set, a book whose bid cannot be read is refused. Kalshi books only.'),
      t('One entry a game', 'Once the bot has bought on a game, it never buys on that game again that day, even after it has sold out. Without it, a bot with an exit may enter the same game again once it has sold.'),
      t('Limit exit', 'The moment the entry fills, the bot rests a sell on the book at the entry price plus your target, for example bought at 55c, sell at 65c. It sells only if a buyer pays that price. On paper it fills once the real bid reaches the price, as a maker.'),
      t('Cash out at the mark', 'The bot watches the book every cycle and sells at the bid the moment the bid reaches the entry price plus your target. It sells only what the bid offers, never more than it holds, and pays the taker fee.'),
      t('Exit target', 'Cents above the entry price to sell at. 10 means bought at 55c, sold at 65c or better, before fees.'),
      t('Trading both sides', 'Once everything a bot held in a market has sold, it holds nothing there, so it may enter that game again, on either side. Never bet against itself still blocks the other side while a position is open.')
    ]
  },
  {
    title: 'Market: what a bot looks at',
    terms: [
      t('Sports', 'Which leagues this bot reads. WC (World Cup) is not wired yet.'),
      t('Lanes', 'The kinds of bet this bot may take. Hover each one for what it means.'),
      t('MONEYLINE', 'Which team wins the game.'),
      t('SPREAD', 'Whether a team wins by more than a number of points, for example "Kansas City wins by over 3.5".'),
      t('TOTAL', 'Whether both teams together score over or under a number of points.'),
      t('TEAM_TOTAL', 'Whether one team scores over or under a number. Not yet graded by LazyEdge, so it is off by default.'),
      t('PROP', 'A player stat. NBA props are points, rebounds, assists and threes made over or under a line, before the tip and in game; NFL props such as passing yards come with the live plays. Not yet graded by LazyEdge.'),
      t('COMBO', 'Ties plays the bot would take on its own into one Kalshi combo, one leg per game, and buys it when our chance that every leg hits beats the price. Our chance is the legs\' chances multiplied, which is fair across different games; same game combos wait for LazyEdge\'s parlay pricing. Combos have no order book, so each is priced by asking Kalshi\'s market makers for a quote. A quote that does not add up against what the legs cost one by one is refused.'),
      t('Combos only', 'The bot uses the plays it approves only as combo legs and never buys them alone.'),
      t('Quarters','In game plays trade only in the quarters you tick, so you choose the quarter a bot starts in. Untick Q1 to start in the second quarter. Pregame plays are not affected, and overtime follows No entries in overtime.'),
      t('Phase','Pregame trades only before kickoff or tip: once a game starts, or its start cannot be read, its plays count as live. Live trades during the game, which includes NFL hot plays and NBA live edges. Both does both.'),
      t('Hot play', 'A live NFL edge that met LazyEdge\'s hot plays rule during a game. Bots set to Live or Both phase can trade them.'),
      t('Labels', 'Every play arrives with a label saying why it is on the board. A bot trades only the labels switched on. Nearly every NBA play, moneylines, picks, props and the best spread line, arrives as Priced under our number, so an NBA bot needs that one on. The API and the export use the short codes shown in each tip.'),
      t(LABEL_NAMES.PRICE_GAP, 'Our chance that the contract pays is above its price. Nearly every play carries it: every NBA moneyline, pick, prop and best spread line, NFL board rows and live plays, and MLB edges, so switching it off stops almost everything. How big the gap must be is set by Minimum edge, or by Our chance above the price on a bot that buys our pick. On the NFL board the API gives it only to a gap of 3 or more points on a tight quote. Code PRICE_GAP.'),
      t(LABEL_NAMES.MEASURED, 'A situation LazyEdge has tracked in graded results and found the market slow to price, such as the market under reacting after an NFL turnover. Comes with NFL live plays and MLB totals. Code MEASURED.'),
      t(LABEL_NAMES.LEAN, 'Our number and the market differ, but by less than a price gap. NFL board rows and MLB totals outside the measured pattern. Code LEAN.'),
      t(LABEL_NAMES.RATING_Q, 'Our number and the consensus of eleven sportsbooks disagree by 5 or more total points or 4 or more spread points. A disagreement with the books rather than a price on a venue, so most of these rows have nothing to buy. NFL board only. Code RATING_Q.'),
      t(LABEL_NAMES.ROLE_Q, 'LazyEdge and the venue disagree on how much a player will play, a depth chart question. NFL board only. Code ROLE_Q.'),
      t(LABEL_NAMES.TAIL_RUNG, 'An NBA spread line away from the best one. Each game\'s spread ladder has one best line, which arrives as Priced under our number; every other line arrives as this. Code TAIL_RUNG.'),
      t(LABEL_NAMES.COMEBACK, 'An NFL team that is behind, offered on every refresh of the live game with the score, the clock and the live engine\'s chance it still wins. Only a bot that switches this on reads it, so the score and time limits decide which comebacks it buys. Code COMEBACK.'),
      t('Too thin, already priced in, no price', 'Shown by the API but never ranked, and no bot can trade them: the book is too thin to trade (ILLIQUID), the market has already priced in the player\'s role (ROLE_PRICED), or there is no price to buy at (UNPRICED).'),
      t('Venues', 'Where the bot prices and trades, among the venues you have saved a key for. A venue with no key is greyed out; with one key, that venue is always used. When both have the contract, the best price after fees wins. A live bot skips a venue that has no usable balance.')
    ]
  },
  {
    title: 'Entry: when a play is good enough',
    terms: [
      t('Buy on', 'What a trade is chosen on. The edge buys where our chance beats the price by the minimum edge and expected value. Our pick buys only the side our number has winning, at the minimum chance and inside the price band, and the edge and EV minimums are not used, but it never buys at a negative EV: a price at or above our chance, after the fee, is refused (since 18 December 2026). Graded NBA games showed our picks winning more often than we said, so the edge pointed at the other team; on 169 games it is promising and not yet proven, so prove it on paper first. NBA moneylines carry a pick on every game; other plays are bought only when the feed already backs our pick.'),
      t('Our chance above the price', 'Bots that buy our pick only. The fewest probability points our chance must sit above the price you pay: at 74% and 3 points, the bot pays 71c at most. Leave it empty to buy our pick at any price under our chance that still pays after the fee. The graded NFL season made its money on our pick at 70% or more priced under our number.'),
      t('Edge (pp)', 'Probability points: our chance that the contract pays minus the market\'s. 62% against 55% is a 7pp edge.'),
      t('Minimum edge', 'Plays with a smaller edge than this are skipped.'),
      t('EV after fees', 'Expected profit per contract in cents, after the venue\'s fee and the edge haircut, at the price you would actually pay. A play must clear this to trade.'),
      t('Edge haircut', 'Shrinks our claimed edge before the EV check, because measured results showed models are overconfident. 0.5 counts half the edge; 1.0 trusts it fully.'),
      t('Maximum price age', 'A price older than this many seconds is treated as stale and never traded on.'),
      t('Price band', 'Only buy contracts priced between these two numbers, in cents. Very cheap and very expensive contracts are where small model errors cost the most.'),
      t('Require a game event trigger', 'Only take hot plays that LazyEdge tied to a game event in its reasons. Pregame rows never carry one, so this limits the bot to live plays.'),
      t('Measured edges only', 'Only take plays marked measured, the kinds of edge LazyEdge has checked against real results.'),
      t('Minimum chance to hit', 'The lowest chance, by LazyEdge\'s number, that the contract bought pays out, set before the game and for each quarter. A player prop at 74% passes a 72% minimum in the second quarter and is skipped at an 80% minimum in the fourth. 0 means no minimum. Overtime uses the fourth quarter\'s.'),
      t('Most points behind', 'For moneyline and spread plays during a game: the most points the team the bot would back may be behind, set for each quarter. 10 in the fourth means a team down 11 with six minutes left is skipped, however good its price looks. A spread play on the NO side backs the other team. Empty means no limit, and 0 means never a team that is behind. It reads the live score, which only NBA plays carry for now, so other sports are not limited by it; with a limit set, an NBA play whose score cannot be read is skipped.'),
      t('Favorites only', 'For moneyline and spread plays: only back the team the market prices at 50% or more to win the game. A trailing or long shot team can carry a real edge and still lose most nights; this keeps the bot on the side more likely to win.')
    ]
  },
  {
    title: 'Size: how much to put on',
    terms: [
      t('Sizing', 'Kelly sizes each trade by its edge, so a trade with no edge is sized at nothing. Flat makes every trade the maximum per trade, whatever the edge, still held to your balance, the contract limit and the game cap. A bot that buys our pick needs Flat.'),
      t('Kelly', 'A standard formula for bet size from your edge and the price. Full Kelly is aggressive, so bots use a fraction of it.'),
      t('Kelly multiplier', 'The fraction of full Kelly to bet. 0.25 is quarter Kelly.'),
      t('Bankroll', 'The money Kelly sizes against. 0 uses the venue\'s live balance, so bets shrink after losses and grow after wins.'),
      t('Maximum per trade', 'No single trade costs more than this.'),
      t('Minimum per trade', 'A trade smaller than this is rounded up to it, because a tiny trade cannot pay its own fee.'),
      t('Maximum contracts per trade', 'A cap on contracts inside one trade, whatever the dollar size. It is not a count of trades; that is Maximum trades per day. At a few dollars a trade it rarely matters.'),
      t('Maximum share of equity per game', 'The most of your balance this bot can have at risk on one game across all its positions. 0.35 is 35%.')
    ]
  },
  {
    title: 'Guards: hard stops',
    terms: [
      t('No entry in the final', 'No new live trades with this many seconds or fewer left in the game.'),
      t('Cancel unfilled after', 'An order that has not filled after this many seconds is cancelled.'),
      t('Daily drawdown stop', 'The bot stops opening trades for the day once its settled trades are down this much after fees. The day runs from 4 AM to 4 AM your time. Open trades count once they settle, and deposits or withdrawals never count.'),
      t('Maximum trades per day', 'The bot stops opening trades after this many in a day. The day runs from 4 AM to 4 AM your time, so a late game counts with the night it started. It does not limit how much money is in play; on a live bot that is Maximum open exposure on the Account screen.'),
      t('No entries in overtime', 'No new trades once a game goes to overtime.'),
      t('One position per market', 'The bot holds at most one position in any one contract, on either side, however old the position is.'),
      t('Never bet against itself', 'The bot never takes a trade that bets against one it already holds on the same game: the other team to win, the other side of the same line, or a line that contradicts it. Bets that agree, such as a team to win and to cover, are still allowed.')
    ]
  },
  {
    title: 'Comeback runs, adds and waiting bids',
    intro: 'Three newer ways a bot can buy. Each is off until you switch it on, and each still meets every other setting on the bot.',
    terms: [
      t('Comeback runs', 'Turns the bot into a comeback bot: it buys only the team that is behind, in the third and fourth quarters, when the deficit is inside the range you set and teams in that spot have come back to within 3 points often enough. Switching it on sets the bot to NBA moneylines in game and its exit to Sell on the run. No other play reaches a comeback bot.'),
      t('Down at least', 'The fewest points the team may be behind when the bot buys. Empty means no floor.'),
      t('Down at most', 'The most points the team may be behind when the bot buys. A bigger deficit is skipped.'),
      t('Gets back within 3', 'How often teams in the same spot, the same deficit with the same time left, got back to within 3 points, measured over past games. The bot buys only at this percent or more.'),
      t('Points cut lately', 'Waits for a run to start: buys only once the trailing team has cut the lead by this many points in the last 3 minutes. Empty buys without waiting for a run.'),
      t('One add to a team it holds', 'Lets the bot buy a contract it already holds once more on the same game, in game, when the price is low and our number still sits well above it. Off by default. Every other play on the game still meets One position per market and One entry a game.'),
      t('Adds only in', 'The quarters an add may come in. A quarter the bot does not trade at all can never take an add.'),
      t('Adds only at or under', 'The most an add may pay, in cents. Adds on cheaper prices have held up better than adds near the top of the range.'),
      t('Our chance above the price, adds', 'How far our chance must sit above the price, in points, before the bot adds. Set it at or above the bot\'s usual minimum edge.'),
      t('Most an add may cost', 'The most one add may spend, in dollars. It also counts toward the bot\'s daily limits.'),
      t('How it buys', 'Take the ask buys at once at the best price offered. Bid at our value places a buy below an overpriced ask and waits for the price to come down. Bid under the ask first places a buy a cent or two under a good ask, waits, and takes the ask if it did not fill and the play still passes. Waiting orders pay a lower fee but fill most often when the price is falling for a reason. Kalshi only.'),
      t('Bid waits', 'How long a waiting bid stays on the book, in seconds, before the bot cancels it or, for Bid under the ask first, takes the ask instead. A pregame bid never waits past the start.'),
      t('Bid under the ask by', 'How many cents under the ask the waiting bid goes, from 1 to 5. One cent fills most often; more saves more when it fills and fills less.'),
      t('Prop sides switched off', 'A ticked stat and side is never bought by this bot. 3PM is threes made. Bots made before threes arrived start with both threes sides ticked, so none trades threes until you untick them.')
    ]
  }
]

export { GATES } from '@shared/gatewords'

const INDEX = new Map(GLOSSARY.flatMap((s) => s.terms.map((x) => [x.term.toLowerCase(), x.text] as const)))

// The tip for a term, by its name as shown, or '' when the glossary has none.
// tests/glossary.test.ts checks every term the screens use exists.
// A label code (PRICE_GAP) finds the tip of its plain name.
export function tip(term: string): string {
  return INDEX.get(term.toLowerCase()) ?? INDEX.get(labelName(term).toLowerCase()) ?? ''
}
