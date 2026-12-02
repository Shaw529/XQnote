import type { Repeat, Todo } from '../types'
import { makeTodo, REPEATS } from '../types'
import { isHm } from './date'

export type ImportFormat = 'md' | 'csv' | 'html' | 'txt' | 'plain'

export interface ParsedLine {
  title: string
  done: boolean
  date: string | null
  time: string | null
  /** 以下字段为导出文件回读时使用，纯文本/旧剪贴板内容可缺省 */
  description?: string
  repeat?: Repeat
  color?: string | null
  /** CSV 中的原始 id，用于本批次内重建父子关系 */
  sourceKey?: string
  /** CSV 中的 parentId */
  parentKey?: string
  /** 来源明确标记为「收集箱」（无日期），不受导入回退日期影响 */
  inbox?: boolean
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
const COLOR_RE = /^#[0-9a-fA-F]{3,8}$/

/** 兼容全角/半角括号的 Markdown 行尾日期：标题（2026-01-01 09:30） */
const MD_DATE_RE = /\s*[（(]\s*(\d{4}-\d{2}-\d{2})(?:\s+([0-2]?\d:[0-5]\d))?\s*[）)]\s*$/
const MD_INBOX_RE = /\s*[（(]\s*(?:收集箱|inbox)(?:\s+([0-2]?\d:[0-5]\d))?\s*[）)]\s*$/i
/** TXT 导出：标题 YYYY-MM-DD [HH:mm] / 标题 收集箱 [HH:mm] */
const TXT_DATE_RE = /^(.*?)\s+(\d{4}-\d{2}-\d{2})(?:\s+([0-2]?\d:[0-5]\d))?\s*$/
const TXT_INBOX_RE = /^(.*?)\s+(?:收集箱|inbox)(?:\s+([0-2]?\d:[0-5]\d))?\s*$/i

function normDate(value: string): string | null {
  return DATE_ONLY_RE.test(value.trim()) ? value.trim() : null
}

function normTime(value: string | undefined | null): string | null {
  if (!value) return null
  const m = value.trim().match(/^(\d{1,2}):([0-5]\d)$/)
  if (!m) return null
  const hm = `${m[1].padStart(2, '0')}:${m[2]}`
  return isHm(hm) ? hm : null
}

function normRepeat(value: string | undefined | null): Repeat | undefined {
  const v = (value ?? '').trim().toLowerCase()
  return (REPEATS as string[]).includes(v) ? (v as Repeat) : undefined
}

function normColor(value: string | undefined | null): string | null | undefined {
  const v = (value ?? '').trim()
  if (!v) return undefined
  return COLOR_RE.test(v) ? v : undefined
}

function isDone(value: string | undefined | null): boolean {
  const v = (value ?? '').trim().toLowerCase()
  return v === 'true' || v === '1' || v === 'x' || v === 'yes' || v === '已完成' || v === '完成'
}

/** HTML 导出状态列：避免「未完成」被「完成」子串误判 */
function htmlDone(status: string): boolean {
  const v = status.trim()
  if (/未完成|undone|false/i.test(v)) return false
  return /已完成|完成|done|true|1/i.test(v)
}

/** 按扩展名 + 内容特征识别导出格式 */
export function detectFormat(text: string, filename = ''): ImportFormat {
  const name = filename.toLowerCase()
  if (name.endsWith('.csv')) return 'csv'
  if (name.endsWith('.md') || name.endsWith('.markdown')) return 'md'
  if (name.endsWith('.html') || name.endsWith('.htm')) return 'html'
  if (name.endsWith('.txt')) return 'txt'

  const head = text.replace(/^\uFEFF/, '').trimStart()
  if (!head) return 'plain'
  if (/^<!doctype html/i.test(head) || /<html[\s>]/i.test(head) || /<table[\s>]/i.test(head)) return 'html'

  const firstLine = head.split(/\r?\n/).find((l) => l.trim()) ?? ''
  if (/^"?id"?\s*,\s*"?title"?\s*,/i.test(firstLine)) return 'csv'
  if (/^#\s*XQnote/i.test(head) || /^[-*]\s*\[[ xX]\]/m.test(head)) return 'md'
  if (/^\[[ xX]\]\s+/m.test(head)) return 'txt'
  if (head.split(/\r?\n/).some((l) => /^[^,\n]+,\s*\d{4}-\d{2}-\d{2}(,|$)/.test(l))) return 'csv'
  return 'plain'
}

/**
 * 解析导入文本（Markdown / CSV / HTML / TXT / 纯文本），用于预览与编辑。
 * 会自动识别本应用四种导出格式，也兼容旧的剪贴板清单。
 */
export function parseTodoText(text: string, filename = ''): ParsedLine[] {
  switch (detectFormat(text, filename)) {
    case 'csv':
      return parseCsv(text)
    case 'html':
      return parseHtml(text)
    case 'txt':
      return parseTxt(text)
    case 'md':
      return parseMarkdown(text)
    default:
      return parsePlain(text)
  }
}

/** 文件导入：附带原始文件名，便于格式识别 */
export function parseTodoFile(filename: string, text: string): { format: ImportFormat; items: ParsedLine[] } {
  return { format: detectFormat(text, filename), items: parseTodoText(text, filename) }
}

/** 去掉标题尾部的完成标记（√ ✓ ✔ ✅️ 等），这些标记与 [x] 重复 */
const TRAILING_MARK_RE = /[\s√✓✔✅️\uFE0F]+$/u

function cleanTitle(value: string): string {
  return value.replace(TRAILING_MARK_RE, '').trim()
}

/** `## 2026-11-14` 这种「日期分组标题」抽出的日期 */
const DATE_HEADING_RE = /^#{1,6}\s+(\d{4}-\d{2}-\d{2})(?=\s|$)/

function parseMarkdown(text: string): ParsedLine[] {
  const out: ParsedLine[] = []
  let last: ParsedLine | null = null
  let lastTopKey: string | null = null
  let currentDate: string | null = null

  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const trimmed = raw.trim()
    if (!trimmed) continue

    // 标题：日期分组标题 `## 2026-11-14` 设置当前日期；其它标题仅跳过
    if (/^#{1,6}\s/.test(trimmed)) {
      const hd = trimmed.match(DATE_HEADING_RE)
      currentDate = hd ? normDate(hd[1]) : null
      last = null
      continue
    }

    const indent = (raw.match(/^[\t ]*/)?.[0] ?? '').replace(/\t/g, '    ').length

    // checkbox 优先于描述，避免把嵌套 `  - [x] ...` 误吞成描述
    const box = trimmed.match(/^[-*]\s*\[([ xX])\]\s*(.*)$/)
    if (box) {
      let title = cleanTitle(box[2].trim())
      const done = box[1].toLowerCase() === 'x'
      let date = currentDate
      let time: string | null = null
      let inbox = false
      const dm = title.match(MD_DATE_RE)
      if (dm) {
        title = cleanTitle(title.slice(0, dm.index).trim())
        date = normDate(dm[1])
        time = normTime(dm[2])
      } else {
        const im = title.match(MD_INBOX_RE)
        if (im) {
          title = cleanTitle(title.slice(0, im.index).trim())
          inbox = true
          time = normTime(im[1])
          date = null
        }
      }
      if (!title) { last = null; continue } // 空 checkbox 不产生待办
      const item: ParsedLine = { title, done, date, time }
      if (inbox) item.inbox = true
      const sourceKey = `md-${out.length}`
      item.sourceKey = sourceKey
      if (indent >= 2 && lastTopKey) item.parentKey = lastTopKey
      out.push(item)
      last = item
      if (indent < 2) lastTopKey = sourceKey
      continue
    }

    // 缩进且非 checkbox 的子项 → 描述（导出文件里的 `  - 描述`）
    if (indent >= 2 && last) {
      const value = trimmed.replace(/^[-*]\s+/, '').trim()
      if (value) last.description = last.description ? `${last.description}\n${value}` : value
      continue
    }

    // 普通无序列表 / 纯文本行
    let title = trimmed
    if (title.startsWith('- ') || title.startsWith('* ')) title = title.slice(2).trim()
    title = cleanTitle(title)
    let date = currentDate
    let time: string | null = null
    let inbox = false
    const dm = title.match(MD_DATE_RE)
    if (dm) {
      title = cleanTitle(title.slice(0, dm.index).trim())
      date = normDate(dm[1])
      time = normTime(dm[2])
    } else {
      const im = title.match(MD_INBOX_RE)
      if (im) {
        title = cleanTitle(title.slice(0, im.index).trim())
        inbox = true
        time = normTime(im[1])
        date = null
      }
    }
    if (!title) continue
    const item: ParsedLine = { title, done: false, date, time }
    if (inbox) item.inbox = true
    const sourceKey = `md-${out.length}`
    item.sourceKey = sourceKey
    if (indent >= 2 && lastTopKey) item.parentKey = lastTopKey
    out.push(item)
    last = item
    if (indent < 2) lastTopKey = sourceKey
  }
  return out
}

function parseTxt(text: string): ParsedLine[] {
  const out: ParsedLine[] = []
  let last: ParsedLine | null = null

  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!raw.trim()) continue
    if (raw.startsWith('XQnote')) continue

