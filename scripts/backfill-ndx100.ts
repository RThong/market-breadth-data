/**
 * 纳指 100 回填,2024-03-18 起(更早的 SGEN / SPLK 没有免费价格,见 README)。
 * 成分:Nasdaq 官网当前名单 + Wikipedia「Historical components of the Nasdaq-100」变动表倒推。
 * 价格:Yahoo;Yahoo 已没有的退市股(WBD / EA / ANSS / WBA)用 sp500-data。
 * bun run scripts/backfill-ndx100.ts <sp500-data release 目录>
 */
import type { Bar } from '../src/breadth';
import { candidateDays, computeRows } from '../src/compute';
import { formatRows } from '../src/csv';
import { lastClosedDate } from '../src/calendar';
import { formatIntervals, type Interval } from '../src/membership';
import { fetchMany, fetchNdxCurrent } from '../src/sources';
import { readBars } from './sp500data';

const START = '2024-03-18';
const dir = process.argv[2];

if (!dir) throw new Error('用法: bun run scripts/backfill-ndx100.ts <sp500-data 目录>');

type Change = { date: string; added: string; removed: string };

async function fetchChanges(): Promise<Change[]> {
  const url = 'https://en.wikipedia.org/w/api.php?action=parse&page=Historical_components_of_the_Nasdaq-100&prop=wikitext&format=json&formatversion=2';
  const text: string = (await (await fetch(url, { headers: { 'User-Agent': 'market-breadth-data/0.1' } })).json()).parse.wikitext;
  const table = text.slice(text.indexOf('id="changes"'), text.indexOf('\n|}', text.indexOf('id="changes"')));

  return table
    .split('\n|-')
    .map((chunk) => chunk.split('\n').filter((l) => l.startsWith('|') && !l.startsWith('|-')).map((l) => l.slice(1).trim()))
    .filter((cells) => cells.length >= 5)
    .flatMap((cells) => {
      const d = new Date(`${cells[0].replace(/<.*/, '').trim()} UTC`);
      return Number.isNaN(+d) ? [] : [{ date: d.toISOString().slice(0, 10), added: cells[1], removed: cells[3] }];
    });
}

/** 从当前名单倒推:变动表新到旧,撤销每条变动;只保留与 START 之后有交集的区间。 */
function rollBack(current: string[], changes: Change[], start: string): Interval[] {
  const open = new Map(current.map((t) => [t, null as string | null]));
  const done: Interval[] = [];

  changes
    .filter((c) => c.date > start)
    .forEach((c) => {
      if (c.added) {
        if (!open.has(c.added)) throw new Error(`变动表与名单对不上:${c.date} 加入的 ${c.added} 当时不在名单里`);
        done.push({ ticker: c.added, start: c.date, end: open.get(c.added)! });
        open.delete(c.added);
      }
      if (c.removed) open.set(c.removed, c.date);
    });

  return [...done, ...[...open.entries()].map(([ticker, end]) => ({ ticker, start, end }))];
}

const ivs = rollBack(await fetchNdxCurrent(), await fetchChanges(), START);
const tickers = [...new Set(ivs.map((iv) => iv.ticker))];
const yahoo = await fetchMany(tickers, '2023-01-01');

// Yahoo 要覆盖成员期每一天才用;退市股常只剩一两个点(WBD 退市后只剩 1 个),这种改用 sp500-data
const covers = (bars: Bar[] | undefined, iv: Interval) => {
  const until = iv.end ?? '9999-12-31';
  return !!bars?.length && bars[0].date <= iv.start && bars.filter((b) => b.date >= iv.start && b.date < until).length > 0 && (iv.end === null || bars.at(-1)!.date >= iv.end.slice(0, 7));
};
const weak = tickers.filter((t) => ivs.filter((iv) => iv.ticker === t).some((iv) => !covers(yahoo.get(t), iv)));
const backup = await readBars(`${dir}/prices.parquet`, '2023-01-01', new Set(weak));
const lost = weak.filter((t) => !backup.has(t));

if (lost.length) throw new Error(`Yahoo 与 sp500-data 都没有:${lost.join(' ')}`);
console.log(`用 sp500-data 补价:${weak.join(' ') || '无'}`);

const bars = new Map([...yahoo.entries(), ...backup.entries()]);
const last = lastClosedDate();
const { rows, skipped } = computeRows(ivs, bars, candidateDays(bars, START, last));

if (skipped.length) throw new Error(`有 ${skipped.length} 天缺成分:${skipped.slice(0, 5).join('; ')}`);

await Bun.write('data/ndx100.csv', formatRows(rows));
await Bun.write('data/membership/ndx100.csv', formatIntervals(ivs));
console.log(`ndx100: ${rows.length} 行 ${rows[0]?.date} ~ ${rows.at(-1)?.date},缺价最多的一天 ${Math.max(...rows.map((r) => r.missing))} 只`);
