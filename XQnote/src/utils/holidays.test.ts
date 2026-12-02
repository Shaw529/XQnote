import { describe, expect, it } from 'vitest'
import { holidayOf } from './holidays'

describe('节假日', () => {
  it('按月日匹配常见节假日', () => {
    expect(holidayOf('2026-10-01')).toBe('国庆')
    expect(holidayOf('2025-10-01')).toBe('国庆')
    expect(holidayOf('2026-11-27')).toBeNull()
    expect(holidayOf('invalid')).toBeNull()
  })
})
