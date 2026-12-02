/**
 * 标普 500 回填:成分与价格都来自 sp500-data(点时成分 + 退市股价格),1996-01-02 起。
 * bun run scripts/backfill-sp500.ts <sp500-data release 目录>
 */
import { candidateDays, computeRows } from '../src/compute';
import { formatRows } from '../src/csv';
import { formatIntervals } from '../src/membership';
import { readBars, readIntervals } from './sp500data';

const START = '1996-01-02';
const dir = process.argv[2];

if (!dir) throw new Error('用法: bun run scripts/backfill-sp500.ts <sp500-data 目录>');

// 数据集起点之前就在的成分,start 记为起点(README 说明)
const ivs = (await readIntervals(`${dir}/membership_intervals.parquet`))
  .filter((iv) => iv.end === null || iv.end > START)
  .map((iv) => ({ ...iv, start: iv.start < START ? START : iv.start }));
// 多读一年半:起点那天的 200 日线与 52 周新高新低窗口要满
const bars = await readBars(`${dir}/prices.parquet`, '1994-06-01', new Set(ivs.map((iv) => iv.ticker)));
const last = [...bars.values()].map((b) => b.at(-1)?.date ?? '').sort().at(-1)!;
const { rows, skipped } = computeRows(ivs, bars, candidateDays(bars, START, last));

if (skipped.length) console.warn(`跳过 ${skipped.length} 天:`, skipped.slice(0, 5).join('; '));

await Bun.write('data/sp500.csv', formatRows(rows));
await Bun.write('data/membership/sp500.csv', formatIntervals(ivs));
console.log(`sp500: ${rows.length} 行 ${rows[0]?.date} ~ ${rows.at(-1)?.date},缺价最多的一天 ${Math.max(...rows.map((r) => r.missing))} 只`);
