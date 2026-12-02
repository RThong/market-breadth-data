import YahooFinance from 'yahoo-finance2';
import type { Bar } from './breadth';

const yf = new YahooFinance({ suppressNotices: ['yahooSurvey'] });
const UA = 'market-breadth-data/0.1 (+https://github.com/RThong/market-breadth-data)';

/**
 * Yahoo 日 K:close 只调拆股、不调分红。美股时间戳在美东开盘时刻,按 UTC 取日期即为交易日。
 * to 缺省 = 到现在;重拉时传一个不同的 to 能绕开 Yahoo / CDN 对同一请求的缓存。
 */
export async function fetchBars(symbol: string, from: string, to?: string): Promise<Bar[]> {
  const r = await yf.chart(symbol, { period1: from, ...(to && { period2: to }), interval: '1d' });

  return r.quotes
    .filter((q) => q.close != null)
    .map((q) => ({ date: q.date.toISOString().slice(0, 10), close: q.close as number, volume: q.volume ?? 0 }));
}

/** 并发拉多只,失败的重试一次;仍失败的不出现在结果里,由调用方判缺。 */
export async function fetchMany(symbols: string[], from: string, { concurrency = 8, to }: { concurrency?: number; to?: string } = {}): Promise<Map<string, Bar[]>> {
  const out = new Map<string, Bar[]>();
  const queue = [...symbols];
  const one = async (s: string) => {
    try {
      out.set(s, await fetchBars(s, from, to));
    } catch {
      await Bun.sleep(2000);
      await fetchBars(s, from, to)
        .then((b) => out.set(s, b))
        .catch((e) => console.warn(`拉不到 ${s}: ${(e as Error).message}`));
    }
  };
  const worker = async () => {
    for (let s = queue.shift(); s !== undefined; s = queue.shift()) await one(s);
  };

  await Promise.all(Array.from({ length: concurrency }, worker));
  return out;
}

/** 纳指 100 当前成分:Nasdaq 官网接口(免 key,要浏览器 UA)。 */
export async function fetchNdxCurrent(): Promise<string[]> {
  const res = await fetch('https://api.nasdaq.com/api/quote/list-type/nasdaq100', {
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', Accept: 'application/json' },
  });
  const rows: { symbol: string }[] | undefined = (await res.json())?.data?.data?.rows;

  if (!rows?.length) throw new Error(`Nasdaq 成分接口返回异常(HTTP ${res.status})`);
  return rows.map((r) => r.symbol.replace('.', '-'));
}

/** 当前名单;pending = 名单里有尚未生效的变动,这次不该同步。 */
export type Current = { members: string[]; pending: boolean };

/** 纳指名单由 Nasdaq 官方在生效日更新,没有「提前改」的问题。 */
export const ndxCurrent = async (): Promise<Current> => ({ members: await fetchNdxCurrent(), pending: false });

/**
 * 标普 500 当前成分:Wikipedia「List of S&P 500 companies」的 constituents 表。
 * 编辑常在 S&P 公告后、生效前就改表:有「Date added」晚于 asOf 的行 = 变动未生效,pending。
 */
export async function spxCurrent(asOf: string): Promise<Current> {
  const url = 'https://en.wikipedia.org/w/api.php?action=parse&page=List_of_S%26P_500_companies&prop=wikitext&format=json&formatversion=2';
  const text: string = (await (await fetch(url, { headers: { 'User-Agent': UA } })).json()).parse.wikitext;
  const start = text.indexOf('id="constituents"');
  const table = text.slice(start, text.indexOf('\n|}', start));
  const rows = table
    .split('\n|-')
    .slice(2) // 第一段是表头
    .flatMap((row) => {
      // 第一格是 {{NyseSymbol|MMM}} / {{NasdaqSymbol|…}} / {{BZX link|CBOE}} 等,取模板参数;行首可能是 | 或 ||
      const symbol = row.match(/^\s*\|\|?\s*\{\{[^|}]+\|([^}|]+)\}\}/)?.[1]?.trim().replace('.', '-');
      const added = row.match(/\|\|\s*(\d{4}-\d{2}-\d{2})\s*\n/)?.[1];
      return symbol ? [{ symbol, added }] : [];
    });

  if (start < 0 || rows.length < 495) throw new Error(`Wikipedia 标普成分表解析异常(${rows.length} 只)`);
  return { members: rows.map((r) => r.symbol), pending: rows.some((r) => r.added && r.added > asOf) };
}

/**
 * Yahoo 行业(Morningstar 式,与 Sharadar 同名;2026-12 对当前标普成分 495/503 一致)。
 * 没有行业字段返回 null;请求出错(限流、改版)照常抛出,由调用方记下原因。
 */
export async function fetchSector(symbol: string): Promise<string | null> {
  const r = await yf.quoteSummary(symbol, { modules: ['assetProfile'] });
  return r.assetProfile?.sector || null;
}
