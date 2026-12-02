/** 纯日期工具：不依赖 Vue / Tauri，便于单元测试 */

const DAY_MS = 86400000

/** UTC+8 的今天 YYYY-MM-DD */
export function todayStr(now: Date = new Date()): string {
  return new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

/** 日期加减天数，返回 YYYY-MM-DD */
export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** 两个 YYYY-MM-DD 之间相差天数（b - a） */
export function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS)
}

/** 以 anchor 为中心的连续日期条（默认前 3 后 3，共 7 天） */
export function weekDates(anchor: string, before = 3, after = 3): string[] {
  const out: string[] = []
  for (let i = -before; i <= after; i++) out.push(shiftDate(anchor, i))
  return out
}

/** 日期友好标签 */
export function dateLabel(date: string, today = todayStr()): string {
  const diff = diffDays(today, date)
  if (diff === 0) return '今天'
  if (diff === 1) return '明天'
  if (diff === -1) return '昨天'
  const [, m, d] = date.split('-')
  return `${Number(m)}月${Number(d)}日`
}

/** 月份网格：前置空格 + 当月每天，用于总览 */
export interface MonthCell {
  day: number
  date: string
}

export function monthGrid(month: string): MonthCell[] {
  const [y, m] = month.split('-').map(Number)
  const firstWeekday = new Date(Date.UTC(y, m - 1, 1)).getUTCDay()
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const cells: MonthCell[] = []
  for (let i = 0; i < firstWeekday; i++) cells.push({ day: 0, date: '' })
  for (let d = 1; d <= dim; d++) {
    cells.push({ day: d, date: `${month}-${String(d).padStart(2, '0')}` })
  }
  return cells
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + delta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

/** 本周（周一为起点）日期范围 */
export function weekRange(today = todayStr()): { from: string; to: string } {
  const d = new Date(`${today}T00:00:00Z`)
  const weekday = d.getUTCDay() || 7 // 周日=7
  const from = shiftDate(today, 1 - weekday)
  return { from, to: shiftDate(from, 6) }
}

/** 本月日期范围：月初 ~ 月末 */
export function monthRange(month: string): { from: string; to: string } {
  return { from: `${month}-01`, to: shiftDate(`${shiftMonth(month, 1)}-01`, -1) }
}

/** 星期名称：中文「周一」/ 英文「Mon」，无效日期返回空串 */
export function weekdayName(date: string, lang: 'zh' | 'en' = 'zh'): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return ''
  const day = new Date(`${date}T00:00:00Z`).getUTCDay()
  const zh = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  const en = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  return (lang === 'en' ? en : zh)[day]
}

/** HH:mm 合法性校验 */
export function isHm(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
}

/** datetime-local 'YYYY-MM-DDTHH:mm' 按重复策略计算下一次（月末 clamp） */
export function nextDateTime(value: string, repeat: string): string {
  const [date, hm] = value.split('T')
  if (!date || !hm) return value
  const [y, m, d] = date.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (repeat === 'daily') dt.setUTCDate(dt.getUTCDate() + 1)
  else if (repeat === 'weekly') dt.setUTCDate(dt.getUTCDate() + 7)
  else if (repeat === 'monthly') {
    const targetDay = d
    dt.setUTCDate(1)
    dt.setUTCMonth(dt.getUTCMonth() + 1)
    const lastDay = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate()
    dt.setUTCDate(Math.min(targetDay, lastDay))
  } else return value
  return `${dt.toISOString().slice(0, 10)}T${hm}`
}