    // 4 空格缩进为描述
    const desc = raw.match(/^(?:\t|\s{4,})(.+)$/)
    if (desc && last) {
      const value = desc[1].trim()
      if (value) last.description = last.description ? `${last.description}\n${value}` : value
      continue
    }

    const box = raw.trim().match(/^\[([ xX])\]\s+(.*)$/)
    if (!box) continue

    const done = box[1].toLowerCase() === 'x'
    let title = box[2].trim()
    let date: string | null = null
    let time: string | null = null
    let inbox = false

    const dm = title.match(TXT_DATE_RE)
    if (dm) {
      title = dm[1].trim()
      date = normDate(dm[2])
      time = normTime(dm[3])
    } else {
      const im = title.match(TXT_INBOX_RE)
      if (im) {
        title = im[1].trim()
        inbox = true
        time = normTime(im[2])
      }
    }

    if (!title) continue
    last = { title, done, date, time }
    if (inbox) last.inbox = true
    out.push(last)
  }
  return out
}

function parsePlain(text: string): ParsedLine[] {
  const out: ParsedLine[] = []
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    let done = false
    let line = trimmed
    const box = line.match(/^[-*]\s*\[([ xX])\]\s*(.*)$/)
    if (box) {
      done = box[1].toLowerCase() === 'x'
      line = box[2]
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      line = line.slice(2).trim()
    }

    let date: string | null = null
    let time: string | null = null
    let inbox = false
    const dm = line.match(MD_DATE_RE)
    if (dm) {
      line = line.slice(0, dm.index).trim()
      date = normDate(dm[1])
      time = normTime(dm[2])
    } else {
      const im = line.match(MD_INBOX_RE)
      if (im) {
        line = line.slice(0, im.index).trim()
        inbox = true
        time = normTime(im[1])
      }
    }

    if (!line) continue
    const item: ParsedLine = { title: line, done, date, time }
    if (inbox) item.inbox = true
    out.push(item)
  }
  return out
}

