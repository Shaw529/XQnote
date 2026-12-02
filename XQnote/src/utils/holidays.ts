/** 内置中国法定节假日（示例数据，按年可扩展；不联网） */
const HOLIDAYS: Record<string, string> = {
  '01-01': '元旦',
  '02-17': '春节',
  '04-05': '清明',
  '05-01': '劳动节',
  '06-19': '端午',
  '10-01': '国庆',
}

/** 返回该日期的节日名（仅月-日匹配，跨年通用） */
export function holidayOf(date: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  return HOLIDAYS[date.slice(5)] ?? null
}
