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

/** Wikipedia 纳指变动表的一行:代码是当年原文(未换成 Yahoo 写法),没有调入 / 调出的那格为空。 */
export type NdxChange = { date: string; added: string; removed: string };

const yahooTicker = (t: string) => t.replace('.', '-');

/** 近 30 天(含生效日在 asOf 之后)的变动,从早到晚。代码格式认不出就抛,免得悄悄漏掉一次调整。 */
function recentChanges(changes: NdxChange[], asOf: string): NdxChange[] {
  const since = new Date(Date.parse(`${asOf}T00:00:00Z`) - 30 * 86400000).toISOString().slice(0, 10);
  const recent = changes.filter((c) => c.date > since).sort((a, b) => a.date.localeCompare(b.date));
  const bad = recent.flatMap((c) => [c.added, c.removed]).filter((t) => t && !/^[A-Z][A-Z.]*$/.test(t));

  if (bad.length) throw new Error(`纳指变动表里认不出的代码:${bad.join(' ')}`);
  return recent;
}

/**
 * 纳指 100 在 asOf 那天的成分:Wikipedia 成分表为底,用近 30 天带生效日的变动校正 ——
 * 编辑改成分表可能早于也可能晚于生效日:生效日在 asOf 之后的撤回,已生效但表里还没改的补上。
 */
export function ndxMembersAsOf(list: string[], changes: NdxChange[], asOf: string): string[] {
  const members = new Set(list);

  recentChanges(changes, asOf).forEach((c) => {
    const [joins, leaves] = c.date <= asOf ? [c.added, c.removed] : [c.removed, c.added];
    if (leaves) members.delete(yahooTicker(leaves));
    if (joins) members.add(yahooTicker(joins));
  });

  return [...members];
}

/** problem:区间已更新、宽度照算,但有需要人看的不一致(Actions 亮红)。 */
export type SyncResult = { intervals: Interval[]; added: string[]; removed: string[]; problem?: string };

/** 按官方当前名单更新区间:新出现的从 date 起算(行业待补),消失的在 date 结束。 */
export function syncCurrent(ivs: Interval[], current: string[], date: string): SyncResult {
  const now = new Set(current);
  const open = new Set(currentMembers(ivs));
  const added = current.filter((t) => !open.has(t));
  const removed = [...open].filter((t) => !now.has(t));
  const closed = ivs.map((iv) => (iv.end === null && removed.includes(iv.ticker) ? { ...iv, end: date } : iv));

  return { intervals: [...closed, ...added.map((ticker) => ({ ticker, start: date, end: null, sector: null }))], added, removed };
}

/**
 * 纳指按变动表记区间:近 30 天已生效的变动按生效日开 / 关区间 —— 漏跑几天,下一轮也记在对的日子;重复跑不会重复记。
 * 记完和 Wikipedia 成分表(经 ndxMembersAsOf 校正到 asOf)核对,对不上只写进 problem、不拿成分表改区间:
 * 成分表先改了而变动表没补、或期间改过代码,都会在这里露出来,由人核对。
 */
export function applyNdxChanges(ivs: Interval[], changes: NdxChange[], list: string[], asOf: string): SyncResult {
  const effective = recentChanges(changes, asOf).filter((c) => c.date <= asOf);
  const synced = effective.reduce<SyncResult>(
    (acc, c) => {
      const leaving = c.removed ? yahooTicker(c.removed) : null;
      const joining = c.added ? yahooTicker(c.added) : null;
      const closes = !!leaving && acc.intervals.some((iv) => iv.ticker === leaving && iv.end === null && iv.start < c.date);
      // 已在成分里、或这天开过又关了的(窗口内先进后出),都不再开
      const opens = !!joining && !acc.intervals.some((iv) => iv.ticker === joining && (iv.end === null || iv.start === c.date));

      return {
        intervals: [
          ...acc.intervals.map((iv) => (closes && iv.ticker === leaving && iv.end === null ? { ...iv, end: c.date } : iv)),
          ...(opens ? [{ ticker: joining as string, start: c.date, end: null, sector: null }] : []),
        ],
        added: opens ? [...acc.added, `${joining}(${c.date})`] : acc.added,
        removed: closes ? [...acc.removed, `${leaving}(${c.date})`] : acc.removed,
      };
    },
    { intervals: ivs, added: [], removed: [] },
  );
  const expected = new Set(ndxMembersAsOf(list, changes, asOf));
  const actual = new Set(currentMembers(synced.intervals));
  const onlyList = [...expected].filter((t) => !actual.has(t));
  const onlyChanges = [...actual].filter((t) => !expected.has(t));

  return onlyList.length || onlyChanges.length
    ? { ...synced, problem: `按变动表记完后与成分表对不上:只在成分表 ${onlyList.join(' ') || '无'} / 只在变动表 ${onlyChanges.join(' ') || '无'},区间照变动表记,需人工核对` }
    : synced;
}