/** RFC4180 CSV 分词：支持引号、逗号、换行与 "" 转义 */
function csvRecords(text: string): string[][] {
  const body = text.replace(/^\uFEFF/, '')
  const records: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false

  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (quoted) {
      if (c === '"') {
        if (body[i + 1] === '"') {
          field += '"'
          i++
        } else {
          quoted = false
        }
      } else {
        field += c
      }
      continue
    }
    if (c === '"' && field === '') {
      quoted = true
    } else if (c === ',') {
      row.push(field)
      field = ''
    } else if (c === '\n') {
      row.push(field)
      records.push(row)
      row = []
      field = ''
    } else if (c !== '\r') {
      field += c
    }
  }
  if (field !== '' || row.length) {
    row.push(field)
    records.push(row)
  }
  return records.filter((r) => r.some((v) => v.trim() !== ''))
}

function parseCsv(text: string): ParsedLine[] {
  const records = csvRecords(text)
  if (!records.length) return []

  const header = records[0].map((h) => h.trim().toLowerCase())
  const col = (name: string) => header.indexOf(name)
  const hasHeader = col('title') >= 0 && header.length >= 3
  const out: ParsedLine[] = []

  if (hasHeader) {
    const idx = {
      title: col('title'),
      description: col('description'),
      date: col('date'),
      time: col('time'),
      repeat: col('repeat'),
      color: col('color'),
      done: col('done'),
      id: col('id'),
      parent: col('parentid'),
    }
    for (const rec of records.slice(1)) {
      const cell = (i: number) => (i >= 0 ? (rec[i] ?? '').trim() : '')
      const title = cell(idx.title)
      if (!title) continue
      const date = normDate(cell(idx.date))
      const time = normTime(cell(idx.time))
      const item: ParsedLine = { title, done: isDone(cell(idx.done)), date, time }
      if (date === null && /收集箱|inbox/i.test(cell(idx.date))) item.inbox = true
      const description = cell(idx.description)
      if (description) item.description = description
      const repeat = normRepeat(cell(idx.repeat))
      if (repeat && repeat !== 'none') item.repeat = repeat
      const color = normColor(cell(idx.color))
      if (color) item.color = color
      if (cell(idx.id)) item.sourceKey = cell(idx.id)
      if (cell(idx.parent)) item.parentKey = cell(idx.parent)
      out.push(item)
    }
    return out
  }

  // 兼容旧的三列 CSV：标题,日期,时间；其余按纯文本处理
  for (const rec of records) {
    const title = (rec[0] ?? '').trim()
    if (!title) continue
    if (rec.length >= 3 && normDate(rec[1])) {
      out.push({ title, done: false, date: normDate(rec[1]), time: normTime(rec[2]) })
    } else {
      out.push({ title: rec.join(',').trim(), done: false, date: null, time: null })
    }
  }
  return out
}

