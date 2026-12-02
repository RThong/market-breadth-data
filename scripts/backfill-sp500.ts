/**
 * 标普 500 回填:成分与价格都来自 sp500-data(点时成分 + 退市股价格);宽度 1996-01-02 起,成分历史 1970 起。
 * 成分文件里已有行业(backfill-sectors 写入)时沿用,并出按行业拆分的宽度(1998-01-02 起)。
 * 只覆盖 sp500-data 到的日子:之后每日任务追加的行与成分变动原样保留,重跑不会丢数据。
 * bun run scripts/backfill-sp500.ts <sp500-data release 目录>
 */
import type { BreadthRow } from '../src/breadth';
import { buildStats, candidateDays, computeRows } from '../src/compute';
import { loadRows, writeRows } from '../src/csv';
import { keepLaterChanges, keepSectors, loadIntervals, writeIntervals } from '../src/membership';
import { readBars, readIntervals } from './sp500data';

const START = '1996-01-02';
// Sharadar 的价格从 1997-12-31 起,更早退市的成分查不到行业(1996 年只有约 89% 有行业)
const SECTOR_START = '1998-01-02';
const dir = process.argv[2];

if (!dir) throw new Error('用法: bun run scripts/backfill-sp500.ts <sp500-data 目录>');

const source = await readIntervals(`${dir}/membership_intervals.parquet`);
// 价格只读宽度起点之后还是成分的票;多读一年半,起点那天的 200 日线与 52 周窗口要满
const priced = new Set(source.filter((iv) => iv.end === null || iv.end > START).map((iv) => iv.ticker));
const bars = await readBars(`${dir}/prices.parquet`, '1994-06-01', priced);
const last = [...bars.values()].map((b) => b.at(-1)?.date ?? '').sort().at(-1)!;

const existing = await loadIntervals('sp500');
const ivs = keepSectors(keepLaterChanges(source, existing, last), existing);
const stats = buildStats(bars);
const days = candidateDays(bars, START, last);
const { rows, skipped } = computeRows(ivs, stats, days);
const withLater = async (name: string, fresh: BreadthRow[]) => [...fresh, ...(await loadRows(name)).filter((r) => r.date > last)];

if (skipped.length) console.warn(`跳过 ${skipped.length} 天:`, skipped.slice(0, 5).join('; '));

await writeRows('sp500', await withLater('sp500', rows));
await writeIntervals('sp500', ivs);
console.log(`sp500: 回填 ${rows.length} 行 ${rows[0]?.date} ~ ${last},缺价最多的一天 ${Math.max(...rows.map((r) => r.missing))} 只`);

if (ivs.some((iv) => iv.sector)) {
  const sectors = computeRows(ivs, stats, days.filter((d) => d >= SECTOR_START), (iv) => iv.sector).rows;
  await writeRows('sp500-sectors', await withLater('sp500-sectors', sectors));
  console.log(`sp500-sectors: 回填 ${sectors.length} 行,${new Set(sectors.map((r) => r.sector)).size} 个行业`);
}
