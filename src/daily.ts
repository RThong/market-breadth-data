/**
 * 每日任务:同步成分 → 拉 Yahoo → 重算最近几个交易日 → 写回 CSV。
 * 退出码非 0 = 最近一个交易日没出行(Actions 上会显示失败)。
 * RECOMPUTE_DAYS 控制重算几天(默认 5,用来自愈前几天的缺数据)。
 */
import type { Bar } from './breadth';
import { lastClosedDate } from './calendar';
import { candidateDays, computeRows } from './compute';
import { formatRows, mergeRows, parseRows } from './csv';
import { formatIntervals, parseIntervals, syncCurrent } from './membership';
import { type Current, fetchMany, ndxCurrent, spxCurrent } from './sources';

const INDICES: { name: string; current: (asOf: string) => Promise<Current> }[] = [
  { name: 'ndx100', current: ndxCurrent },
  { name: 'sp500', current: spxCurrent },
];
const RECOMPUTE = Number(process.env.RECOMPUTE_DAYS ?? 5);
// 一次同步变动超过这个数,多半是名单源解析坏了,而不是真调整
const MAX_CHANGES = 15;

const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

async function run(name: string, current: (asOf: string) => Promise<Current>, last: string): Promise<void> {
  const ivPath = `data/membership/${name}.csv`;
  const csvPath = `data/${name}.csv`;
  const old = parseIntervals(await Bun.file(ivPath).text());
  const cur = await current(last);
  const sync = cur.pending ? { intervals: old, added: [], removed: [] } : syncCurrent(old, cur.members, last);

  if (cur.pending) console.log(`${name}: 名单里有未生效的变动,今天不同步`);
  if (sync.added.length + sync.removed.length > MAX_CHANGES) throw new Error(`${name}: 一次变动 ${sync.added.length + sync.removed.length} 只,疑似名单解析出错`);
  if (sync.added.length || sync.removed.length) console.log(`${name}: ${last} 加入 ${sync.added.join(' ') || '无'} / 移出 ${sync.removed.join(' ') || '无'}`);

  // 重算窗口内任一天是成员的票都要拉;600 个日历日 ≈ 410 个交易日,够 200 日线与 52 周窗口
  const windowStart = shift(last, -(RECOMPUTE * 2 + 10));
  const tickers = [...new Set(sync.intervals.filter((iv) => iv.end === null || iv.end > windowStart).map((iv) => iv.ticker))];
  const from = shift(last, -600);
  const trim = (m: Map<string, Bar[]>) => new Map([...m.entries()].map(([t, list]) => [t, list.filter((b) => b.date <= last)]));
  const bars = trim(await fetchMany(tickers, from));
  const days = candidateDays(bars, windowStart, last).slice(-RECOMPUTE);
  const first = computeRows(sync.intervals, bars, days);

  // Yahoo 偶尔给某只票一份缺最近几天的数据(2026-12-02 首次在 Actions 上跑时遇到):
  // 等几秒、换个 period2 绕开缓存再拉;只在窗口内的 K 线变多时才替换,免得换成更差的一份
  if (first.gaps.length) {
    await Bun.sleep(5000);
    const inWindow = (list?: Bar[]) => list?.filter((b) => b.date >= windowStart).length ?? 0;
    const again = trim(await fetchMany(first.gaps, from, { concurrency: 2, to: shift(last, 1) }));
    again.forEach((list, t) => inWindow(list) > inWindow(bars.get(t)) && bars.set(t, list));
  }

  const { rows, skipped, gaps } = first.gaps.length ? computeRows(sync.intervals, bars, days) : first;
  const merged = mergeRows(parseRows(await Bun.file(csvPath).text()), rows);

  await Bun.write(csvPath, formatRows(merged));
  await Bun.write(ivPath, formatIntervals(sync.intervals));

  // 日志打印写进文件的那一行(新行缺价更多时 mergeRows 会保留旧行)
  const latest = merged.find((r) => r.date === days.at(-1));
  console.log(`${name}: 重算 ${rows.length} 天,最新 ${latest?.date} 成分 ${latest?.members} 缺价 ${latest?.missing} 200 日线上方 ${latest?.pctAbove200}%`);
  if (gaps.length) console.warn(`${name}: 重拉后仍缺价 ${gaps.map((t) => `${t}(最后 ${bars.get(t)?.at(-1)?.date ?? '拉不到'})`).join(' ')}`);
  if (skipped.length) console.warn(`${name}: 跳过 ${skipped.join('; ')}`);
  if (!latest) throw new Error(`${name}: 最近交易日 ${days.at(-1)} 没出行`);
}

const last = lastClosedDate();
const results = await Promise.allSettled(INDICES.map((i) => run(i.name, i.current, last)));
const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${INDICES[i].name}: ${(r.reason as Error).message}`] : []));

if (failed.length) {
  console.error(failed.join('\n'));
  process.exit(1);
}
