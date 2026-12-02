import { describe, expect, it } from 'vitest'
import { buildWeeklyPrompt, DEFAULT_WEEKLY_PROMPT, PROMPT_VARIABLES } from './aiPrompt'

describe('AI 周报提示词模板', () => {
  it('替换全部内置变量', () => {
    const prompt = buildWeeklyPrompt('总结 {from} 至 {to}：\n{items}', {
      items: '- [x] 任务A (2026-11-30)',
      from: '2026-11-23',
      to: '2026-11-29',
    })
    expect(prompt).toBe('总结 2026-11-23 至 2026-11-29：\n- [x] 任务A (2026-11-30)')
  })

  it('空模板回退到默认提示词并替换变量', () => {
    const ctx = { items: '内容', from: 'a', to: 'b' }
    const expected = DEFAULT_WEEKLY_PROMPT.split('{items}').join('内容').split('{from}').join('a').split('{to}').join('b')
    expect(buildWeeklyPrompt(undefined, ctx)).toBe(expected)
    expect(buildWeeklyPrompt('   ', ctx)).toBe(expected)
  })

  it('默认模板包含全部可用变量', () => {
    for (const key of PROMPT_VARIABLES) expect(DEFAULT_WEEKLY_PROMPT).toContain(key)
  })
})
