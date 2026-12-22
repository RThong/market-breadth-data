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

/** Wikipedia 变动表(标普 / 纳指同一版式)的一行:代码是当年原文(未换成 Yahoo 写法),没有调入 / 调出的那格为空。 */
export type IndexChange = { date: string; added: string; removed: string };

const yahooTicker = (t: string) => t.replace('.', '-');

const daysBefore = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);

/** 近 30 天(含生效日在 asOf 之后)的变动,从早到晚。代码格式认不出就抛,免得悄悄漏掉一次调整。 */
function recentChanges(changes: IndexChange[], asOf: string): IndexChange[] {
  const since = daysBefore(asOf, 30);
  const recent = changes.filter((c) => c.date > since).sort((a, b) => a.date.localeCompare(b.date));
  const bad = recent.flatMap((c) => [c.added, c.removed]).filter((t) => t && !/^[A-Z][A-Z.]*$/.test(t));

  if (bad.length) throw new Error(`变动表里认不出的代码:${bad.join(' ')}`);
  return recent;
}

/**
 * 指数在 asOf 那天的成分:Wikipedia 成分表为底,用近 30 天带生效日的变动校正 ——
 * 编辑改成分表可能早于也可能晚于生效日:生效日在 asOf 之后的撤回,已生效但表里还没改的补上。
 */
