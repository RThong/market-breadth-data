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
  const { buildStats, computeRows } = await import('./compute');
  const ivs = ['A', 'B', 'C'].map((ticker) => ({ ticker, start: day(0), end: null }));
  const bars = new Map([
    ['A', bars3([10, 11, 12])],
    ['B', bars3([10, 11, 12]).filter((b) => b.date !== day(1))],
  ]);
  const withC = computeRows(ivs, buildStats(bars), [day(1), day(2)]);
  const noC = computeRows(ivs.slice(0, 2), buildStats(bars), [day(1), day(2)]);

  expect(withC.rows).toHaveLength(0); // C 整只拉不到:不出行
  expect(withC.gaps).toEqual(['C']);
  expect(noC.rows.map((r) => r.missing)).toEqual([1, 0]);
  expect(noC.gaps).toEqual(['B']);
});

function bars3(closes: number[]) {
  return closes.map((close, i) => ({ date: day(i), close, volume: 1 }));
}

test('formatJson:与 CSV 同列名、按日期排序、一行一条', async () => {
  const { formatJson, formatRows } = await import('./csv');
  const rows = [aggregate('2026-01-02', []), aggregate('2026-01-01', [])];
  const json = formatJson(rows);
  const parsed = JSON.parse(json);

  expect(parsed.map((r: { date: string }) => r.date)).toEqual(['2026-01-01', '2026-01-02']);
  expect(Object.keys(parsed[0]).join(',')).toBe(formatRows(rows).split('\n')[0]);
  expect(json.split('\n')).toHaveLength(5); // [ + 两行 + ] + 末尾空行
});

test('computeRows 按行业分组:每组各一行,没行业的不进任何组', async () => {
  const { buildStats, computeRows } = await import('./compute');
  const ivs = [
    { ticker: 'A', start: day(0), end: null, sector: 'Tech' },
    { ticker: 'B', start: day(0), end: null, sector: 'Tech' },
    { ticker: 'C', start: day(0), end: null, sector: 'Energy' },
    { ticker: 'D', start: day(0), end: null, sector: null },
  ];
  const bars = new Map(['A', 'B', 'C', 'D'].map((t) => [t, bars3([10, 11])]));
  const { rows } = computeRows(ivs, buildStats(bars), [day(1)], (iv) => iv.sector);

  expect(rows.map((r) => [r.sector, r.members]).sort()).toEqual([['Energy', 1], ['Tech', 2]]);
});

test('成分文件:sector 列读写往返,keepSectors 按代码 + 起始日沿用', async () => {
  const { formatIntervals, keepSectors, parseIntervals } = await import('./membership');
  const old = [
    { ticker: 'A', start: '2020-01-01', end: '2021-01-01', sector: 'Tech' },
    { ticker: 'B', start: '2020-01-01', end: null, sector: null },
  ];

  expect(parseIntervals(formatIntervals(old))).toEqual(old);
  expect(keepSectors([{ ticker: 'A', start: '2020-01-01', end: null }, { ticker: 'C', start: '2023-05-01', end: null }], old).map((iv) => iv.sector)).toEqual(['Tech', null]);
});

test('行业 CSV 往返:date 后多一列 sector,mergeRows 按日期 + 行业去重', async () => {
  const { formatRows, mergeRows, parseRows } = await import('./csv');
  const row = (date: string, sector: string, missing = 0) => ({ ...aggregate(date, []), sector, missing });
  const rows = [row('d1', 'Tech'), row('d1', 'Energy')];
  const csv = formatRows(rows);

  expect(csv.split('\n')[0].startsWith('date,sector,members')).toBe(true);
  expect(parseRows(csv).map((r) => r.sector)).toEqual(['Energy', 'Tech']);
  expect(mergeRows(rows, [row('d1', 'Tech', 0)])).toHaveLength(2);
});

