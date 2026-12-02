import type { Todo } from '../types'
import { makeTodo } from '../types'
import { isHm } from './date'

export interface ParsedLine {
  title: string
  done: boolean
  date: string | null
  time: string | null
}

const DATE_RE = /\((\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}))?\)\s*$/

/**
 * 解析剪贴板文本（Markdown 清单 / CSV / 纯文本），用于导入预览与编辑。
 * 支持：
 *   - [ ] 标题 (2026-01-01 09:30)
 *   - [x] 已完成
 *   - 纯文本行
 * CSV 形如 "标题,日期,完成" 也会被识别。
 */
export function parseTodoText(text: string): ParsedLine[] {
  const out: ParsedLine[] = []
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim()
    if (!line || line.startsWith('#')) continue

    let done = false
    const box = line.match(/^-\s*\[([ xX])\]\s*(.*)$/)
    if (box) {
      done = box[1].toLowerCase() === 'x'
      line = box[2]
    } else if (line.startsWith('- ')) {
      line = line.slice(2).trim()
    }

    let time: string | null = null
    let csvDate: string | null = null
    const m = line.match(DATE_RE)
    if (m) {
      line = line.slice(0, m.index).trim()
      if (m[2] && isHm(m[2].padStart(5, '0'))) time = m[2].padStart(5, '0')
    } else {
      const csv = line.split(',').map((s) => s.trim().replace(/^"|"$/g, ''))
      if (csv.length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(csv[1])) {
        line = csv[0]
        csvDate = csv[1]
        time = /^([01]\d|2[0-3]):[0-5]\d$/.test(csv[2]) ? csv[2] : null
      }
    }

    if (!line) continue
    out.push({ title: line, done, date: m ? m[1] : csvDate, time })
  }
  return out
}

/** 把预览行转成可保存的 Todo（调用方决定目标日期时传 fallbackDate） */
export function parsedToTodo(line: ParsedLine, fallbackDate: string | null = null): Todo {
  return makeTodo({
    title: line.title,
    done: line.done,
    date: line.date ?? fallbackDate,
    time: line.time,
  })
}

/** 导出预览用的单行文本 */
export function formatTodoLine(todo: Todo): string {
  const suffix = todo.date ? ` (${todo.date}${todo.time ? ` ${todo.time}` : ''})` : ''
  return `- [${todo.done ? 'x' : ' '}] ${todo.title}${suffix}`
}
