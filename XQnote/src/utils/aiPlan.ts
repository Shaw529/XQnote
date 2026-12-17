/** AI 规划：提示词、响应解析与草稿→待办转换（纯函数，便于单测） */
import { makeTodo, type Todo } from '../types'
import { diffDays, isHm, shiftDate } from './date'

export const MAX_PLAN_TODOS = 50
export const MAX_PLAN_DAYS = 60
export const MAX_PLAN_PER_DAY = 20

export interface PlanSubtask {
  id: string
  title: string
  description: string
}

export interface PlanTask {
  id: string
  title: string
  description: string
  date: string
  time: string | null
  children: PlanSubtask[]
}

export interface PlanPromptInput {
  goal: string
  startDate: string
  deadline?: string
  maxPerDay?: number | null
  today?: string
  /** 仅在用户允许时传入：日期 -> 已有未完成待办数量（不发送标题） */
  existingCounts?: Record<string, number>
  language?: 'zh' | 'en'
}

export interface ParsePlanOptions {
  startDate: string
  endDate: string
  maxPerDay?: number | null
}

export interface ParsedPlan {
  tasks: PlanTask[]
  /** 因格式、日期范围、重复或数量上限未被采用的原始条目数 */
  dropped: number
}

export type PlanParseErrorCode = 'emptyResponse' | 'invalidJson' | 'noValidTasks'

export class PlanParseError extends Error {
  code: PlanParseErrorCode

  constructor(code: PlanParseErrorCode, message: string) {
    super(message)
    this.name = 'PlanParseError'
    this.code = code
  }
}

let draftSeq = 0
function draftId(prefix: 'p' | 'c'): string {
  draftSeq += 1
  return `${prefix}-${Date.now().toString(36)}-${draftSeq}`
}

/** 严格 YYYY-MM-DD 校验（同时拒绝 2026-02-30 这类不存在的日期） */
export function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
}

/** 计划的最后一天：有截止日期用截止日，否则从开始日顺延最多 60 天（含首尾） */
export function planEndDate(startDate: string, deadline?: string | null): string {
  if (deadline && isValidDate(deadline)) return deadline
  if (!isValidDate(startDate)) return ''
  return shiftDate(startDate, MAX_PLAN_DAYS - 1)
}

function cleanTitle(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 120) : ''
}

function cleanDescription(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, 1000) : ''
}

