/**
 * 纳指 100 回填:宽度 2024-03-18 起(更早的 SGEN / SPLK 没有免费价格,见 README),成分历史 2007-02-01 起(变动表的笔误与漏记见 FIXES / MISSING)。
 * 成分:Nasdaq 官网当前名单 + Wikipedia「Historical components of the Nasdaq-100」变动表倒推。
 * 价格:Yahoo;Yahoo 已没有的退市股(WBD / EA / ANSS / WBA)用 sp500-data。
 * bun run scripts/backfill-ndx100.ts <sp500-data release 目录>(要有 prices.parquet 与 renames.csv)
 */
import type { Bar } from '../src/breadth';
import { buildStats, candidateDays, computeRows } from '../src/compute';
import { writeRows } from '../src/csv';
import { lastClosedDate } from '../src/calendar';
import { type Interval, keepSectors, loadIntervals, writeIntervals } from '../src/membership';
import { fetchMany, fetchNdxCurrent } from '../src/sources';
import { readBars, readRenames } from './sp500data';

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

/**
 * 变动表里是当年的代码,改过名的(FB → META)在当前名单里找不到:原代码对不上时才查改名表。
 * 不能无条件套改名表:里面有标普专用的映射(如 CCEP → CCE),DISCA 在纳指也是两段独立的成员期,与后来的 WBD 无关。
 */
const EXTRA_RENAMES: Record<string, string> = { PCLN: 'BKNG', NWSA: 'FOXA' };

/**
 * Wikipedia 变动表的笔误:按日期 + 原值找到那一行改掉。
 * 不改的话,倒推会让一只真成分整段消失、另一只凭空断档(2007~2014 年成分数只有 98)。
 */
const FIXES: { was: Change; now: Change }[] = [
  // Nasdaq 2014-12-12 年度调整公告:因允许多类股票入选,加入 Comcast Class A Special(CMCSK);CMCSA 早已是成分
  { was: { date: '2014-12-22', added: 'CMCSA', removed: '' }, now: { date: '2014-12-22', added: 'CMCSK', removed: '' } },
  // 同一行的公司名是 Broadcom Corporation,备注「Broadcom 正与 Avago 合并」:移出的是 BRCM,代码填错成 AVGO
  { was: { date: '2015-11-11', added: 'PYPL', removed: 'AVGO' }, now: { date: '2015-11-11', added: 'PYPL', removed: 'BRCM' } },
  // Avago 改组为 Broadcom Ltd(代码仍是 AVGO):新主体加入的同时旧 Avago 移出,成员期首尾相接;变动表只记了加入
  { was: { date: '2016-02-01', added: 'AVGO', removed: '' }, now: { date: '2016-02-01', added: 'AVGO', removed: 'AVGO' } },
];

/**
 * 变动表漏记的变动:公司派发新的股票类别时 Nasdaq 直接纳入、类别取消时直接移出,不算调整,Wikipedia 没记。
 * 缺了加入,倒推会把这些类别当成变动表起点(2007-02-01)之前就在(Codex 审查发现 LMCK)。
 * 来源:NASDAQ OMX 当年的公司行动通知(Distribution and Impact of … on the NASDAQ-100),生效日 = 除权日开盘前;
 * CMCSK:Comcast 8-K,2015-12-11 收盘后改划为 CMCSA、停止交易。
 */
const MISSING: Change[] = [
  { date: '2015-12-14', added: '', removed: 'CMCSK' },
  { date: '2014-08-07', added: 'DISCK', removed: '' },
  { date: '2014-07-24', added: 'LMCK', removed: '' },
];

