import type { BreadthRow } from './breadth';

const COLUMNS = [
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
] as const satisfies readonly (readonly [string, keyof BreadthRow])[];

export function formatRows(rows: BreadthRow[]): string {
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  return `${COLUMNS.map(([h]) => h).join(',')}\n${sorted.map((r) => COLUMNS.map(([, k]) => r[k]).join(',')).join('\n')}\n`;
}

export function parseRows(csv: string): BreadthRow[] {
  const [head, ...lines] = csv.trim().split('\n');

  if (head !== COLUMNS.map(([h]) => h).join(',')) throw new Error(`CSV 表头不符: ${head}`);

  return lines.map((line) => {
    const cells = line.split(',');
    return Object.fromEntries(COLUMNS.map(([, k], i) => [k, k === 'date' ? cells[i] : Number(cells[i])])) as BreadthRow;
  });
}

/** 用新算的行覆盖同日旧行,其余保留;新行缺价比旧行多时不覆盖,免得一次拉取不全把好数据换掉。 */
export function mergeRows(old: BreadthRow[], fresh: BreadthRow[]): BreadthRow[] {
  const byDate = new Map(old.map((r) => [r.date, r]));
  const notWorse = (r: BreadthRow) => r.missing <= (byDate.get(r.date)?.missing ?? Infinity);

  fresh.filter(notWorse).forEach((r) => byDate.set(r.date, r));

  return [...byDate.values()];
}
