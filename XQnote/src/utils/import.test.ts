import { describe, expect, it } from 'vitest'
import { formatTodoLine, parseTodoText, parsedToTodo } from './import'

describe('剪贴板导入解析', () => {
  it('解析 Markdown 清单（含日期、时间、完成状态）', () => {
    const lines = parseTodoText('# 标题\n- [ ] 写方案 (2026-01-01 09:30)\n- [x] 已办 (2025-12-31)')
    expect(lines).toEqual([
      { title: '写方案', done: false, date: '2026-01-01', time: '09:30' },
      { title: '已办', done: true, date: '2025-12-31', time: null },
    ])
  })

  it('解析纯文本与 CSV，忽略空行', () => {
    const lines = parseTodoText('\n随手记\n买菜,2026-02-01,18:00\n')
    expect(lines).toEqual([
      { title: '随手记', done: false, date: null, time: null },
      { title: '买菜', done: false, date: '2026-02-01', time: '18:00' },
    ])
  })

  it('解析后转换为 Todo，缺省日期可回退', () => {
    const [line] = parseTodoText('- 临时想法')
    const todo = parsedToTodo(line, '2026-11-27')
    expect(todo.title).toBe('临时想法')
    expect(todo.date).toBe('2026-11-27')
    expect(todo.done).toBe(false)
    expect(todo.repeat).toBe('none')
  })

  it('formatTodoLine 可往返解析', () => {
    const [line] = parseTodoText('- [x] 复盘 (2026-01-01 20:00)')
    const todo = parsedToTodo(line)
    expect(formatTodoLine(todo)).toBe('- [x] 复盘 (2026-01-01 20:00)')
  })
})