function decodeHtml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

function stripTags(value: string): string {
  return decodeHtml(value.replace(/<[^>]*>/g, '')).trim()
}

function parseHtml(text: string): ParsedLine[] {
  const rows: string[][] = []
  let headers: string[] | null = null

  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(text, 'text/html')
    const trs = Array.from(doc.querySelectorAll('tr'))
    for (const tr of trs) {
      const cells = Array.from(tr.querySelectorAll('th,td')).map((c) => (c.textContent ?? '').trim())
      if (!cells.length) continue
      if (!headers && tr.querySelector('th')) {
        headers = cells
        continue
      }
      rows.push(cells)
    }
  } else {
    // 无 DOMParser 时的轻量回退
    const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi
    let tr: RegExpExecArray | null
    while ((tr = trRe.exec(text))) {
      const cells: string[] = []
      const tdRe = /<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi
      let td: RegExpExecArray | null
      while ((td = tdRe.exec(tr[1]))) cells.push(stripTags(td[1]))
      if (cells.length) rows.push(cells)
    }
  }

  const normalized = headers?.map((h) => h.trim().toLowerCase()) ?? null
  const find = (name: string, fallback: number) => {
    const i = normalized ? normalized.findIndex((h) => h.includes(name)) : -1
    return i >= 0 ? i : fallback
  }
  const idx = {
    status: find('状态', 0),
    title: find('标题', 1),
    date: find('日期', 2),
    time: find('时间', 3),
    description: find('描述', 4),
  }

  const out: ParsedLine[] = []
  for (const rec of rows) {
    const cell = (i: number) => (rec[i] ?? '').trim()
    const title = cell(idx.title)
    if (!title) continue
    const rawDate = cell(idx.date)
    const date = normDate(rawDate)
    const item: ParsedLine = {
      title,
      done: htmlDone(cell(idx.status)),
      date,
      time: normTime(cell(idx.time)),
    }
    if (date === null && /收集箱|inbox/i.test(rawDate)) item.inbox = true
    const description = cell(idx.description)
    if (description) item.description = description
    out.push(item)
  }
  return out
}

/** 把预览行转成可保存的 Todo（调用方决定目标日期时传 fallbackDate） */
export function parsedToTodo(line: ParsedLine, fallbackDate: string | null = null): Todo {
  return makeTodo({
    title: line.title,
    description: line.description ?? '',
    done: line.done,
    date: line.inbox ? null : (line.date ?? fallbackDate),
    time: line.time,
    repeat: line.repeat ?? 'none',
    color: line.color ?? null,
  })
}

/** 导出预览用的单行文本 */
export function formatTodoLine(todo: Todo): string {
  const suffix = todo.date ? ` (${todo.date}${todo.time ? ` ${todo.time}` : ''})` : ''
  return `- [${todo.done ? 'x' : ' '}] ${todo.title}${suffix}`
}
