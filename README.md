# market-breadth-data

Free, daily market-breadth data for the **S&P 500** and **Nasdaq-100**, computed from
point-in-time index membership. Each day only counts the stocks that were in the index
on that day, including companies that were later acquired or delisted, so the history
has no survivorship bias.

Updated every US trading day after the close by GitHub Actions. CSV and JSON, no API key.

All files are under `https://raw.githubusercontent.com/RThong/market-breadth-data/main/`:

| File | Covers |
|---|---|
| `data/sp500.csv` · `data/sp500.json` | S&P 500, 1996-01-02 → today |
| `data/ndx100.csv` · `data/ndx100.json` | Nasdaq-100, 2024-03-18 → today |
| `data/sp500-sectors.csv` · `data/sp500-sectors.json` | S&P 500 by sector, 1998-01-02 → today |
| `data/membership/sp500.csv` · `data/membership/sp500.json` | S&P 500 membership, 1970-01-02 → today |
| `data/membership/ndx100.csv` · `data/membership/ndx100.json` | Nasdaq-100 membership, 2007-02-01 → today |

Each JSON file holds the same rows as its CSV: an array of objects with the CSV column
names as keys, numbers as numbers, and `null` for an empty membership `end`.

```python
import pandas as pd
df = pd.read_csv("https://raw.githubusercontent.com/RThong/market-breadth-data/main/data/sp500.csv", parse_dates=["date"])
```

```js
const rows = await (await fetch("https://raw.githubusercontent.com/RThong/market-breadth-data/main/data/sp500.json")).json();
// rows.at(-1) → { date: "2026-12-01", members: 503, pct_above_200dma: 58.44, ... }
```

## Columns

| Column | Meaning |
|---|---|
| `date` | Trading day (US/Eastern) |
| `members` | Index members that have a price that day (the denominator) |
| `missing` | Members without a price that day (halted, or no data source has it). Not in the denominator |
| `above_50dma` / `above_200dma` | Members whose close is above their 50- / 200-day simple moving average |
| `pct_above_50dma` / `pct_above_200dma` | The same as a percentage of `members`, **truncated** to 2 decimals |
| `new_high_52w` / `new_low_52w` | Members whose close is above the highest / below the lowest close of the previous 251 trading days |
| `advancers` / `decliners` / `unchanged` | Members whose close is up / down / flat versus the previous close |
| `up_volume` / `down_volume` | Share volume of advancers / decliners |

The advance-decline line, McClellan oscillator, high-low index and similar indicators are
simple functions of these columns, so they are left to you. For example:
`(advancers - decliners).cumsum()`.

## Sector breadth

`sp500-sectors` has the same columns plus `sector` after `date`: one row per sector per
day, counting only that day's members in the sector. For example, on 2000-03-10 (the
dot-com top) 79.7% of Technology members were above their 200-day average, against 4.3%
of Consumer Defensive.

- **Sectors** are the 11 Morningstar-style sectors used by Sharadar and Yahoo Finance
  (Technology, Healthcare, Financial Services, Consumer Cyclical, Consumer Defensive,
  Industrials, Energy, Basic Materials, Real Estate, Utilities, Communication Services).
  They map roughly onto the 11 GICS sectors (Technology ≈ Information Technology, Consumer
  Cyclical ≈ Consumer Discretionary, Financial Services ≈ Financials, and so on), but
  individual companies can be assigned differently, so do not expect them to match S&P's
  sector indices exactly.
- **Each company keeps one sector for its whole history**, its latest classification. A
  company reclassified years ago is counted under its current sector on every day.
- **Starts on 1998-01-02.** About 3% of members since then are delisted companies whose
  sector could not be identified; they count in `sp500.csv` but in no sector row, so the
  sector `members` add up to slightly less than the index on those days. Current members
  all have a sector.
- Sectors of existing members come from Sharadar; members added later get Yahoo's sector.
  The two agree on 495 of the 503 members as of 2026-12.

## Membership files

`ticker,start,end,sector`, one row per membership spell. `start` is the first day as a member;
`end` is the first day **no longer** a member (empty = current member). A stock that left
and rejoined has two rows. The membership history reaches further back than the breadth
data, so it can be used on its own, for example to build a survivorship-free universe for
a backtest.

- Tickers use Yahoo Finance spelling (`BRK-B`). Renamed companies appear under their
  current ticker for their whole history (Meta is `META`, also before 2022).
- `TICKER-YYYYMM` (S&P 500 only) is a delisted security; `YYYYMM` is the month it left the
  index. The suffix keeps it apart from later companies that reused the ticker:
  `A-197701` is not today's Agilent `A`.
- A `start` equal to the file's earliest date (S&P 500 1970-01-02, Nasdaq-100 2007-02-01)
  means "a member on or before that date".

## Method

