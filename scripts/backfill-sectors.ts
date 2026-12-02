/**
 * 给成分文件填行业(一次性):Sharadar 代码表(Nasdaq Data Link 免费 key 可读)有退市股的行业。
 * 之后新进的成分由每日任务用 Yahoo 补(两边是同一套 11 个行业名)。
 * 先跑完 backfill-sp500 / backfill-ndx100,再跑本脚本,最后重跑 backfill-sp500 出按行业拆分的宽度。
 * NASDAQ_DATA_LINK_KEY=… bun run scripts/backfill-sectors.ts <sp500-data release 目录(要有 renames.csv)>
 */
import { type Interval, parseIntervals, writeIntervals } from '../src/membership';
import { readRenames } from './sp500data';

type Listing = { ticker: string; sector: string | null; firstpricedate: string; lastpricedate: string | null };

const KEY = process.env.NASDAQ_DATA_LINK_KEY;
const dir = process.argv[2];

if (!KEY || !dir) throw new Error('用法: NASDAQ_DATA_LINK_KEY=… bun run scripts/backfill-sectors.ts <sp500-data 目录>');

async function fetchListings(): Promise<Listing[]> {
  const cols = 'ticker,sector,firstpricedate,lastpricedate';
  const page = async (cursor?: string): Promise<Listing[]> => {
    const url = `https://data.nasdaq.com/api/v3/datatables/SHARADAR/TICKERS.json?table=SEP&qopts.per_page=10000&qopts.columns=${cols}&api_key=${KEY}${cursor ? `&qopts.cursor_id=${cursor}` : ''}`;
    const j = await (await fetch(url)).json();

    if (!j.datatable) throw new Error(`Sharadar 返回异常: ${JSON.stringify(j).slice(0, 200)}`);

    const names: string[] = j.datatable.columns.map((c: { name: string }) => c.name);
    const rows = j.datatable.data.map((r: unknown[]) => Object.fromEntries(names.map((n, i) => [n, r[i]])) as Listing);
    return j.meta?.next_cursor_id ? [...rows, ...(await page(j.meta.next_cursor_id))] : rows;
  };

  return page();
}

const listings = await fetchListings();
const renames = await readRenames(dir);
// Sharadar 把被重新使用过的旧代码记成 ANSS1、WBD1 这样,去掉末尾数字归到同一个基础代码下
const byBase = Map.groupBy(
  listings.filter((l) => l.sector),
  (l) => l.ticker.replace(/\d+$/, ''),
);
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 864e5;
const overlap = (l: Listing, start: string, end: string) => {
  const lo = l.firstpricedate > start ? l.firstpricedate : start;
  const hi = (l.lastpricedate ?? '9999-12-31') < end ? l.lastpricedate! : end;
  return days(lo, hi);
};
const best = (base: string, start: string, end: string) =>
  (byBase.get(base) ?? [])
    .map((l) => ({ l, o: overlap(l, start, end) }))
    .filter((x) => x.o > 0)
    .sort((a, b) => b.o - a.o)[0]?.l;

/**
 * 同一基础代码里取价格区间与成员期重叠最长的那家:改过代码的公司(PX → LIN)新代码只覆盖后半段,所以比重叠而不是要求完整覆盖。
 * 找不到时依次试:去掉类别点号(BRK.B → BRKB)、改名表、破产后的 Q 后缀(CHK → CHKAQ 之类不覆盖)。
 */
function sectorOf(iv: Interval): string | null {
  const base = iv.ticker.replace(/-\d{6}$/, '').replace('-', '.');
  const end = iv.end ?? '9999-12-31';
  const tries = [base, base.replace('.', ''), renames[base], `${base}Q`].filter(Boolean);
  return tries.map((t) => best(t, iv.start, end)).find(Boolean)?.sector ?? null;
}

for (const name of ['sp500', 'ndx100']) {
  const ivs = parseIntervals(await Bun.file(`data/membership/${name}.csv`).text());
  const filled = ivs.map((iv) => ({ ...iv, sector: iv.sector ?? sectorOf(iv) }));
  const missing = filled.filter((iv) => !iv.sector && (iv.end === null || iv.end > '1998-01-02'));

  await writeIntervals(name, filled);
  console.log(`${name}: ${filled.filter((iv) => iv.sector).length}/${filled.length} 个区间有行业;1998 后仍缺 ${missing.length}:${missing.map((iv) => iv.ticker).join(' ')}`);
}
