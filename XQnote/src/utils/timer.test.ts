import { describe, expect, it } from 'vitest'
import { formatClock, repeatLabelKey, timerRemainingRatio } from './timer'

describe('timer 展示工具', () => {
  it('formatClock: 分钟秒数补零，超过 1 小时自动带小时', () => {
    expect(formatClock(0)).toBe('00:00')
    expect(formatClock(59)).toBe('00:59')
    expect(formatClock(60)).toBe('01:00')
    expect(formatClock(25 * 60)).toBe('25:00')
    expect(formatClock(3659)).toBe('01:00:59')
    expect(formatClock(3661, true)).toBe('01:01:01')
    expect(formatClock(-5)).toBe('00:00')
    expect(formatClock(Number.NaN)).toBe('00:00')
  })

  it('timerRemainingRatio: 剩余比例夹在 0..1，非法输入归零', () => {
    expect(timerRemainingRatio(1500, 1500)).toBe(1)
    expect(timerRemainingRatio(750, 1500)).toBe(0.5)
    expect(timerRemainingRatio(0, 1500)).toBe(0)
    expect(timerRemainingRatio(-10, 1500)).toBe(0)
    expect(timerRemainingRatio(2000, 1500)).toBe(1)
    expect(timerRemainingRatio(10, 0)).toBe(0)
  })

  it('repeatLabelKey 映射到对应文案键', () => {
    expect(repeatLabelKey('daily')).toBe('repeatDaily')
    expect(repeatLabelKey('weekly')).toBe('repeatWeekly')
    expect(repeatLabelKey('monthly')).toBe('repeatMonthly')
    expect(repeatLabelKey('none')).toBe('repeatNone')
    expect(repeatLabelKey('other')).toBe('repeatNone')
  })
})