- **Prices**: closes adjusted for splits only, not dividends (the same as Yahoo `close`,
  TradingView's default and Barchart).
- **Fewer than 200 (or 50) trading days of history** (recent IPOs and spin-offs): counted as
  above the average. This is Barchart's convention.
- **52-week high / low** use closing prices. A stock with less than a year of history is
  compared with whatever history it has.
- Each row only uses data up to that day; there is no look-ahead.

## Validation

- **Nasdaq-100 vs Barchart `$NDTH`**: `pct_above_200dma` matches Barchart on all 25 trading
  days from 2026-10-27 to 2026-12-01, to the second decimal.
- **S&P 500 vs an independent calculation**: this dataset uses split-only closes (294 of
  503 stocks above their 200-day average on 2026-12-01). As a cross-check only, the same
  membership was recomputed with dividend-adjusted closes, the convention of the FMP-based
  [tradermonty/market-breadth-analysis](https://github.com/tradermonty/market-breadth-analysis).
  That gives 307, the same count as that dataset. The two price conventions differ by about
  3 percentage points on this indicator.
- **Backfill vs live pipeline**: recomputing the last 10 days from Yahoo reproduces the
  backfilled above-average counts exactly.
- **Nasdaq-100 membership vs monthly snapshots** from
  [yfiua/index-constituents](https://github.com/yfiua/index-constituents) (2023-07 → 2026-11):
  27 of 41 months match exactly. In the other 14, the snapshot still shows the members from
  before a change that had already taken effect (it stopped updating after 2026-04).
- **Nasdaq-100 membership before 2023-07** is reconstructed from the Wikipedia change log,
  with five corrections taken from Nasdaq notices and company filings (listed in
  `scripts/backfill-ndx100.ts`): two ticker typos (CMCSK entered in 2014, not CMCSA; BRCM
  left in 2015, not AVGO) and three unlogged changes (LMCK added 2014-07-24, DISCK added
  2014-08-07, CMCSK removed 2015-12-14). After them the file has exactly 100 members every
  day from 2007 to 2014-04, as the index did. There is no independent source covering this
  period, so smaller gaps may remain.
- Historical extremes look right: 1.2% of S&P 500 stocks above their 200-day average on
  2009-03-06, 2.97% on 2020-03-20, 96.6% on 2021-04-20.

## Sources

- **Daily prices**: Yahoo Finance via [`yahoo-finance2`](https://github.com/gadicc/node-yahoo-finance2).
- **S&P 500 history (to 2026-12-01)**: point-in-time membership since 1970 and prices of
  delisted members from [Johnbrick123/sp500-data](https://github.com/Johnbrick123/sp500-data).
- **S&P 500 membership changes since**: Wikipedia
  [Historical components of the S&P 500](https://en.wikipedia.org/wiki/Historical_components_of_the_S%26P_500)
  (checked daily): additions and removals are recorded on their effective dates.
  Ticker changes are not in that log; they are picked up from
  [List of S&P 500 companies](https://en.wikipedia.org/wiki/List_of_S%26P_500_companies)
  and dated on the day of the run. Dates recorded in the last 30 days are corrected if the
  log later gives a different one; conflicts the log cannot explain fail the run for review.
- **Nasdaq-100 membership**: Wikipedia
  [Historical components of the Nasdaq-100](https://en.wikipedia.org/wiki/Historical_components_of_the_Nasdaq-100)
  (checked daily): additions and removals are recorded on their effective dates, so a missed
  daily run still lands them on the right day; it also drives the backfill.
  [List of NASDAQ-100 companies](https://en.wikipedia.org/wiki/List_of_NASDAQ-100_companies)
  is a daily cross-check: if the two disagree, the run fails for manual review.
  Delisted members without Yahoo data (WBD, EA, ANSS, WBA) are priced from sp500-data.
- **Sectors**: the Sharadar ticker table on [Nasdaq Data Link](https://data.nasdaq.com/)
  (readable with a free key; it covers delisted companies) for the backfill, and Yahoo
  Finance for members added since.

## Known limitations

- **Nasdaq-100 breadth starts on 2024-03-18** (its membership goes back to 2007). Before
  that, Seagen (SGEN, a member until 2023-12-14) and Splunk (SPLK, until 2024-03-18) are
  members with no free price history.
- From 2014 the Nasdaq-100 file has more than 100 members (up to 108 in 2015). From
  2014-12 the index allowed several share classes of one company (GOOG/GOOGL,
  CMCSA/CMCSK, FOX/FOXA, LBTYA/LBTYK, DISCA/DISCK, …). One press report put QQQ at 104
  holdings after the 2014-12 changes, where this file has 106; the gap is LMCK and DISCK,
  added mid-2014 through share distributions, which that report may not count.
- **Membership changes are dated by the day the daily job first sees them.** A change found
  late (for example, the job failed that day) is dated late.
- `missing` is non-zero on about 2% of S&P 500 days, nearly always 1 stock. On 2026-10-06 to
  10-08, WBD had stopped trading but was still a Nasdaq-100 member.
- One known split-adjustment glitch in the source data: Morgan Stanley around 1996-01-29.
- Yahoo revises data occasionally. The daily job recomputes the last 5 trading days, so
  recent rows can change slightly.

## Running it yourself

```bash
bun install
bun run daily            # sync membership, fetch prices, recompute the last 5 days
bun test

# One-off backfills (need the sp500-data release files):
gh release download data -R Johnbrick123/sp500-data -D sp500data \
  --pattern prices.parquet --pattern membership_intervals.parquet --pattern renames.csv
bun run scripts/backfill-sp500.ts sp500data
bun run scripts/backfill-ndx100.ts sp500data
# Sectors (free Nasdaq Data Link key), then rerun the S&P backfill to write sp500-sectors:
NASDAQ_DATA_LINK_KEY=... bun run scripts/backfill-sectors.ts sp500data
bun run scripts/backfill-sp500.ts sp500data
RECOMPUTE_DAYS=10 bun run daily   # the backfill ends at sp500-data's last day; refresh from Yahoo
```

## License

Code: MIT. Data: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Please credit
this repository and the sources above. Not investment advice; provided as is.
