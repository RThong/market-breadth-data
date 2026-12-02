import { aggregate, type Bar, type BreadthRow, tickerStats } from './breadth';
import { type Interval, membersOn } from './membership';

/** 候选交易日 = 任何票有 K 线的日子;假日里个别票的脏数据由 computeRows 按「不到一半成分有价」剔掉。 */
export function candidateDays(bars: Map<string, Bar[]>, from: string, to: string): string[] {
  const dates = new Set([...bars.values()].flatMap((list) => list.map((b) => b.date)));
  return [...dates].filter((d) => d >= from && d <= to).sort();
}

/**
 * 逐日按当天的成分汇总。
 * 某成分整只没有 K 线(拉取失败)时,它在成员期内的日子一律不出行,宁缺勿错。
 * gaps = 整只拉不到、或某个出行日缺 K 线的成分,供调用方重拉。
 */
export function computeRows(ivs: Interval[], bars: Map<string, Bar[]>, days: string[]): { rows: BreadthRow[]; skipped: string[]; gaps: string[] } {
  const stats = new Map([...bars.entries()].map(([t, list]) => [t, tickerStats(list)]));
  const results = days.map((d) => {
    const members = membersOn(ivs, d);
    const lost = members.filter((t) => !stats.has(t));

    if (lost.length) return { skip: `${d}(拉不到 ${lost.join(' ')})`, gaps: lost };

    const row = aggregate(d, members.map((t) => stats.get(t)!.get(d)));
    const gaps = members.filter((t) => !stats.get(t)!.has(d));

    return row.members * 2 < members.length ? {} : { row, gaps };
  });

  return {
    rows: results.flatMap((r) => (r.row ? [r.row] : [])),
    skipped: results.flatMap((r) => (r.skip ? [r.skip] : [])),
    gaps: [...new Set(results.flatMap((r) => r.gaps ?? []))],
  };
}
