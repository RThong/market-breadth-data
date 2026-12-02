# market-breadth-data

Free, daily market-breadth data for the **S&P 500** and **Nasdaq-100**, computed from
point-in-time index membership. Each day only counts the stocks that were in the index
on that day, including companies that were later acquired or delisted, so the history
has no survivorship bias.

Updated every US trading day after the close by GitHub Actions. Plain CSV, no API key.

| File | Covers | Download |
|---|---|---|
| `data/sp500.csv` | 1996-01-02 → today | https://raw.githubusercontent.com/RThong/market-breadth-data/main/data/sp500.csv |
| `data/ndx100.csv` | 2024-03-18 → today | https://raw.githubusercontent.com/RThong/market-breadth-data/main/data/ndx100.csv |
| `data/membership/sp500.csv` | membership intervals | https://raw.githubusercontent.com/RThong/market-breadth-data/main/data/membership/sp500.csv |
| `data/membership/ndx100.csv` | membership intervals | https://raw.githubusercontent.com/RThong/market-breadth-data/main/data/membership/ndx100.csv |

```python
import pandas as pd
df = pd.read_csv("https://raw.githubusercontent.com/RThong/market-breadth-data/main/data/sp500.csv", parse_dates=["date"])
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

Membership files: `ticker,start,end`. `start` is the first day as a member; `end` is the
first day **no longer** a member (empty = current member). Tickers use Yahoo Finance
spelling (`BRK-B`). A `start` equal to the file's first date means "already a member when
the dataset begins".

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
- Historical extremes look right: 1.2% of S&P 500 stocks above their 200-day average on
  2009-03-06, 2.97% on 2020-03-20, 96.6% on 2021-04-20.

## Sources

- **Daily prices**: Yahoo Finance via [`yahoo-finance2`](https://github.com/gadicc/node-yahoo-finance2).
- **S&P 500 history (1996 → 2026-12-01)**: point-in-time membership and prices of delisted
  members from [Johnbrick123/sp500-data](https://github.com/Johnbrick123/sp500-data).
- **S&P 500 membership changes since**: Wikipedia
  [List of S&P 500 companies](https://en.wikipedia.org/wiki/List_of_S%26P_500_companies),
  checked daily. If the table already lists an addition whose "Date added" is in the future,
  that day's sync is skipped.
- **Nasdaq-100 membership**: Nasdaq's official constituent list (checked daily), and
  [Historical components of the Nasdaq-100](https://en.wikipedia.org/wiki/Historical_components_of_the_Nasdaq-100)
  for the backfill. Delisted members without Yahoo data (WBD, EA, ANSS, WBA) are priced from
  sp500-data.

## Known limitations

- **Nasdaq-100 starts on 2024-03-18.** Before that, Seagen (SGEN, a member until
  2023-12-14) and Splunk (SPLK, until 2024-03-18) are members with no free price history.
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
  --pattern prices.parquet --pattern membership_intervals.parquet
bun run scripts/backfill-sp500.ts sp500data
bun run scripts/backfill-ndx100.ts sp500data
```

## License

Code: MIT. Data: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Please credit
this repository and the sources above. Not investment advice; provided as is.