/** 套上更正与漏记,保持新到旧;更正对不上(Wikipedia 已自己改正或改了版式)时提示,不硬套。 */
function patched(changes: Change[]): Change[] {
  const same = (a: Change, b: Change) => a.date === b.date && a.added === b.added && a.removed === b.removed;
  const fixed = changes.map((c) => FIXES.find((f) => same(f.was, c))?.now ?? c);
  const unmatched = FIXES.filter((f) => !changes.some((c) => same(f.was, c)));

  if (unmatched.length) console.warn(`更正没对上(Wikipedia 可能已改正):${unmatched.map((f) => `${f.was.date} ${f.was.added}/${f.was.removed}`).join('; ')}`);

  return [...fixed, ...MISSING].sort((a, b) => b.date.localeCompare(a.date));
}

/** 从当前名单倒推:变动表新到旧,撤销每条变动;变动表起点之前就在的成分,start 记为起点。 */
function rollBack(current: string[], changes: Change[], renames: Record<string, string>): Interval[] {
  const open = new Map(current.map((t) => [t, null as string | null]));
  const done: Interval[] = [];
  const origin = changes.at(-1)!.date;

  changes.forEach((c) => {
    if (c.added) {
      const t = open.has(c.added) ? c.added : renames[c.added];
      if (!t || !open.has(t)) throw new Error(`变动表与名单对不上:${c.date} 加入的 ${c.added} 当时不在名单里`);
      done.push({ ticker: t, start: c.date, end: open.get(t)! });
      open.delete(t);
    }
    if (c.removed) open.set(c.removed, c.date);
  });

  const pre = [...open.entries()].map(([ticker, end]) => ({ ticker, start: origin, end }));

  // 最老那条变动当天移出的票,倒推出来是 start = end = 起点的空区间(如 CMVT),一天都不是成分,丢掉
  return [...done, ...pre].filter((iv) => iv.end === null || iv.end > iv.start);
}

const ivs = rollBack(await fetchNdxCurrent(), patched(await fetchChanges()), { ...(await readRenames(dir)), ...EXTRA_RENAMES });
// 只有宽度起点之后还是成分的票要价格;更早的区间只发成分历史
const priced = ivs.filter((iv) => iv.end === null || iv.end > START).map((iv) => ({ ...iv, start: iv.start < START ? START : iv.start }));
const tickers = [...new Set(priced.map((iv) => iv.ticker))];
const yahoo = await fetchMany(tickers, '2023-01-01');

// Yahoo 要覆盖成员期每一天才用;退市股常只剩一两个点(WBD 退市后只剩 1 个),这种改用 sp500-data
const covers = (bars: Bar[] | undefined, iv: Interval) => {
  const until = iv.end ?? '9999-12-31';
  return !!bars?.length && bars[0].date <= iv.start && bars.filter((b) => b.date >= iv.start && b.date < until).length > 0 && (iv.end === null || bars.at(-1)!.date >= iv.end.slice(0, 7));
};
const weak = tickers.filter((t) => priced.filter((iv) => iv.ticker === t).some((iv) => !covers(yahoo.get(t), iv)));
const backup = await readBars(`${dir}/prices.parquet`, '2023-01-01', new Set(weak));
const lost = weak.filter((t) => !backup.has(t));

if (lost.length) throw new Error(`Yahoo 与 sp500-data 都没有:${lost.join(' ')}`);
console.log(`用 sp500-data 补价:${weak.join(' ') || '无'}`);

const bars = new Map([...yahoo.entries(), ...backup.entries()]);
const last = lastClosedDate();
const { rows, skipped } = computeRows(ivs, buildStats(bars), candidateDays(bars, START, last));

if (skipped.length) throw new Error(`有 ${skipped.length} 天缺成分:${skipped.slice(0, 5).join('; ')}`);

await writeRows('ndx100', rows);
// 行业由 backfill-sectors 写入,重新生成区间时沿用
const existing = await loadIntervals('ndx100');
await writeIntervals('ndx100', keepSectors(ivs, existing));
console.log(`ndx100: ${rows.length} 行 ${rows[0]?.date} ~ ${rows.at(-1)?.date},缺价最多的一天 ${Math.max(...rows.map((r) => r.missing))} 只`);