export function membersAsOf(list: string[], changes: IndexChange[], asOf: string): string[] {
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

/**
 * 按变动表记区间:近 30 天已生效的变动按生效日开 / 关 —— 漏跑几天,下一轮也记在对的日子;重复跑不会重复记。
 * 近 30 天内记过、但起止日和变动表不同的,改成变动表的(当时记的可能是运行当天或公告日);
 * 更正后的日期可以晚于 asOf,所以判断「现在是不是成分」要用 membersOn,不能只看 end 是否为空。
 */
function logChanges(ivs: Interval[], changes: IndexChange[], asOf: string): SyncResult {
  const since = daysBefore(asOf, 30);

  return recentChanges(changes, asOf).reduce<SyncResult>(
    (acc, { date, added, removed }) => {
      const effective = date <= asOf;
      const joining = added && yahooTicker(added);
      const leaving = removed && yahooTicker(removed);
      const started = acc.intervals.find((iv) => iv.ticker === joining && iv.start > since);
      const ended = acc.intervals.find((iv) => iv.ticker === leaving && iv.end !== null && iv.end > since);
      const open = acc.intervals.find((iv) => iv.ticker === leaving && iv.end === null && iv.start < date);

      const restart = started && started.start !== date && (started.end === null || date < started.end) ? started : undefined;
      const reend = !open && ended && ended.end !== date && ended.start < date ? ended : undefined;
      const closing = effective ? open : undefined;
      const opens = effective && !!joining && !started && !acc.intervals.some((iv) => iv.ticker === joining && iv.end === null);

      return {
        intervals: [
          ...acc.intervals.map((iv) => (iv === restart ? { ...iv, start: date } : iv === closing || iv === reend ? { ...iv, end: date } : iv)),
          ...(opens ? [{ ticker: joining, start: date, end: null, sector: null }] : []),
        ],
        added: [...acc.added, ...(opens ? [`${joining}(${date})`] : []), ...(restart ? [`${joining}(${restart.start} 更正为 ${date})`] : [])],
        removed: [...acc.removed, ...(closing ? [`${leaving}(${date})`] : []), ...(reend ? [`${leaving}(${reend.end} 更正为 ${date})`] : [])],
      };
    },
    { intervals: ivs, added: [], removed: [] },
  );
}

/**
 * 纳指:只按变动表记。记完和 Wikipedia 成分表(经 membersAsOf 校正到 asOf)核对,对不上只写进 problem、不拿成分表改区间:
 * 成分表先改了而变动表没补、或期间改过代码,都会在这里露出来,由人核对。
 */
export function applyChanges(ivs: Interval[], changes: IndexChange[], list: string[], asOf: string): SyncResult {
  const synced = logChanges(ivs, changes, asOf);
  const expected = new Set(membersAsOf(list, changes, asOf));
  const actual = new Set(membersOn(synced.intervals, asOf));
  const onlyList = [...expected].filter((t) => !actual.has(t));
  const onlyChanges = [...actual].filter((t) => !expected.has(t));

  return onlyList.length || onlyChanges.length
    ? { ...synced, problem: `按变动表记完后与成分表对不上:只在成分表 ${onlyList.join(' ') || '无'} / 只在变动表 ${onlyChanges.join(' ') || '无'},区间照变动表记,需人工核对` }
    : synced;
}

/**
 * 变动表偶尔把公告日写成生效日(OKTA 写 2026-10-30,实际 11-04):调入的票在成分表里有「Date added」、
 * 只差几天且更晚的,以成分表为准。成分表更早的不取:两表相差几天的 39 次历史调入里,准的总是较晚的那个(2026-12 核对)。
 * 差得多的是同一代码以前的成员期,不碰。
 */
export function alignDates(changes: IndexChange[], addedOn: Map<string, string>): IndexChange[] {
  return changes.map((c) => {
    const listed = addedOn.get(yahooTicker(c.added));
    return listed && listed > c.date && daysBefore(listed, 10) <= c.date ? { ...c, date: listed } : c;
  });
}

/**
 * 标普:先按变动表记(日期准),剩下和成分表对不上的再按成分表同步、起止记为当天 ——
 * 变动表不记改代码(每年好几次),只靠它会天天对不上。
 * 变动表能解释的差异(成分表还没改、或提前改了)不动区间;满 30 天成分表仍没改的报 problem。
 * 剩下的调入、调出只数相等才同步(改代码是一进一出),否则看不出谁对谁,报 problem、不改区间。
 */
export function syncByLogThenList(ivs: Interval[], changes: IndexChange[], list: string[], addedOn: Map<string, string>, asOf: string): SyncResult {
  const aligned = alignDates(changes, addedOn);
  const logged = logChanges(ivs, aligned, asOf);
  const actual = membersOn(logged.intervals, asOf);
  const onlyList = list.filter((t) => !actual.includes(t));
  const onlyFile = actual.filter((t) => !list.includes(t));

  // 只看近一年:更早的调出可能是同一代码以前的公司
  const events = aligned.filter((c) => c.date > daysBefore(asOf, 365)).sort((a, b) => a.date.localeCompare(b.date));
  const last = (t: string) => events.filter((c) => c.date <= asOf && [c.added, c.removed].map(yahooTicker).includes(t)).at(-1);
  const upcoming = (t: string, side: 'added' | 'removed') => events.some((c) => c.date > asOf && yahooTicker(c[side]) === t);
  // 成分表与变动表最近一次记录相反:成分表里有它、变动表却已调出,或反过来
  const against = (t: string, side: 'added' | 'removed') => {
    const c = last(t);
    return c && yahooTicker(c[side]) === t ? c.date : undefined;
  };

  const adds = onlyList.filter((t) => !upcoming(t, 'added') && !against(t, 'removed'));
  const unlogged = adds.filter((t) => (addedOn.get(t) ?? '') > asOf); // 未生效的调入,变动表还没写
  const joining = adds.filter((t) => !unlogged.includes(t));
  const leaving = onlyFile.filter((t) => !upcoming(t, 'removed') && !against(t, 'added'));

  const since = daysBefore(asOf, 30);
  const stale = [...onlyList.filter((t) => (against(t, 'removed') ?? asOf) <= since), ...onlyFile.filter((t) => (against(t, 'added') ?? asOf) <= since)];
  // 多出来的调出不超过未生效的调入只数:就是它们对应的调出,等生效
  const waiting = !joining.length && leaving.length <= unlogged.length;
  const balanced = joining.length === leaving.length;
  const problem = [
    ...(stale.length ? [`变动表已记满 30 天、成分表仍相反:${stale.join(' ')}`] : []),
    ...(waiting || balanced ? [] : [`变动表解释不了、只数也对不上:只在成分表 ${joining.join(' ') || '无'} / 只在已发布成分 ${leaving.join(' ') || '无'}`]),
  ].join(';');
  const result = problem ? { ...logged, problem: `${problem},没按成分表改,需人工核对` } : logged;

  if (!balanced || !joining.length) return result;
  return {
    ...result,
    intervals: [
      ...logged.intervals.map((iv) => (iv.end === null && leaving.includes(iv.ticker) ? { ...iv, end: asOf } : iv)),
      ...joining.map((ticker) => ({ ticker, start: asOf, end: null, sector: null })),
    ],
    added: [...logged.added, ...joining],
    removed: [...logged.removed, ...leaving],
  };
}
