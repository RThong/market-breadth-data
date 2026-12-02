import { expect, test } from 'bun:test';
import { aggregate, priorExtreme, tickerStats, truncPct } from './breadth';

const day = (i: number) => new Date(Date.UTC(2020, 0, 1) + i * 86400000).toISOString().slice(0, 10);
const bars = (closes: number[]) => closes.map((close, i) => ({ date: day(i), close, volume: 100 }));

test('priorExtreme 只看之前的窗口、不含当天', () => {
  expect(priorExtreme([3, 1, 4, 1, 5], 2, (a, b) => a > b)).toEqual([undefined, 3, 3, 4, 4]);
  expect(priorExtreme([3, 1, 4, 1, 5], 2, (a, b) => a < b)).toEqual([undefined, 3, 1, 1, 1]);
});

test('不满 200 天算在上方,满 200 天后按收盘 > 均线判', () => {
  const s = tickerStats(bars([...Array(199).fill(10), 9, 11]));

  expect(s.get(day(198))!.above200).toBe(true); // 第 199 天:不满 200 天
  expect(s.get(day(199))!.above200).toBe(false); // 第 200 天:9 < 均线
  expect(s.get(day(200))!.above200).toBe(true); // 11 > 均线
});

test('等于均线不算上方', () => {
  expect(tickerStats(bars(Array(200).fill(10))).get(day(199))!.above200).toBe(false);
});

test('52 周新高 / 新低按之前 251 天的收盘价判', () => {
  const s = tickerStats(bars([10, 12, 11, 13, 9]));

  expect([0, 1, 2, 3, 4].map((i) => s.get(day(i))!.newHigh)).toEqual([false, true, false, true, false]);
  expect(s.get(day(4))!.newLow).toBe(true);
  // 251 天前的高点已出窗口
  const long = tickerStats(bars([100, ...Array(251).fill(10), 50]));
  expect(long.get(day(252))!.newHigh).toBe(true);
});

test('汇总:缺价不进分母,涨跌量按方向加总', () => {
  const s = tickerStats(bars([10, 11]));
  const t = tickerStats(bars([10, 9]));
  const r = aggregate(day(1), [s.get(day(1)), t.get(day(1)), undefined]);

  expect(r).toMatchObject({ members: 2, missing: 1, advancers: 1, decliners: 1, upVolume: 100, downVolume: 100, pctAbove200: 100 });
});

test('占比截断而非四舍五入,整数运算不丢精度', () => {
  expect(truncPct(61, 101)).toBe(60.39);
  expect(truncPct(49, 100)).toBe(49);
  expect(truncPct(0, 0)).toBe(0);
});

test('lastClosedDate:美东 16:30 前算昨天', async () => {
  const { lastClosedDate } = await import('./calendar');
  expect(lastClosedDate(new Date('2026-12-01T21:00:00Z'))).toBe('2026-11-30'); // 美东 16:00
  expect(lastClosedDate(new Date('2026-12-01T21:31:00Z'))).toBe('2026-12-01'); // 美东 16:31
  expect(lastClosedDate(new Date('2026-07-01T20:31:00Z'))).toBe('2026-07-01'); // 夏令时 16:31
});

test('mergeRows:新行缺价更多时保留旧行', async () => {
  const { mergeRows } = await import('./csv');
  const row = (date: string, missing: number, above200: number) => ({ ...aggregate(date, []), missing, above200 });
  const merged = mergeRows([row('d1', 0, 49), row('d2', 1, 10)], [row('d1', 1, 48), row('d2', 0, 11), row('d3', 2, 5)]);

  expect(merged.map((r) => [r.date, r.above200])).toEqual([['d1', 49], ['d2', 11], ['d3', 5]]);
});

test('computeRows:gaps 收录整只拉不到与某天缺 K 线的成分', async () => {
  const { computeRows } = await import('./compute');
  const ivs = ['A', 'B', 'C'].map((ticker) => ({ ticker, start: day(0), end: null }));
  const bars = new Map([
    ['A', bars3([10, 11, 12])],
    ['B', bars3([10, 11, 12]).filter((b) => b.date !== day(1))],
  ]);
  const withC = computeRows(ivs, bars, [day(1), day(2)]);
  const noC = computeRows(ivs.slice(0, 2), bars, [day(1), day(2)]);

  expect(withC.rows).toHaveLength(0); // C 整只拉不到:不出行
  expect(withC.gaps).toEqual(['C']);
  expect(noC.rows.map((r) => r.missing)).toEqual([1, 0]);
  expect(noC.gaps).toEqual(['B']);
});

function bars3(closes: number[]) {
  return closes.map((close, i) => ({ date: day(i), close, volume: 1 }));
}
