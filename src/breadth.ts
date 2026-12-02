/** 一只票一天的日 K(收盘价只调拆股、不调分红)。 */
export type Bar = { date: string; close: number; volume: number };

/** 一只票某天对宽度的贡献,由 tickerStats 一次性预算。 */
export type DayStat = {
  close: number;
  volume: number;
  above50: boolean;
  above200: boolean;
  newHigh: boolean;
  newLow: boolean;
  /** 相对前一交易日:1 涨 / -1 跌 / 0 平;上市首日没有前一天 = null。 */
  change: 1 | -1 | 0 | null;
};

export type BreadthRow = {
  /** 只有按行业拆分的行才有。 */
  sector?: string;
  date: string;
  members: number;
  missing: number;
  above50: number;
  above200: number;
  pctAbove50: number;
  pctAbove200: number;
  newHigh52w: number;
  newLow52w: number;
  advancers: number;
  decliners: number;
  unchanged: number;
  upVolume: number;
  downVolume: number;
};

const YEAR = 252;

/**
 * out[i] = closes 在 [i - window, i) 里的极值(不含当天);没有之前的数据为 undefined。
 * 单调队列,O(n):回填 30 年 × 上千只票时,逐日切片求极值会慢到不可用。
 */
export function priorExtreme(closes: number[], window: number, better: (a: number, b: number) => boolean) {
  const out: (number | undefined)[] = [];
  const dq: number[] = []; // 存下标,对应的值单调

  for (let i = 0; i < closes.length; i++) {
    while (dq.length && dq[0] < i - window) dq.shift();
    out.push(dq.length ? closes[dq[0]] : undefined);
    while (dq.length && !better(closes[dq[dq.length - 1]], closes[i])) dq.pop();
    dq.push(i);
  }

  return out;
}

/**
 * 不满 N 天的票算作在均线上方:与 Barchart $NDTH 的口径一致(2026-12 用 25 个交易日逐日对过)。
 * 新高 / 新低比的是之前最多 251 个交易日的收盘价(连同当天共 52 周),不满一年就用已有的历史。
 */
export function tickerStats(bars: Bar[]): Map<string, DayStat> {
  const closes = bars.map((b) => b.close);
  const prefix = closes.reduce<number[]>((acc, c, i) => {
    acc.push((acc[i - 1] ?? 0) + c);
    return acc;
  }, []);
  const sma = (i: number, n: number) => (prefix[i] - (prefix[i - n] ?? 0)) / n;
  const above = (i: number, n: number) => i + 1 < n || closes[i] > sma(i, n);
  const hi = priorExtreme(closes, YEAR - 1, (a, b) => a > b);
  const lo = priorExtreme(closes, YEAR - 1, (a, b) => a < b);

  return new Map(
    bars.map((b, i) => {
      const prev = closes[i - 1];

      return [
        b.date,
        {
          close: b.close,
          volume: b.volume,
          above50: above(i, 50),
          above200: above(i, 200),
          newHigh: hi[i] !== undefined && b.close > hi[i],
          newLow: lo[i] !== undefined && b.close < lo[i],
          change: prev === undefined ? null : b.close > prev ? 1 : b.close < prev ? -1 : 0,
        },
      ];
    }),
  );
}

/** 占比截断到 2 位小数(同 Barchart);用整数运算,避免浮点把 49.00 截成 48.99。 */
export const truncPct = (k: number, n: number) => (n === 0 ? 0 : Math.floor((k * 10000) / n) / 100);

/** 汇总某天全部成分的贡献;stats[i] 为 undefined = 该成分当天没有价格(停牌 / 缺数据),计入 missing、不进分母。 */
export function aggregate(date: string, stats: (DayStat | undefined)[]): BreadthRow {
  const have = stats.filter((s): s is DayStat => s !== undefined);
  const count = (f: (s: DayStat) => boolean) => have.filter(f).length;
  const volume = (dir: 1 | -1) => have.filter((s) => s.change === dir).reduce((a, s) => a + s.volume, 0);
  const above50 = count((s) => s.above50);
  const above200 = count((s) => s.above200);

  return {
    date,
    members: have.length,
    missing: stats.length - have.length,
    above50,
    above200,
    pctAbove50: truncPct(above50, have.length),
    pctAbove200: truncPct(above200, have.length),
    newHigh52w: count((s) => s.newHigh),
    newLow52w: count((s) => s.newLow),
    advancers: count((s) => s.change === 1),
    decliners: count((s) => s.change === -1),
    unchanged: count((s) => s.change === 0),
    upVolume: volume(1),
    downVolume: volume(-1),
  };
}
