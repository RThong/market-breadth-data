/**
 * 每日任务:同步成分 → 补新成分的行业 → 拉 Yahoo → 重算最近几个交易日 → 写回 CSV / JSON。
 * 退出码非 0 = 最近一个交易日没出行,或成分没能正常同步(名单拉不到 / 成分表与变动表对不上);
 * 后者宽度照常写入并提交,只是要人看一眼(Actions 上会显示失败)。
 * RECOMPUTE_DAYS 控制重算几天(默认 5,用来自愈前几天的缺数据)。
 */
import type { Bar } from './breadth';
import { lastClosedDate } from './calendar';
import { buildStats, candidateDays, computeRows } from './compute';
import { loadRows, mergeRows, writeRows } from './csv';
import { applyNdxChanges, type Interval, loadIntervals, type SyncResult, syncCurrent, writeIntervals } from './membership';
import { fetchMany, fetchNdxChanges, fetchNdxList, fetchSector, spxCurrent } from './sources';

type Sync = (old: Interval[], asOf: string) => Promise<SyncResult>;

/** 纳指:变动表带生效日,按它记区间,成分表只核对。 */
const ndxSync: Sync = async (old, asOf) => {
  const [list, changes] = await Promise.all([fetchNdxList(), fetchNdxChanges()]);
  return applyNdxChanges(old, changes, list, asOf);
};

/** 标普:按当前成分表同步,起止记为当天;表里有未生效的变动时这次不同步。 */
const spxSync: Sync = async (old, asOf) => {
  const cur = await spxCurrent(asOf);

  if (cur.pending) console.log('sp500: 名单里有未生效的变动,今天不同步');
  return cur.pending ? { intervals: old, added: [], removed: [] } : syncCurrent(old, cur.members, asOf);
};

const INDICES: { name: string; sync: Sync; sectors: boolean }[] = [
  { name: 'ndx100', sync: ndxSync, sectors: false },
  { name: 'sp500', sync: spxSync, sectors: true },
];
const RECOMPUTE = Number(process.env.RECOMPUTE_DAYS ?? 5);
// 一次同步变动超过这个数,多半是名单源解析坏了,而不是真调整
const MAX_CHANGES = 15;

const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

/**
 * 当前成分缺行业的(新加入的)逐只去 Yahoo 查;不沿用同代码旧成员的行业(代码会被别的公司重新使用)。
 * 串行查:平时一次只有几只,万一整列被清空也不会几百个请求同时打出去被限流。查不到的留空、告警并写明原因。
 */
async function fillSectors(name: string, ivs: Interval[]): Promise<Interval[]> {
  const lacking = [...new Set(ivs.filter((iv) => iv.end === null && !iv.sector).map((iv) => iv.ticker))];
  const found = new Map<string, string>();
  const failed: string[] = [];

  for (const t of lacking) {
    await fetchSector(t)
      .then((sector) => (sector ? found.set(t, sector) : failed.push(`${t}(Yahoo 没有行业字段)`)))
      .catch((e) => failed.push(`${t}(${(e as Error).message})`));
  }

  if (found.size) console.log(`${name}: 补行业 ${[...found].map(([t, s]) => `${t}=${s}`).join(' ')}`);
  if (failed.length) console.warn(`${name}: 查不到行业,不计入按行业拆分的宽度:${failed.join(' ')}`);

  return ivs.map((iv) => (iv.end === null && !iv.sector ? { ...iv, sector: found.get(iv.ticker) ?? null } : iv));
}

