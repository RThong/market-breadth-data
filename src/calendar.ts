/**
 * 最近一个「已收盘」的美东日历日:美东 16:30 之后算今天,之前算昨天。
 * 只用来剔掉盘中那根未收盘的 K 线;周末 / 假日不用管,那天本来就没有 K 线。
 * 16:30 留了半小时余量,Yahoo 收盘价通常几分钟内定型。
 */
export function lastClosedDate(now = new Date()): string {
  const et = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now)
    .reduce<Record<string, string>>((acc, p) => ({ ...acc, [p.type]: p.value }), {});
  const today = `${et.year}-${et.month}-${et.day}`;
  const closed = Number(et.hour) * 60 + Number(et.minute) >= 16 * 60 + 30;

  return closed ? today : new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
}