test('keepLaterChanges:保留回填源截止日之后的结束与新加入', async () => {
  const { keepLaterChanges } = await import('./membership');
  const source = [
    { ticker: 'A', start: '2020-01-01', end: null },
    { ticker: 'B', start: '2020-01-01', end: '2021-01-01' },
  ];
  const existing = [
    { ticker: 'A', start: '2020-01-01', end: '2026-12-10', sector: 'Tech' }, // 每日任务在截止日后移出
    { ticker: 'B', start: '2020-01-01', end: '2021-01-01', sector: null },
    { ticker: 'C', start: '2026-12-10', end: null, sector: 'Energy' }, // 截止日后加入
  ];
  const merged = keepLaterChanges(source, existing, '2026-12-01');

  expect(merged.map((iv) => [iv.ticker, iv.end])).toEqual([['A', '2026-12-10'], ['B', '2021-01-01'], ['C', null]]);
});

test('keepSectors 只认代码 + 起始日,不按代码兜底(代码会被重新使用)', async () => {
  const { keepSectors } = await import('./membership');
  const old = [{ ticker: 'X', start: '2010-01-01', end: '2015-01-01', sector: 'Energy' }];

  expect(keepSectors([{ ticker: 'X', start: '2026-01-01', end: null }], old)[0].sector).toBeNull();
});

test('ndxMembersAsOf:成分表提前改或迟改,都按变动表的生效日校正', async () => {
  const { ndxMembersAsOf } = await import('./membership');
  const changes = [
    { date: '2026-12-21', added: 'ANT', removed: 'ALNY' },
    { date: '2026-10-09', added: 'MRNA', removed: 'WBD' },
    { date: '2020-01-01', added: 'OLD', removed: '' },
  ];
  const sorted = (asOf: string, list: string[]) => ndxMembersAsOf(list, changes, asOf).sort();

  // 生效前,表已提前改成新名单 → 撤回;生效当天,表还没改 → 补上;30 天外的旧变动不碰
  expect(sorted('2026-12-18', ['AAPL', 'ANT', 'MRNA'])).toEqual(['AAPL', 'ALNY', 'MRNA']);
  expect(sorted('2026-12-21', ['AAPL', 'ALNY', 'MRNA'])).toEqual(['AAPL', 'ANT', 'MRNA']);
  expect(() => ndxMembersAsOf([], [{ date: '2026-12-21', added: '[[Foo]]', removed: '' }], '2026-12-21')).toThrow();
});

test('applyNdxChanges:按生效日开关区间,漏跑也记在对的日子,重复跑不重复记;与成分表不一致报 problem', async () => {
  const { applyNdxChanges, currentMembers } = await import('./membership');
  const old = [
    { ticker: 'AAPL', start: '2007-02-01', end: null },
    { ticker: 'ALNY', start: '2025-01-01', end: null },
  ];
  const changes = [{ date: '2026-12-21', added: 'ANT', removed: 'ALNY' }];

  // 生效日没跑,12-23 才跑:起止仍记 12-21;成分表还没改也不算不一致(已生效的变动会校正它)
  const late = applyNdxChanges(old, changes, ['AAPL', 'ALNY'], '2026-12-23');
  expect(late.intervals.map((iv) => [iv.ticker, iv.start, iv.end])).toEqual([
    ['AAPL', '2007-02-01', null],
    ['ALNY', '2025-01-01', '2026-12-21'],
    ['ANT', '2026-12-21', null],
  ]);
  expect(late.problem).toBeUndefined();

  // 再跑一次不重复记
  const again = applyNdxChanges(late.intervals, changes, ['AAPL', 'ANT'], '2026-12-24');
  expect([again.added, again.removed, again.intervals.length]).toEqual([[], [], 3]);

  // 生效前:不动区间;成分表先改了而变动表没有这行 → 区间不跟着改,报 problem
  const early = applyNdxChanges(old, [], ['AAPL', 'ANT'], '2026-12-18');
  expect(currentMembers(early.intervals).sort()).toEqual(['AAPL', 'ALNY']);
  expect(early.problem).toContain('ANT');
});
