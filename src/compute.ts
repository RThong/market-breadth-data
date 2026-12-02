import { aggregate, type Bar, type BreadthRow, type DayStat, tickerStats } from './breadth';
import { activeOn, type Interval } from './membership';

export type Stats = Map<string, Map<string, DayStat>>;

export const buildStats = (bars: Map<string, Bar[]>): Stats => new Map([...bars.entries()].map(([t, list]) => [t, tickerStats(list)]));

/** 候选交易日 = 任何票有 K 线的日子;假日里个别票的脏数据由 computeRows 按「不到一半成分有价」剔掉。 */
export function candidateDays(bars: Map<string, Bar[]>, from: string, to: string): string[] {
  const dates = new Set([...bars.values()].flatMap((list) => list.map((b) => b.date)));
  return [...dates].filter((d) => d >= from && d <= to).sort();
}

export type DayResult = { rows: BreadthRow[]; skipped: string[]; gaps: string[] };

/**
 * 逐日按当天的成分汇总;给了 groupOf 就按组(行业)各出一行,组为空的成分不进任何组。
 * 某成分整只没有 K 线(拉取失败)时,它在成员期内的日子一律不出行,宁缺勿错。
 * gaps = 整只拉不到、或某个出行日缺 K 线的成分,供调用方重拉。
 */
export function computeRows(ivs: Interval[], stats: Stats, days: string[], groupOf?: (iv: Interval) => string | null | undefined): DayResult {
  const results = days.map((d) => {
    const active = activeOn(ivs, d);
    const lost = active.filter((iv) => !stats.has(iv.ticker)).map((iv) => iv.ticker);

    if (lost.length) return { skip: `${d}(拉不到 ${lost.join(' ')})`, gaps: lost };

    const statOf = (iv: Interval) => stats.get(iv.ticker)!.get(d);
    const gaps = active.filter((iv) => !statOf(iv)).map((iv) => iv.ticker);

    // 不到一半成分有价 = 假日里个别票的脏数据,不是交易日
    if (active.filter(statOf).length * 2 < active.length) return {};
    if (!groupOf) return { rows: [aggregate(d, active.map(statOf))], gaps };

    const groups = Map.groupBy(active.filter((iv) => groupOf(iv)), (iv) => groupOf(iv)!);
    const rows = [...groups.entries()].map(([sector, members]) => ({ ...aggregate(d, members.map(statOf)), sector }));

    return { rows, gaps };
  });

  return {
    rows: results.flatMap((r) => r.rows ?? []),
    skipped: results.flatMap((r) => (r.skip ? [r.skip] : [])),
    gaps: [...new Set(results.flatMap((r) => r.gaps ?? []))],
  };
}