/** 构造发送给 AI 的规划提示词；只包含目标、日期范围与（可选的）每天数量 */
export function buildPlanPrompt(input: PlanPromptInput): string {
  const goal = input.goal.trim()
  const start = input.startDate
  const end = planEndDate(start, input.deadline)
  const days = isValidDate(start) && isValidDate(end) ? diffDays(start, end) + 1 : MAX_PLAN_DAYS
  const cap =
    input.maxPerDay && input.maxPerDay > 0
      ? input.maxPerDay
      : null
  const counts = Object.entries(input.existingCounts ?? {})
    .filter(([, n]) => Number.isFinite(n) && n > 0)
    .sort(([a], [b]) => a.localeCompare(b))
  const en = input.language === 'en'

  if (en) {
    const countLines = counts.map(([date, n]) => `- ${date}: ${n} unfinished item(s)`).join('\n')
    return [
      'You are a task planning assistant. Break the user goal into concrete, executable todos and schedule them on specific dates.',
      '',
      `Today: ${input.today ?? start}`,
      `Allowed date range: ${start} to ${end} (${days} days)`,
      cap ? `At most ${cap} planned items per day (including subtasks).` : 'No per-day count limit.',
      counts.length ? `Existing unfinished todos on these days (counts only, titles not provided):\n${countLines}\nTake this load into account and avoid overloading those days.` : '',
      '',
      'Rules:',
      '1. Return ONLY one JSON object. No markdown code fence, no explanation, no prefix or suffix.',
      '2. Schema: {"tasks":[{"title":"...","description":"...","date":"YYYY-MM-DD","time":null,"subtasks":[{"title":"...","description":"..."}]}]}',
      '3. Every task needs title and date inside the allowed range. description may be empty. time may be null or "HH:mm". subtasks may be an empty array.',
      `4. At most ${MAX_PLAN_TODOS} items in total (tasks + subtasks). Prefer the few most important tasks.`,
      '5. Titles must be short, specific, actionable, starting with a verb. description gives acceptance criteria or key points and may be empty.',
      '6. Subtasks are at most one level deep and share their parent date. Use an empty subtasks array when no split is needed.',
      '7. Schedule in a sensible order, finish before the deadline, avoid stacking too many items on one day and avoid duplicates.',
      '8. Do not invent facts the user did not mention. If details are missing, use reasonable generic steps.',
      '',
      'User goal:',
      '"""',
      goal,
      '"""',
    ]
      .filter((line, i, all) => !(line === '' && all[i - 1] === ''))
      .join('\n')
  }

  const countLines = counts.map(([date, n]) => `- ${date}：已有 ${n} 条未完成`).join('\n')
  return [
    '你是任务规划助手。请把用户的目标拆解为可执行、颗粒度适中的待办，并分配到具体日期。',
    '',
    `今天：${input.today ?? start}`,
    `计划日期范围：${start} 至 ${end}（共 ${days} 天）`,
    cap ? `计划中每天最多 ${cap} 条（含子待办）。` : '每天条数不设上限。',
    counts.length ? `以下日期已有未完成待办（仅数量，未提供标题）：\n${countLines}\n请考虑现有负担，避免这些日期排得过满。` : '',
    '',
    '规则：',
    '1. 只输出一个 JSON 对象，不要 Markdown 代码块、不要解释、不要任何前后缀。',
    '2. JSON 结构：{"tasks":[{"title":"...","description":"...","date":"YYYY-MM-DD","time":null,"subtasks":[{"title":"...","description":"..."}]}]}',
    '3. 每个任务必须有 title 和 date（必须在日期范围内）；description 可留空；time 可为 null 或 "HH:mm"；subtasks 可为空数组。',
    `4. 总条数（任务 + 子任务）不超过 ${MAX_PLAN_TODOS} 条。优先保留最关键的任务。`,
    '5. 标题简短、具体、以动词开头、可执行；description 写验收标准或要点，可留空。',
    '6. 子任务只允许一层，日期与父任务相同；不需要拆分时 subtasks 为空数组。',
    '7. 按优先级与依赖关系合理排期，截止日期前完成；避免同一天堆叠过多任务，避免重复条目。',
    '8. 不要臆造用户未提到的具体事实；信息不足时给出通用但合理的步骤。',
    '',
    '用户目标：',
    '"""',
    goal,
    '"""',
  ]
    .filter((line, i, all) => !(line === '' && all[i - 1] === ''))
    .join('\n')
}

