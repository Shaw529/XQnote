import { describe, expect, it } from 'vitest'
import {
  MAX_PLAN_TODOS,
  PlanParseError,
  buildPlanPrompt,
  isValidDate,
  parsePlanResponse,
  planEndDate,
  planTasksToTodos,
} from './aiPlan'

describe('aiPlan', () => {
  it('严格校验日期与计划结束日期', () => {
    expect(isValidDate('2026-12-15')).toBe(true)
    expect(isValidDate('2028-02-29')).toBe(true)
    expect(isValidDate('2026-02-30')).toBe(false)
    expect(isValidDate('2026-1-5')).toBe(false)
    expect(isValidDate('')).toBe(false)

    expect(planEndDate('2026-12-01')).toBe('2027-01-29') // 含首尾最多 60 天
    expect(planEndDate('2026-12-01', '2026-12-10')).toBe('2026-12-10')
  })

  it('构造中文规划提示词，包含范围、每日上限和已有数量', () => {
    const prompt = buildPlanPrompt({
      goal: '两周内完成毕业设计初稿',
      startDate: '2026-12-01',
      deadline: '2026-12-14',
      maxPerDay: 3,
      today: '2026-12-01',
      existingCounts: { '2026-12-02': 2, '2026-12-30': 0 },
      language: 'zh',
    })
    expect(prompt).toContain('两周内完成毕业设计初稿')
    expect(prompt).toContain('2026-12-01 至 2026-12-14（共 14 天）')
    expect(prompt).toContain('每天最多 3 条')
    expect(prompt).toContain('2026-12-02：已有 2 条未完成')
    expect(prompt).not.toContain('2026-12-30')
    expect(prompt).toContain(`不超过 ${MAX_PLAN_TODOS} 条`)
    expect(prompt).toContain('只输出一个 JSON 对象')
  })

  it('构造英文提示词，每日上限为空时不设上限', () => {
    const prompt = buildPlanPrompt({
      goal: 'Launch a personal website',
      startDate: '2026-12-01',
      maxPerDay: null,
      language: 'en',
    })
    expect(prompt).toContain('Launch a personal website')
    expect(prompt).toContain('2026-12-01 to 2027-01-29 (60 days)')
    expect(prompt).toContain('No per-day count limit.')
    expect(prompt).toContain('Return ONLY one JSON object')
  })

  it('解析代码块包裹的 JSON，清洗非法时间并让子项继承父日期', () => {
    const reply = [
      '这是计划：',
      '```json',
      JSON.stringify({
        tasks: [
          {
            title: '  写  开题报告  ',
            description: ' 完成初稿 ',
            date: '2026-12-02',
            time: '25:00',
            subtasks: [{ title: '列大纲', description: '三级标题' }],
          },
          { title: '调研文献', date: '2026-12-03', time: '09:30' },
        ],
      }),
      '```',
    ].join('\n')
    const result = parsePlanResponse(reply, { startDate: '2026-12-01', endDate: '2026-12-10' })
    expect(result.dropped).toBe(0)
    expect(result.tasks).toHaveLength(2)
    expect(result.tasks[0].title).toBe('写 开题报告')
    expect(result.tasks[0].time).toBeNull()
    expect(result.tasks[0].children).toHaveLength(1)
    expect(result.tasks[0].children[0].title).toBe('列大纲')
    expect(result.tasks[1].time).toBe('09:30')
  })

  it('接受裸数组并丢弃超范围、无效与重复条目', () => {
    const reply = JSON.stringify([
      { title: '写周报', date: '2026-12-02' },
      { title: '写周报', date: '2026-12-02' }, // 同日重名
      { title: '写周报', date: '2026-12-03' }, // 不同日期，允许
      { title: '无效日期', date: '2026-02-30' },
      { title: '超出范围', date: '2026-12-20' },
      { title: '', date: '2026-12-02' },
      { title: '复盘', date: '2026-12-10', subtasks: [{ title: '  ' }, { title: '整理结论' }] },
    ])
    const result = parsePlanResponse(reply, { startDate: '2026-12-01', endDate: '2026-12-10' })
    expect(result.tasks.map((t) => t.title)).toEqual(['写周报', '写周报', '复盘'])
    expect(result.tasks[2].children.map((c) => c.title)).toEqual(['整理结论'])
    expect(result.dropped).toBe(5)
  })

  it('按每日上限限制计划条目数（含子项）并截断总量', () => {
    const reply = JSON.stringify({
      tasks: [
        { title: '父任务', date: '2026-12-02', subtasks: [{ title: '子任务' }] },
        { title: '超出上限', date: '2026-12-02' },
      ],
    })
    const capped = parsePlanResponse(reply, {
      startDate: '2026-12-02',
      endDate: '2026-12-02',
      maxPerDay: 2,
    })
    expect(capped.tasks).toHaveLength(1)
    expect(capped.tasks[0].children).toHaveLength(1)
    expect(capped.dropped).toBe(1)

    const many = Array.from({ length: MAX_PLAN_TODOS + 5 }, (_, i) => ({
      title: `任务${i}`,
      date: `2026-12-${String((i % 20) + 1).padStart(2, '0')}`,
    }))
    const limited = parsePlanResponse(JSON.stringify(many), {
      startDate: '2026-12-01',
      endDate: '2026-12-20',
    })
    expect(limited.tasks).toHaveLength(MAX_PLAN_TODOS)
    expect(limited.dropped).toBe(5)
  })

  it('空响应、非 JSON、缺少 tasks 或没有有效项时抛出明确错误码', () => {
    const opts = { startDate: '2026-12-01', endDate: '2026-12-10' }
    const code = (fn: () => unknown) => {
      try {
        fn()
        return ''
      } catch (error) {
        expect(error).toBeInstanceOf(PlanParseError)
        return (error as PlanParseError).code
      }
    }
    expect(code(() => parsePlanResponse('   ', opts))).toBe('emptyResponse')
    expect(code(() => parsePlanResponse('今天天气不错', opts))).toBe('invalidJson')
    expect(code(() => parsePlanResponse('{"plan":[]}', opts))).toBe('invalidJson')
    expect(code(() => parsePlanResponse('{"tasks":[{"title":"x","date":"2020-01-01"}]}', opts))).toBe(
      'noValidTasks',
    )
  })

  it('草稿转为待办时保持父子关系、顺序与时间戳', () => {
    const result = parsePlanResponse(
      JSON.stringify({
        tasks: [
          { title: '写周报', date: '2026-12-02', time: '10:00', subtasks: [{ title: '整理数据' }] },
          { title: '复盘', date: '2026-12-03' },
        ],
      }),
      { startDate: '2026-12-01', endDate: '2026-12-10' },
    )
    const todos = planTasksToTodos(result.tasks)
    expect(todos.map((t) => t.title)).toEqual(['写周报', '整理数据', '复盘'])
    const [parent, child, second] = todos
    expect(parent.time).toBe('10:00')
    expect(child.parentId).toBe(parent.id)
    expect(child.date).toBe('2026-12-02')
    expect(child.time).toBeNull()
    expect(second.parentId).toBeNull()
    expect(parent.repeat).toBe('none')
    expect(parent.done).toBe(false)
    expect(parent.createdAt).toBeLessThan(child.createdAt)
    expect(child.createdAt).toBeLessThan(second.createdAt)
    expect(new Set(todos.map((t) => t.id)).size).toBe(3)
  })
})
