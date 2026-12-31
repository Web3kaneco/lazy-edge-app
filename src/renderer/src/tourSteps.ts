// The walkthrough shown once after an update (0.11.0, 2026-12-15): what is new
// since the last public release, one screen at a time. It opens by itself the
// first time this version starts, and again from Settings, Help. The update
// guide (docs/update-guide) walks the same steps with pictures, so a change
// here belongs there too.

export interface TourStep {
  // The screen and view the step opens. Null keeps the current one.
  screen: string | null
  view?: string
  // What the step lights up: an element the app tags with data-tour.
  target?: string
  title: string
  text: string
}

// Bump when the tour changes, so everyone sees the new one once.
export const TOUR_ID = '0.11'
const KEY = 'ui.tourSeen'

export const TOUR: TourStep[] = [
  {
    screen: 'Home', view: 'Today',
    title: 'New in LazyEdge 0.11',
    text: 'A new look, plain words on every screen, and new ways for a bot to buy. This walk through takes about a minute. Skip it any time, and take it again from Settings, Help.'
  },
  {
    screen: 'Home', view: 'Today', target: 'brand',
    title: 'One look, one orange',
    text: 'The app now follows the LazyEdge broadcast look: one dark ground, and orange only for our number and the one button that matters on each screen. Every other button is an outline.'
  },
  {
    screen: 'Home', view: 'Today', target: 'decisions',
    title: 'Decisions in words',
    text: 'Every decision says what happened and why in plain words, such as "Skipped: Edge is under your minimum". Below it, each venue card opens its own record, and the Kalshi card lists the rewards Kalshi paid you by month.'
  },
  {
    screen: 'Bots', view: 'Live board', target: 'nav-Bots',
    title: 'The edge, graded',
    text: 'The Live board shows every play LazyEdge published, grouped by game, and what each of your bots would do with it. The edge now carries a word: edge at 5 points or more, thin under 5 where the fee takes most of it, and against when the market beats our number.'
  },
  {
    screen: 'Bots', view: 'My bots', target: 'nav-Bots',
    title: 'New ways for a bot to buy',
    text: 'Open a bot to find them. How it buys can now bid a cent or two under the ask and wait. Comeback runs buys only the team that is behind in the second half. One add lets a bot buy a team it holds once more when the price drops. Each is off until you switch it on; hover any ? for what it does.'
  },
  {
    screen: 'Bots', view: 'My bots', target: 'nav-Bots',
    title: 'Props: near even lines and threes',
    text: 'Prop line can buy in game props only on rungs priced near even, where a win pays about what it risks. Threes made props are new beside points, rebounds and assists. Every bot you had before starts with threes switched off under Prop sides switched off; untick them on a bot that should trade threes.'
  },
  {
    screen: 'Combos', view: 'NBA', target: 'nav-Combos',
    title: 'Combos, graded and one click',
    text: 'Every combo carries a LazyEdge grade from A to F against what Kalshi\'s prices say it is worth, with the crowd beside it. Get price asks Kalshi\'s market makers for a real quote, Buy takes it in one click, and an open combo can be locked in or cashed out. Team line combos and The Stack, every NFL game, are new too.'
  },
  {
    screen: 'Maker', view: 'Combo maker', target: 'nav-Maker',
    title: 'Combo maker',
    text: 'Answers other traders\' combo requests on Kalshi with real quotes from your account, inside the caps you set. You choose which combos it answers, now including parlays all on one game, and the price and limits for each. It is off until you switch it on and confirm, and it says why each request went unquoted.'
  },
  {
    screen: 'Settings', view: 'Preferences', target: 'advanced-screens',
    title: 'Advanced screens',
    text: 'Show advanced screens adds Speed to the menu. Its lag tracker times each decided prop rung: when the play happened, when we saw it, and when Kalshi\'s price showed it. Its fast lane, off every time the app starts, buys a rung the box score has crossed while Kalshi still offers it under your price.'
  },
  {
    screen: 'Home', view: 'Suggestions', target: 'ask',
    title: 'Your AI, on your terms',
    text: 'Ask LazyEdge answers questions about your bots, your record and the markets, and can draft a change for you to apply. In Settings, Keys you choose what the AI may do on its own and set a daily spend limit; with no AI key the plain checks still run.'
  },
  {
    screen: 'Settings', view: 'Help', target: 'nav-Settings',
    title: 'That is everything',
    text: 'The full glossary is here in Help, and this walk through is at the top of it whenever you want it again. The update guide on the download page has the same steps with pictures.'
  }
]

export function tourDue(): boolean {
  try { return localStorage.getItem(KEY) !== TOUR_ID } catch { return false }
}
export function tourDone(): void {
  try { localStorage.setItem(KEY, TOUR_ID) } catch { /* shown again next start */ }
}