function tryParseJson(text: string): unknown | undefined {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** 从 AI 文本中提取 JSON：兼容纯 JSON、代码块包裹与前后夹杂说明文字 */
function extractJson(text: string): unknown | undefined {
  const trimmed = text.replace(/^\uFEFF/, '').trim()
  const direct = tryParseJson(trimmed)
  if (direct !== undefined) return direct

  // 去掉一个最外层 ``` 代码块（逐块尝试）
  const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/g
  let match: RegExpExecArray | null
  while ((match = fence.exec(trimmed))) {
    const parsed = tryParseJson(match[1].trim())
    if (parsed !== undefined) return parsed
  }

  // 截取第一个 { 到最后一个 }，或第一个 [ 到最后一个 ]
  const open = trimmed.indexOf('{')
  const close = trimmed.lastIndexOf('}')
  if (open >= 0 && close > open) {
    const parsed = tryParseJson(trimmed.slice(open, close + 1))
    if (parsed !== undefined) return parsed
  }
  const arrOpen = trimmed.indexOf('[')
  const arrClose = trimmed.lastIndexOf(']')
  if (arrOpen >= 0 && arrClose > arrOpen) {
    const parsed = tryParseJson(trimmed.slice(arrOpen, arrClose + 1))
    if (parsed !== undefined) return parsed
  }
  return undefined
}

/** 解析 AI 返回的计划 JSON，并清洗为可编辑草稿 */
export function parsePlanResponse(text: string, opts: ParsePlanOptions): ParsedPlan {
  if (!text || !text.trim()) {
    throw new PlanParseError('emptyResponse', 'AI 没有返回内容')
  }
  const parsed = extractJson(text)
  if (parsed === undefined) {
    throw new PlanParseError('invalidJson', 'AI 返回的内容不是有效 JSON')
  }

  let rawTasks: unknown
  if (Array.isArray(parsed)) rawTasks = parsed
  else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { tasks?: unknown }).tasks)) {
    rawTasks = (parsed as { tasks: unknown[] }).tasks
  } else {
    throw new PlanParseError('invalidJson', 'AI 返回的 JSON 缺少 tasks 数组')
  }

  const cap = opts.maxPerDay && opts.maxPerDay > 0 ? opts.maxPerDay : Number.POSITIVE_INFINITY
  const seen = new Set<string>()
  const perDay = new Map<string, number>()
  const tasks: PlanTask[] = []
  let total = 0
  let dropped = 0

  const accept = (date: string, title: string): boolean => {
    if (total >= MAX_PLAN_TODOS) return false
    if ((perDay.get(date) ?? 0) >= cap) return false
    const key = `${date}\u0000${title.toLowerCase()}`
    if (seen.has(key)) return false
    seen.add(key)
    perDay.set(date, (perDay.get(date) ?? 0) + 1)
    total += 1
    return true
  }

  for (const item of rawTasks as unknown[]) {
    if (!item || typeof item !== 'object') {
      dropped += 1
      continue
    }
    const record = item as Record<string, unknown>
    const title = cleanTitle(record.title)
    const date = typeof record.date === 'string' ? record.date.trim() : ''
    if (!title || !isValidDate(date) || date < opts.startDate || date > opts.endDate) {
      dropped += 1
      continue
    }
    const rawChildren = Array.isArray(record.subtasks)
      ? record.subtasks
      : Array.isArray(record.children)
        ? record.children
        : []
    const accepted = accept(date, title)
    if (!accepted) {
      dropped += 1 + rawChildren.length
      continue
    }
    const time =
      typeof record.time === 'string' && isHm(record.time.trim()) ? record.time.trim() : null
    const task: PlanTask = {
      id: draftId('p'),
      title,
      description: cleanDescription(record.description),
      date,
      time,
      children: [],
    }
    for (const rawChild of rawChildren) {
      if (!rawChild || typeof rawChild !== 'object') {
        dropped += 1
        continue
      }
      const childRecord = rawChild as Record<string, unknown>
      const childTitle = cleanTitle(childRecord.title)
      if (!childTitle || !accept(date, childTitle)) {
        dropped += 1
        continue
      }
      task.children.push({
        id: draftId('c'),
        title: childTitle,
        description: cleanDescription(childRecord.description),
      })
    }
    tasks.push(task)
  }

  if (tasks.length === 0) {
    throw new PlanParseError('noValidTasks', '没有可用的计划条目')
  }
  return { tasks, dropped }
}

/** 草稿 → 待办列表（父在前、子在后，按草稿顺序生成时间戳） */
export function planTasksToTodos(tasks: PlanTask[]): Todo[] {
  const base = Date.now()
  const out: Todo[] = []
  const nextStamp = () => base + out.length
  for (const task of tasks) {
    const title = task.title.trim()
    if (!title || !isValidDate(task.date)) continue
    const parent = makeTodo({
      title,
      description: task.description.trim(),
      date: task.date,
      time: task.time && isHm(task.time) ? task.time : null,
      repeat: 'none',
      color: null,
      done: false,
      parentId: null,
      createdAt: nextStamp(),
      updatedAt: base + out.length,
    })
    out.push(parent)
    task.children.forEach((child) => {
      const childTitle = child.title.trim()
      if (!childTitle) return
      out.push(
        makeTodo({
          title: childTitle,
          description: child.description.trim(),
          date: task.date,
          time: null,
          repeat: 'none',
          color: null,
          done: false,
          parentId: parent.id,
          createdAt: nextStamp(),
          updatedAt: base + out.length,
        }),
      )
    })
  }
  return out
}
