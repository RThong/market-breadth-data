import type { BreadthRow } from './breadth';

type Column = readonly [string, keyof BreadthRow];

const BASE: readonly Column[] = [
  ['date', 'date'],
  ['members', 'members'],
  ['missing', 'missing'],
  ['above_50dma', 'above50'],
  ['above_200dma', 'above200'],
  ['pct_above_50dma', 'pctAbove50'],
  ['pct_above_200dma', 'pctAbove200'],
  ['new_high_52w', 'newHigh52w'],
  ['new_low_52w', 'newLow52w'],
  ['advancers', 'advancers'],
  ['decliners', 'decliners'],
  ['unchanged', 'unchanged'],
  ['up_volume', 'upVolume'],
  ['down_volume', 'downVolume'],
];
// 按行业拆分的文件在 date 后多一列 sector,其余列与全指数文件相同
const WITH_SECTOR: readonly Column[] = [BASE[0], ['sector', 'sector'], ...BASE.slice(1)];

const columnsOf = (rows: BreadthRow[]) => (rows.some((r) => r.sector !== undefined) ? WITH_SECTOR : BASE);
const header = (cols: readonly Column[]) => cols.map(([h]) => h).join(',');
const sorted = (rows: BreadthRow[]) => [...rows].sort((a, b) => a.date.localeCompare(b.date) || (a.sector ?? '').localeCompare(b.sector ?? ''));
const keyOf = (r: BreadthRow) => `${r.date}|${r.sector ?? ''}`;

export function formatRows(rows: BreadthRow[]): string {
  const cols = columnsOf(rows);
  return `${header(cols)}\n${sorted(rows).map((r) => cols.map(([, k]) => r[k]).join(',')).join('\n')}\n`;
}

/** JSON 数组,一行一条记录:每天的 git diff 只多几行,不会整个文件重写。 */
export const jsonLines = (records: object[]) => `[\n${records.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`;

/** 与 CSV 同列名的对象数组。 */
export function formatJson(rows: BreadthRow[]): string {
  const cols = columnsOf(rows);
  return jsonLines(sorted(rows).map((r) => Object.fromEntries(cols.map(([h, k]) => [h, r[k]]))));
}

/** CSV 是读写的真值源,JSON 每次从同一批行生成,两者不会不一致。 */
export async function writeRows(name: string, rows: BreadthRow[]): Promise<void> {
  await Bun.write(`data/${name}.csv`, formatRows(rows));
  await Bun.write(`data/${name}.json`, formatJson(rows));
}

/** 读已发布的宽度文件;还没有(比如行业文件尚未回填)时返回空。 */
export async function loadRows(name: string): Promise<BreadthRow[]> {
  const file = Bun.file(`data/${name}.csv`);
  return (await file.exists()) ? parseRows(await file.text()) : [];
}

export function parseRows(csv: string): BreadthRow[] {
  const [head, ...lines] = csv.trim().split('\n');
  const cols = [BASE, WITH_SECTOR].find((c) => header(c) === head);

  if (!cols) throw new Error(`CSV 表头不符: ${head}`);

  return lines.map((line) => {
    const cells = line.split(',');
    return Object.fromEntries(cols.map(([, k], i) => [k, k === 'date' || k === 'sector' ? cells[i] : Number(cells[i])])) as BreadthRow;
  });
}

/** 用新算的行覆盖同日(同行业)旧行,其余保留;新行缺价比旧行多时不覆盖,免得一次拉取不全把好数据换掉。 */
export function mergeRows(old: BreadthRow[], fresh: BreadthRow[]): BreadthRow[] {
  const byKey = new Map(old.map((r) => [keyOf(r), r]));
  const notWorse = (r: BreadthRow) => r.missing <= (byKey.get(keyOf(r))?.missing ?? Infinity);

  fresh.filter(notWorse).forEach((r) => byKey.set(keyOf(r), r));

  return [...byKey.values()];
}
