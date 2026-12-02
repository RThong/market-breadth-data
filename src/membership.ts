/**
 * 成分区间:start 是第一个成员日(含),end 是第一个不再是成员的日子(不含),null = 仍是成分。
 * ticker 一律用 Yahoo 写法(BRK-B 而非 BRK.B)。
 */
export type Interval = { ticker: string; start: string; end: string | null };

export const isMember = (iv: Interval, date: string) => iv.start <= date && (iv.end === null || date < iv.end);

export const membersOn = (ivs: Interval[], date: string) => ivs.filter((iv) => isMember(iv, date)).map((iv) => iv.ticker);

export const currentMembers = (ivs: Interval[]) => ivs.filter((iv) => iv.end === null).map((iv) => iv.ticker);

export function parseIntervals(csv: string): Interval[] {
  return csv
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => {
      const [ticker, start, end] = line.split(',');
      return { ticker, start, end: end || null };
    });
}

export function formatIntervals(ivs: Interval[]): string {
  const sorted = [...ivs].sort((a, b) => a.ticker.localeCompare(b.ticker) || a.start.localeCompare(b.start));
  return `ticker,start,end\n${sorted.map((iv) => `${iv.ticker},${iv.start},${iv.end ?? ''}`).join('\n')}\n`;
}

export type SyncResult = { intervals: Interval[]; added: string[]; removed: string[] };

/** 按官方当前名单更新区间:新出现的从 date 起算,消失的在 date 结束。 */
export function syncCurrent(ivs: Interval[], current: string[], date: string): SyncResult {
  const now = new Set(current);
  const open = new Set(currentMembers(ivs));
  const added = current.filter((t) => !open.has(t));
  const removed = [...open].filter((t) => !now.has(t));
  const closed = ivs.map((iv) => (iv.end === null && removed.includes(iv.ticker) ? { ...iv, end: date } : iv));

  return { intervals: [...closed, ...added.map((ticker) => ({ ticker, start: date, end: null }))], added, removed };
}
