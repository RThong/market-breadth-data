import { jsonLines } from './csv';

/**
 * 成分区间:start 是第一个成员日(含),end 是第一个不再是成员的日子(不含),null = 仍是成分。
 * ticker 一律用 Yahoo 写法(BRK-B 而非 BRK.B)。
 * sector:Morningstar 式 11 个行业(Sharadar / Yahoo 同一套名称),查不到为 null。
 */
export type Interval = { ticker: string; start: string; end: string | null; sector?: string | null };

export const isMember = (iv: Interval, date: string) => iv.start <= date && (iv.end === null || date < iv.end);

export const activeOn = (ivs: Interval[], date: string) => ivs.filter((iv) => isMember(iv, date));

export const membersOn = (ivs: Interval[], date: string) => activeOn(ivs, date).map((iv) => iv.ticker);

export const currentMembers = (ivs: Interval[]) => ivs.filter((iv) => iv.end === null).map((iv) => iv.ticker);

export function parseIntervals(csv: string): Interval[] {
  return csv
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => {
      const [ticker, start, end, sector] = line.split(',');
      return { ticker, start, end: end || null, sector: sector || null };
    });
}

const sortIntervals = (ivs: Interval[]) => [...ivs].sort((a, b) => a.ticker.localeCompare(b.ticker) || a.start.localeCompare(b.start));

export function formatIntervals(ivs: Interval[]): string {
  return `ticker,start,end,sector\n${sortIntervals(ivs).map((iv) => `${iv.ticker},${iv.start},${iv.end ?? ''},${iv.sector ?? ''}`).join('\n')}\n`;
}

/** 一行一个区间,end 仍是成分时为 null。 */
export function formatIntervalsJson(ivs: Interval[]): string {
  return jsonLines(sortIntervals(ivs).map((iv) => ({ ticker: iv.ticker, start: iv.start, end: iv.end, sector: iv.sector ?? null })));
}

/** CSV 是读写的真值源,JSON 每次从同一批区间生成。 */
export async function writeIntervals(name: string, ivs: Interval[]): Promise<void> {
  await Bun.write(`data/membership/${name}.csv`, formatIntervals(ivs));
  await Bun.write(`data/membership/${name}.json`, formatIntervalsJson(ivs));
}

/** 读已发布的成分文件;还没有(从头搭环境)时返回空。 */
export async function loadIntervals(name: string): Promise<Interval[]> {
  const file = Bun.file(`data/membership/${name}.csv`);
  return (await file.exists()) ? parseIntervals(await file.text()) : [];
}

const keyOf = (iv: Interval) => `${iv.ticker}|${iv.start}`;

/**
 * 重新生成区间时沿用旧文件里的行业,只认「代码 + 起始日」完全相同的区间:
 * 不按代码兜底 —— 代码会被别的公司重新使用,套过来就是错的行业。
 */
export function keepSectors(fresh: Interval[], old: Interval[]): Interval[] {
  const sectors = new Map(old.map((iv) => [keyOf(iv), iv.sector]));
  return fresh.map((iv) => ({ ...iv, sector: iv.sector ?? sectors.get(keyOf(iv)) ?? null }));
}

/**
 * 回填源只到 cutoff:用回填源重建区间时,保留已发布文件里 cutoff 之后每日任务记下的变动 ——
 * 之后才结束的(回填源里仍是成分)沿用结束日,之后才加入的整条保留。
 */
export function keepLaterChanges(source: Interval[], existing: Interval[], cutoff: string): Interval[] {
  const later = new Map(existing.filter((iv) => iv.start > cutoff || (iv.end !== null && iv.end > cutoff)).map((iv) => [keyOf(iv), iv]));
  const updated = source.map((iv) => (iv.end === null && later.get(keyOf(iv))?.end ? { ...iv, end: later.get(keyOf(iv))!.end } : iv));
  const known = new Set(source.map(keyOf));

  return [...updated, ...[...later.values()].filter((iv) => iv.start > cutoff && !known.has(keyOf(iv)))];
}

export type SyncResult = { intervals: Interval[]; added: string[]; removed: string[] };

/** 按官方当前名单更新区间:新出现的从 date 起算(行业待补),消失的在 date 结束。 */
export function syncCurrent(ivs: Interval[], current: string[], date: string): SyncResult {
  const now = new Set(current);
  const open = new Set(currentMembers(ivs));
  const added = current.filter((t) => !open.has(t));
  const removed = [...open].filter((t) => !now.has(t));
  const closed = ivs.map((iv) => (iv.end === null && removed.includes(iv.ticker) ? { ...iv, end: date } : iv));

  return { intervals: [...closed, ...added.map((ticker) => ({ ticker, start: date, end: null, sector: null }))], added, removed };
}