async function run(name: string, sync: Sync, sectors: boolean, last: string): Promise<void> {
  const old = await loadIntervals(name);
  // 名单拉不到(如 2026-12-17 起 Nasdaq 接口对脚本断连)时沿用已发布的成分照常算,算完再报错:
  // 成分平时几个月才变一次,宽度照出;但真有调整的日子会漏,所以 Actions 仍要亮红
  const synced = await sync(old, last).catch((e: Error): SyncResult => ({ intervals: old, added: [], removed: [], problem: `名单拉不到(${e.message}),沿用已发布的成分` }));

  if (synced.problem) console.warn(`${name}: ${synced.problem}`);
  if (synced.added.length + synced.removed.length > MAX_CHANGES) throw new Error(`${name}: 一次变动 ${synced.added.length + synced.removed.length} 只,疑似名单解析出错`);
  if (synced.added.length || synced.removed.length) console.log(`${name}: ${last} 加入 ${synced.added.join(' ') || '无'} / 移出 ${synced.removed.join(' ') || '无'}`);

  const ivs = await fillSectors(name, synced.intervals);

  // 重算窗口内任一天是成员的票都要拉;600 个日历日 ≈ 410 个交易日,够 200 日线与 52 周窗口
  const windowStart = shift(last, -(RECOMPUTE * 2 + 10));
  const tickers = [...new Set(ivs.filter((iv) => iv.end === null || iv.end > windowStart).map((iv) => iv.ticker))];
  const from = shift(last, -600);
  const trim = (m: Map<string, Bar[]>) => new Map([...m.entries()].map(([t, list]) => [t, list.filter((b) => b.date <= last)]));
  const bars = trim(await fetchMany(tickers, from));
  const days = candidateDays(bars, windowStart, last).slice(-RECOMPUTE);
  let stats = buildStats(bars);
  const first = computeRows(ivs, stats, days);

  // Yahoo 偶尔给某只票一份缺最近几天的数据(2026-12-02 首次在 Actions 上跑时遇到):
  // 等几秒、换个 period2 绕开缓存再拉;只在窗口内的 K 线变多时才替换,免得换成更差的一份
  if (first.gaps.length) {
    await Bun.sleep(5000);
    const inWindow = (list?: Bar[]) => list?.filter((b) => b.date >= windowStart).length ?? 0;
    const again = trim(await fetchMany(first.gaps, from, { concurrency: 2, to: shift(last, 1) }));
    again.forEach((list, t) => inWindow(list) > inWindow(bars.get(t)) && bars.set(t, list));
    stats = buildStats(bars);
  }

  const { rows, skipped, gaps } = first.gaps.length ? computeRows(ivs, stats, days) : first;
  const merged = mergeRows(await loadRows(name), rows);

  await writeRows(name, merged);
  await writeIntervals(name, ivs);

  if (sectors) {
    const sectorRows = computeRows(ivs, stats, days, (iv) => iv.sector).rows;
    await writeRows(`${name}-sectors`, mergeRows(await loadRows(`${name}-sectors`), sectorRows));
  }

  // 日志打印写进文件的那一行(新行缺价更多时 mergeRows 会保留旧行)
  const latest = merged.find((r) => r.date === days.at(-1));
  console.log(`${name}: 重算 ${rows.length} 天,最新 ${latest?.date} 成分 ${latest?.members} 缺价 ${latest?.missing} 200 日线上方 ${latest?.pctAbove200}%`);
  if (gaps.length) console.warn(`${name}: 重拉后仍缺价 ${gaps.map((t) => `${t}(最后 ${bars.get(t)?.at(-1)?.date ?? '拉不到'})`).join(' ')}`);
  if (skipped.length) console.warn(`${name}: 跳过 ${skipped.join('; ')}`);
  if (!latest) throw new Error(`${name}: 最近交易日 ${days.at(-1)} 没出行`);
  if (synced.problem) throw new Error(`宽度已写入,但成分要人看:${synced.problem}`);
}

const last = lastClosedDate();
const results = await Promise.allSettled(INDICES.map((i) => run(i.name, i.sync, i.sectors, last)));
const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${INDICES[i].name}: ${(r.reason as Error).message}`] : []));

if (failed.length) {
  console.error(failed.join('\n'));
  process.exit(1);
}
