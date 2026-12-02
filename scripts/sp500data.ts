/**
 * 读 Johnbrick123/sp500-data 的 release 文件(只在回填时用):
 * gh release download data -R Johnbrick123/sp500-data --pattern prices.parquet --pattern membership_intervals.parquet
 *
 * prices.parquet 的 close「按来源原样存」:Yahoo 来源已调拆股,Tiingo / CRSP / 存档来源是原始成交价。
 * 统一成只调拆股:原始价 ÷ 该日之后全部拆股比例之积;Yahoo 行已是这个口径,原样用。
 */
import { asyncBufferFromFile, parquetMetadataAsync, parquetRead, parquetReadObjects } from 'hyparquet';
import type { Bar } from '../src/breadth';
import type { Interval } from '../src/membership';

const compressors = { ZSTD: (input: Uint8Array) => new Uint8Array(Bun.zstdDecompressSync(input)) };
const day = (v: unknown) => new Date(v as number).toISOString().slice(0, 10);

type Raw = { date: string; close: number; volume: number; split: number; source: string };

export async function readIntervals(path: string): Promise<Interval[]> {
  const rows = (await parquetReadObjects({ file: await asyncBufferFromFile(path) })) as { ticker: string; start: unknown; end: unknown }[];
  return rows.map((r) => ({ ticker: r.ticker, start: day(r.start), end: r.end == null ? null : day(r.end) }));
}

/** renames.csv:旧代码 → 现代码(FB → META)。 */
export async function readRenames(dir: string): Promise<Record<string, string>> {
  const lines = (await Bun.file(`${dir}/renames.csv`).text()).trim().split(/\r?\n/).slice(1);
  return Object.fromEntries(lines.map((l) => l.split(',').map((s) => s.trim())));
}

/** 只调拆股;keep 为空 = 全部票。from 之前的行丢掉(但拆股因子按全段算)。 */
export async function readBars(path: string, from: string, keep?: Set<string>): Promise<Map<string, Bar[]>> {
  const file = await asyncBufferFromFile(path);
  const metadata = await parquetMetadataAsync(file);
  const raw = new Map<string, Raw[]>();
  let start = 0;

  for (const rg of metadata.row_groups) {
    const n = Number(rg.num_rows);
    await parquetRead({
      file,
      metadata,
      compressors,
      columns: ['date', 'ticker', 'close', 'volume', 'stock_splits', 'source'],
      rowStart: start,
      rowEnd: start + n,
      onComplete: (rows: unknown[][]) =>
        rows.forEach(([d, t, close, volume, split, source]) => {
          if (close == null || (keep && !keep.has(t as string))) return;
          const list = raw.get(t as string) ?? raw.set(t as string, []).get(t as string)!;
          list.push({ date: day(d), close: close as number, volume: (volume as number) ?? 0, split: (split as number) || 0, source: source as string });
        }),
    });
    start += n;
  }

  return new Map([...raw.entries()].map(([t, rows]) => [t, adjust(rows).filter((b) => b.date >= from)]));
}

/**
 * 每行是否已是 Yahoo 口径(已调拆股):yahoo 来源是;`*-patch` 是补缺的单日,沿用前一个非补丁行的口径
 * (实测 AAPL 2002-07-12 的 crsp-patch 夹在 yahoo 行中间、已调拆股,按原始价再调一遍会差 56 倍)。
 */
export function yahooScale(sorted: Raw[]): boolean[] {
  let last = false;
  return sorted.map((r) => {
    if (r.source.endsWith('-patch')) return last;
    last = r.source.startsWith('yahoo');
    return last;
  });
}

/** 从后往前累乘拆股比例;拆股当天的价格已是拆后价,所以因子在处理完当天之后才乘上。 */
export function adjust(rows: Raw[]): Bar[] {
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  const scaled = yahooScale(sorted);
  const out: Bar[] = [];
  let factor = 1;

  for (let i = sorted.length - 1; i >= 0; i--) {
    const r = sorted[i];
    const f = scaled[i] ? 1 : factor;
    out.push({ date: r.date, close: r.close / f, volume: Math.round(r.volume * f) });
    if (r.split > 0) factor *= r.split;
  }

  return out.reverse();
}
