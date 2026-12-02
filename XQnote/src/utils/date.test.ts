import { describe, expect, it } from 'vitest'
import {
  dateLabel,
  diffDays,
  isHm,
  monthGrid,
  weekdayName,
  nextDateTime,
  shiftDate,
  shiftMonth,
  todayStr,
  weekDates,
  weekRange,
} from './date'

describe('date utils', () => {
  it('todayStr 使用 UTC+8', () => {
    expect(todayStr(new Date('2026-01-01T16:30:00Z'))).toBe('2026-01-02')
    expect(todayStr(new Date('2026-01-01T15:30:00Z'))).toBe('2026-01-01')
  })

  it('shiftDate 跨月跨年', () => {
    expect(shiftDate('2026-01-31', 1)).toBe('2026-02-01')
    expect(shiftDate('2024-02-28', 1)).toBe('2024-02-29')
    expect(shiftDate('2026-01-01', -1)).toBe('2025-12-31')
  })

  it('diffDays 与 dateLabel', () => {
    expect(diffDays('2026-01-01', '2026-01-08')).toBe(7)
    expect(dateLabel('2026-01-01', '2026-01-01')).toBe('今天')
    expect(dateLabel('2026-01-02', '2026-01-01')).toBe('明天')
    expect(dateLabel('2025-12-31', '2026-01-01')).toBe('昨天')
    expect(dateLabel('2026-03-15', '2026-01-01')).toBe('3月15日')
  })

  it('weekDates 生成以 anchor 为中心的连续 7 天', () => {
    const days = weekDates('2026-03-01')
    expect(days).toHaveLength(7)
    expect(days[3]).toBe('2026-03-01')
    expect(days[0]).toBe('2026-02-26')
  })

  it('monthGrid 含前置空格与正确天数', () => {
    // 2026-10-01 是周四 → 4 个前置空格
    const cells = monthGrid('2026-10')
    expect(cells.slice(0, 4)).toEqual(Array.from({ length: 4 }, () => ({ day: 0, date: '' })))
    expect(cells.filter((c) => c.day)).toHaveLength(31)
    expect(cells.find((c) => c.day === 31)?.date).toBe('2026-10-31')
    // 2026-02-01 是周日，无前置空格
    expect(monthGrid('2026-02')[0]).toEqual({ day: 1, date: '2026-02-01' })
    expect(monthGrid('2026-02').filter((c) => c.day)).toHaveLength(28)
    // 闰年 2024-02 有 29 天
    expect(monthGrid('2024-02').filter((c) => c.day)).toHaveLength(29)
  })

  it('shiftMonth 跨年', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12')
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
  })

  it('weekRange 以周一为起点', () => {
    expect(weekRange('2026-11-27')).toEqual({ from: '2026-11-23', to: '2026-11-29' })
  })

  it('weekdayName 返回中英文星期', () => {
    // 2026-11-30 是周一
    expect(weekdayName('2026-11-30')).toBe('周一')
    expect(weekdayName('2026-11-30', 'en')).toBe('Mon')
    expect(weekdayName('2026-11-27')).toBe('周五')
    expect(weekdayName('bad')).toBe('')
  })

  it('isHm 校验 HH:mm', () => {
    expect(isHm('09:05')).toBe(true)
    expect(isHm('23:59')).toBe(true)
    expect(isHm('24:00')).toBe(false)
    expect(isHm('9:05')).toBe(false)
  })

  it('nextDateTime 实现 daily/weekly/monthly 且月末 clamp', () => {
    expect(nextDateTime('2026-01-31T09:30', 'daily')).toBe('2026-02-01T09:30')
    expect(nextDateTime('2026-01-31T09:30', 'weekly')).toBe('2026-02-07T09:30')
    expect(nextDateTime('2026-01-31T09:30', 'monthly')).toBe('2026-02-28T09:30')
    expect(nextDateTime('2024-01-31T09:30', 'monthly')).toBe('2024-02-29T09:30')
    expect(nextDateTime('2026-01-31T09:30', 'none')).toBe('2026-01-31T09:30')
  })
})
