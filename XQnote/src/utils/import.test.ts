import { describe, expect, it } from 'vitest'
import { detectFormat, formatTodoLine, parseTodoText, parsedToTodo } from './import'

describe('剪贴板导入解析', () => {
  it('解析 Markdown 清单（含日期、时间、完成状态）', () => {
    const lines = parseTodoText('# 标题\n- [ ] 写方案 (2026-01-01 09:30)\n- [x] 已办 (2025-12-31)')
    expect(lines).toEqual([
      { title: '写方案', done: false, date: '2026-01-01', time: '09:30', sourceKey: 'md-0' },
      { title: '已办', done: true, date: '2025-12-31', time: null, sourceKey: 'md-1' },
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

describe('导出格式回读', () => {
  it('识别四种导出格式', () => {
    expect(detectFormat('# XQnote 待办导出\n- [ ] A（2026-01-01）')).toBe('md')
    expect(detectFormat('\uFEFFid,title,description,date,time\n')).toBe('csv')
    expect(detectFormat('<!doctype html><html><body><table></table></body></html>')).toBe('html')
    expect(detectFormat('XQnote 待办导出\n\n[ ] A 2026-01-01')).toBe('txt')
    expect(detectFormat('随手记')).toBe('plain')
    expect(detectFormat('', 'x.csv')).toBe('csv')
  })

  it('Markdown 导出：全角括号、收集箱、描述与完成态', () => {
    const text = [
      '# XQnote 待办导出',
      '',
      '- [x] 写方案（2026-01-01 09:30）',
      '  - 第一行描述',
      '  - 第二行描述',
      '- [ ] 收集想法（收集箱 ）',
    ].join('\n')
    expect(parseTodoText(text)).toEqual([
      { title: '写方案', done: true, date: '2026-01-01', time: '09:30', description: '第一行描述\n第二行描述', sourceKey: 'md-0' },
      { title: '收集想法', done: false, date: null, time: null, inbox: true, sourceKey: 'md-1' },
    ])
  })

  it('CSV 导出：BOM、引号、换行、全字段与父子关系', () => {
    const text = [
      '\uFEFFid,title,description,date,time,repeat,color,done,parentId,createdAt,updatedAt',
      '"a","标题,含""逗号""","多行\n描述","2026-01-01","09:30","weekly","#4f8cff","true","","1","2"',
      '"b","子任务","","","","none","","false","a","1","2"',
    ].join('\n')
    expect(parseTodoText(text)).toEqual([
      {
        title: '标题,含"逗号"',
        done: true,
        date: '2026-01-01',
        time: '09:30',
        description: '多行\n描述',
        repeat: 'weekly',
        color: '#4f8cff',
        sourceKey: 'a',
      },
      { title: '子任务', done: false, date: null, time: null, sourceKey: 'b', parentKey: 'a' },
    ])
  })

  it('HTML 导出：表格、实体与收集箱', () => {
    const text = [
      '<!doctype html><html><head><meta charset="utf-8"></head><body>',
      '<table border="1"><thead><tr><th>状态</th><th>标题</th><th>日期</th><th>时间</th><th>描述</th></tr></thead><tbody>',
      '<tr><td>已完成</td><td>A &amp; B</td><td>2026-01-01</td><td>09:30</td><td>说明</td></tr>',
      '<tr><td>未完成</td><td>收件</td><td>收集箱</td><td></td><td></td></tr>',
      '</tbody></table></body></html>',
    ].join('\n')
    expect(parseTodoText(text)).toEqual([
      { title: 'A & B', done: true, date: '2026-01-01', time: '09:30', description: '说明' },
      { title: '收件', done: false, date: null, time: null, inbox: true },
    ])
  })

  it('TXT 导出：无括号日期与缩进描述', () => {
    const text = [
      'XQnote 待办导出',
      '',
      '[x] 写方案 2026-01-01 09:30',
      '    第一行描述',
      '[ ] 收集想法 收集箱',
    ].join('\n')
    expect(parseTodoText(text)).toEqual([
      { title: '写方案', done: true, date: '2026-01-01', time: '09:30', description: '第一行描述' },
      { title: '收集想法', done: false, date: null, time: null, inbox: true },
    ])
  })

  it('收集箱条目不使用回退日期', () => {
    const [line] = parseTodoText('- [ ] 想法（收集箱）')
    expect(parsedToTodo(line, '2026-12-02').date).toBeNull()
  })

  it('Markdown 日期分组标题按日期导入 + 嵌套子任务 + 清理标记 + 空项', () => {
    const text = [
      '## 2026-11-14',
      '- [x] 任务一 √',
      '  - [x] 子任务 ✅️',
      '- [ ] ', // 空 checkbox 跳过
      '- [x] 任务二（2026-12-31 09:00）✔', // 内联日期覆盖分组
      '## 2026-11-16',
      '- [ ] 任务三',
      '# 普通标题', // 非日期标题重置分组
      '- [ ] 任务四',
    ].join('\n')
    const items = parseTodoText(text)
    expect(items.map((i) => i.title)).toEqual(['任务一', '子任务', '任务二', '任务三', '任务四'])
    expect(items.map((i) => i.date)).toEqual(['2026-11-14', '2026-11-14', '2026-12-31', '2026-11-16', null])
    const [first, child] = items
    expect(child.parentKey).toBe(first.sourceKey)
    expect(items[2].time).toBe('09:00')
  })
})
