# How the app uses data, and what keeps it compliant

This is the standard the app is held to. Every change that touches a venue, a key, a network call or a stored record should still pass it.

## What the app is

The app runs on the user's own computer and joins two sources:

1. **LazyEdge, through the user's own LazyEdge API key:** the numbers, the edges, the hot plays, the ladders, injuries and results.
2. **The exchange, through the user's own exchange API key:** prices, the user's balance and positions, and orders the user chooses to place.

The app is only useful with a LazyEdge key. Open sourcing the client exposes nothing that matters, because the key check and the plan check happen on the LazyEdge server.

## The one rule

Exchange data and exchange keys stay between the user's computer and the exchange. The app never sends LazyEdge anything from the user's Kalshi account or any Kalshi market data it reads: no key, balance, position list, order book or price feed.

The one exception is a report the user chooses to send. From the Report screen a user can send the LazyEdge team a play or a day of their own trades: what each bot traded, at what price and fee, and how it settled, with the bot's settings. That is the user's own trading record, shared by the user for help with their own trading. The report never holds a key, a password or a balance; the user reads all of it first; and it leaves only through the user's own email, never by the app.

| Flow | What travels |
|---|---|
| LazyEdge to the user's computer | LazyEdge numbers and edges |
| Kalshi to and from the user's computer | Prices, balance, positions and orders, and combo requests and quotes |
| Novig to and from the user's computer | Prices, balance, positions and orders on the user's own Novig account |
| The user's computer to LazyEdge | Only the LazyEdge API key on each call. No Kalshi key, no positions, no fills, no prices |
| The user's own email to LazyEdge support | Only a report the user wrote, read and sent: their own trades and bot settings, never a key, password or balance |
| GitHub to the user's computer | Release files and the team's notices file. The app sends only the request for the file |

This is what makes each user's use of Kalshi their own trading, which is the use Kalshi's Developer Agreement allows. Any AI provider a user connects is the user's own account, used with the user's own key for the user's own trading.

## Kalshi Developer Agreement v1.1, clause by clause

| Clause | What it requires | What the app does |
|---|---|---|
| §1, §4.1.1 | The API user must be a Kalshi member and accept the agreement. | The Kalshi key screen says the account and key are the user's own and that Kalshi's terms apply. |
| §3 | API use is limited to a member's own trading. | Orders go only to the account of the configured key. No shared or pooled accounts, no trading for anyone else. |
| §3.1 | No collecting, storing or sharing API data except for the member's own trading. | No telemetry, analytics or crash reports. Kalshi data is cached locally only and the app never uploads it. A user may email their own trades to support in a report they read first, for help with their own trading. The combo request log writes the NFL and NBA combo requests Kalshi's feed shows (the requester id the feed carries, the legs, the size and each leg's price at that moment) to files on the user's computer, capped per day and kept for the user's own maker: which requests to answer and how their legs settled. It is never uploaded or shared. |
| §3.2 | No facilitating other members' trading or account creation; no Kalshi password elsewhere. | API keys only, never the Kalshi password. No referral or sign up flows. |
| §3.3 | No market manipulation. | No place and cancel strategies. An exit order only ever sells contracts the bot already holds, sized to what it holds; a resting exit is cancelled only by the kill switch or the market closing, never to move a price. A combo is priced by a request for quote; a paper bot asks for a real quote and withdraws the request unaccepted once it is read, only for a combo the bot would take, at most six an hour across the app and never the same combo twice in fifteen minutes. The combo maker, off until the user switches it on and confirms, answers other members' combo requests with real two sided quotes from the user's own account. A taken quote is confirmed only if no leg's price moved more than 2 cents, never against a game line the user holds, and every quote is pulled when the maker is switched off or the kill switch is used. Orders carry Kalshi's self trade prevention. |
| §3.5 | No benchmarking or monitoring of Kalshi's performance. | Quote age is shown to the user. Nothing measures Kalshi's API latency or uptime. The Speed screen's lag tracker times the market, not Kalshi's systems: for a player prop rung the box score has already decided, when the play happened, when the app saw it, and when the market's price showed it. It exists to decide whether the user's own fast lane may buy, its records stay on the user's computer, and nothing from it is published or shared. |
| §3.7 | No sublicensing the API. | No relay server. Each install talks to Kalshi directly with its own key. |
| §3.8 | Secure, encrypted channels only. | HTTPS to every remote host. Plain http only to the user's own computer (sign in callback, a local Ollama model). |
| §4.2 | The member is responsible for key security. | Keys encrypted by Windows (DPAPI), never in plain files, logs or the repository. gitleaks runs in CI. |
| §4.3, §5 | Use the API efficiently and respect rate limits. | Backs off on 429 using Retry-After, caps retries, never retries an order, one key per user. |
| §2.2 | Kalshi can change the API. | Errors are shown, and a response that is not understood places no order. Orders carry `exchange_index: -1`. |
| §6.1, §6.4 | Kalshi keeps its marks; public statements about Kalshi need approval. | No venue name, logo or colour in the app's branding. Venue names inside the app are functional labels. |
| §7 | Kalshi's confidential information stays confidential. | Nothing non public about Kalshi's API in this repository. |

## The LazyEdge API

1. Each user brings their own LazyEdge key. API access is checked on the LazyEdge server on every call.
2. Respect the per key limit of 240 calls a minute, and call each feed on a cadence that matches how often it changes.
3. Handle the failure replies: 402 means the plan lapsed, 429 means slow down, and a 5xx reply may carry `retryable`, `retry_after_s` and `try_instead`.
4. LazyEdge data is for the user's own use in the app. The app does not republish it.
5. Prices come from the exchange with the user's own key, and edges come from LazyEdge.

## Helping users use the data well

1. **Data, not advice.** Show the LazyEdge number, the market price, the edge and the quote's age. The user sets the rules. No profit claims.
2. **Safe defaults.** Every bot starts in paper, with per trade and daily limits, a confirmation step before going live, and a kill switch that cancels open orders. The combo maker and the fast lane are off every time the app starts.
3. **No trading on a stale price.** Every bot refuses a price older than its own limit.
4. **Fees in every number.** Expected value is shown after the venue fee (Kalshi's is 0.07 × P × (1 − P) per contract).
5. **Venue on every number.** Every price says which venue it came from.
6. **Local logs only.** Trade logs stay on the user's computer.

## Other venues

1. **Polymarket:** each user is responsible for following Polymarket's terms where they live. The app never helps anyone get around a venue's location rules: no VPN guidance and no workarounds.
2. **Novig:** the user's own Novig account and API key. The app trades only in a bots subaccount it opens on that account, live trading is opted into separately and capped by the open money limit on the Account screen, and when Novig refuses an order for the user's location the app pauses Novig for live bots rather than retrying. It never helps anyone get around a location rule.
3. **Any new venue:** its API terms are read and added to this file before its adapter ships.

## In this repository

1. No secrets: gitleaks runs in CI, and `.env.example` holds placeholders only.
2. No real exchange data: test fixtures are made up, never recorded from a venue.
3. The README states that the app is not affiliated with or endorsed by any venue, that each user's exchange account and keys are their own, and that each venue's terms apply.
4. The app and repository names carry no venue name.

## Disclosures the app shows

1. LazyEdge publishes data, not financial advice.
2. LazyEdge never holds the user's funds or exchange keys; keys stay on the user's computer.
3. The user is responsible for their exchange account and for following each venue's terms.
4. The app is beta software, and LazyEdge is not responsible for funds lost using it.
