import YahooFinance from 'yahoo-finance2';
import type { Bar } from './breadth';
import type { IndexChange } from './membership';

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

async function wikitext(page: string): Promise<string> {
  const res = await fetch(`https://en.wikipedia.org/w/api.php?action=parse&page=${page}&prop=wikitext&format=json&formatversion=2`, { headers: { 'User-Agent': UA } });
  const body = res.ok ? await res.json() : null;
  const text: string | undefined = body?.parse?.wikitext;

  if (!text) throw new Error(`Wikipedia ${page} 取不到(HTTP ${res.status}${body?.error ? `,${body.error.code}` : ''})`);
  return text;
}

/** 取 wikitext 里 id 为 tableId 的表,去掉表头后的数据行(每段一行,空段丢掉)。 */
function tableRows(text: string, tableId: string, headerRows: number): string[] {
  const start = text.indexOf(`id="${tableId}"`);

  if (start < 0) throw new Error(`Wikipedia 找不到 ${tableId} 表`);
  return text
    .slice(start, text.indexOf('\n|}', start))
    .split('\n|-')
    .slice(headerRows)
    .filter((row) => row.trim());
}

/**
 * 纳指 100 成分表:Wikipedia「List of NASDAQ-100 companies」的 constituents 表(Yahoo 写法),只用来核对变动表。
 * 原来用 Nasdaq 官网接口,2026-12-17 起整个 nasdaq.com 对脚本直接断连,改用这里。
 * 每一行都要认出代码:漏认一行会被当成调出。
 */
export async function fetchNdxList(): Promise<string[]> {
  const rows = tableRows(await wikitext('List_of_NASDAQ-100_companies'), 'constituents', 2);
  const tickers = rows.map((row) => row.match(/^\s*\|\s*([A-Z][A-Z.]*)\s*\|\|/)?.[1]);
  const bad = rows.filter((_, i) => !tickers[i]);

  if (bad.length) throw new Error(`Wikipedia 纳指成分表有认不出的行:${bad.map((r) => r.trim().slice(0, 40)).join(' / ')}`);
  if (rows.length < 95 || rows.length > 110) throw new Error(`Wikipedia 纳指成分表行数异常(${rows.length})`);
  return tickers.map((t) => (t as string).replace('.', '-'));
}

/** 变动表的一行;日期认不出或不足 5 格返回 null。 */
export function parseChangeRow(row: string): IndexChange | null {
  // 一格一行(开头 | 或 ||)与几格写在同一行(用 || 隔开)混用
  const cells = row.split('\n').filter((l) => l.startsWith('|')).flatMap((l) => l.replace(/^\|\|?/, '').split('||')).map((c) => c.trim());
  const d = new Date(`${(cells[0] ?? '').replace(/<.*/, '').trim()} UTC`);
  return cells.length < 5 || Number.isNaN(+d) ? null : { date: d.toISOString().slice(0, 10), added: cells[1], removed: cells[3] };
}

/**
 * 变动表:Wikipedia「Historical components of the …」,每行带生效日;常在公告后、生效前就写好。
 * 每一行都要解析出日期和至少 5 格:丢一行就会漏一次调整。
 */
async function fetchChanges(page: string, headerRows: number): Promise<IndexChange[]> {
  const rows = tableRows(await wikitext(page), 'changes', headerRows);
  const parsed = rows.map(parseChangeRow);
  const bad = rows.filter((_, i) => !parsed[i]);

  if (bad.length) throw new Error(`Wikipedia ${page} 有解析不了的行:${bad.map((r) => r.trim().slice(0, 60)).join(' / ')}`);
  if (rows.length < 100) throw new Error(`Wikipedia ${page} 行数异常(${rows.length})`);
  return parsed as IndexChange[];
}

export const fetchNdxChanges = () => fetchChanges('Historical_components_of_the_Nasdaq-100', 2);
export const fetchSpxChanges = () => fetchChanges('Historical_components_of_the_S%26P_500', 3);

/** 当前名单;addedOn = 代码 → 调入日,可能晚于今天(编辑提前改了表)。 */
export type Current = { members: string[]; addedOn: Map<string, string> };

/**
 * 标普 500 当前成分:Wikipedia「List of S&P 500 companies」的 constituents 表。
 * 编辑可能在生效前就改表,也可能晚几天才改。
 */
export async function spxCurrent(): Promise<Current> {
  const text = await wikitext('List_of_S%26P_500_companies');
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
  return {
    members: rows.map((r) => r.symbol),
    addedOn: new Map(rows.flatMap((r) => (r.added ? [[r.symbol, r.added] as const] : []))),
  };
}

/**
 * Yahoo 行业(Morningstar 式,与 Sharadar 同名;2026-12 对当前标普成分 495/503 一致)。
 * 没有行业字段返回 null;请求出错(限流、改版)照常抛出,由调用方记下原因。
 */
export async function fetchSector(symbol: string): Promise<string | null> {
  const r = await yf.quoteSummary(symbol, { modules: ['assetProfile'] });
  return r.assetProfile?.sector || null;
}
