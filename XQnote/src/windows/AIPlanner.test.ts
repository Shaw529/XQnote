import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

vi.mock('../api', () => ({
  aiChatStream: vi.fn(),
  createPlanTodos: vi.fn(async (todos: unknown[]) => todos),
  saveSettings: vi.fn(async () => undefined),
  setAutostart: vi.fn(async () => undefined),
}))

import AIPlanner from './AIPlanner.vue'
import * as api from '../api'
import { store } from '../store'
import { defaultSettings, makeTodo, type Todo } from '../types'

const REPLY = JSON.stringify({
  tasks: [
    {
      title: '写开题报告',
      description: '完成初稿',
      date: '2026-12-02',
      time: '09:00',
      subtasks: [{ title: '列大纲', description: '三级标题' }],
    },
    { title: '调研文献', description: '', date: '2026-12-04', time: null },
  ],
})

function mockReply(text = REPLY) {
  vi.mocked(api.aiChatStream).mockImplementation(async (...args: unknown[]) => {
    const onDelta = args[6] as (delta: string) => void
    onDelta(text)
  })
}

async function generate(wrapper: ReturnType<typeof mount>) {
  await wrapper.find('.plan-goal').setValue('完成毕业设计')
  await wrapper.find('.plan-generate').trigger('click')
  await flushPromises()
}

describe('AIPlanner', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    store.todos.splice(0)
    store.settings = defaultSettings()
    store.settings.aiBaseUrl = 'https://api.example.com/v1'
    store.settings.aiApiKey = 'sk-test'
    store.settings.aiModel = 'gpt-4o-mini'
    store.today = '2026-12-01'
    store.loaded = true
    vi.mocked(api.createPlanTodos).mockImplementation(async (todos: Todo[]) => todos)
    mockReply()
  })

  it('生成计划草稿只预览不写库，提示词带上目标、范围和参考的已有数量', async () => {
    store.todos.push(makeTodo({ title: '已有待办', date: '2026-12-02' }))
    const wrapper = mount(AIPlanner, { props: { configured: true, sessionId: 'sess-1' } })

    expect(wrapper.find('.plan-generate').attributes('disabled')).toBeDefined()
    await wrapper.find('.plan-goal').setValue('完成毕业设计')
    await wrapper.find('.plan-start').setValue('2026-12-01')
    await wrapper.find('.plan-deadline').setValue('2026-12-05')
    await wrapper.find('.plan-max').setValue('2')
    await wrapper.find('.plan-check input').setValue(true)
    await wrapper.find('.plan-generate').trigger('click')
    await flushPromises()

    const call = vi.mocked(api.aiChatStream).mock.calls[0]
    expect(call[0]).toBe('openai')
    const messages = call[1] as { role: string; content: string }[]
    expect(messages).toHaveLength(1)
    expect(messages[0].role).toBe('user')
    expect(messages[0].content).toContain('完成毕业设计')
    expect(messages[0].content).toContain('2026-12-01 至 2026-12-05（共 5 天）')
    expect(messages[0].content).toContain('计划中每天最多 2 条')
    expect(messages[0].content).toContain('2026-12-02：已有 1 条未完成')
    expect(call[5]).toBe('sess-1')

    expect(wrapper.findAll('.plan-day')).toHaveLength(2)
    const titles = wrapper.findAll('.plan-title-input').map((input) => (input.element as HTMLInputElement).value)
    expect(titles).toEqual(['写开题报告', '调研文献'])
    expect(wrapper.text()).toContain('共 3 条（父 2 + 子 1），覆盖 2 天')
    expect(wrapper.find('.plan-day-existing').text()).toContain('1')
    expect(store.todos).toHaveLength(1)
    expect(api.createPlanTodos).not.toHaveBeenCalled()
  })

  it('草稿可编辑父项与子项，确认后按父子关系一次性写入', async () => {
    const wrapper = mount(AIPlanner, { props: { configured: true, sessionId: 'sess-1' } })
    await generate(wrapper)

    const firstTask = () => wrapper.findAll('.plan-task')[0]
    await firstTask().find('.plan-title-input').setValue('修改后的任务')
    await firstTask().find('.plan-desc').setValue('新描述')
    await firstTask().find('.plan-date').setValue('2026-12-03')
    await firstTask().find('.plan-time').setValue('14:30')
    await firstTask().find('.plan-remove-sub').trigger('click')
    expect(wrapper.findAll('.plan-sub-row')).toHaveLength(0)

    await firstTask().find('.plan-add-sub').trigger('click')
    const subInputs = wrapper.findAll('.plan-sub-input')
    expect(subInputs).toHaveLength(1)
    await subInputs[0].setValue('新加子项')

    // 删除第二条父任务，只保留可编辑后的第一条
    await wrapper.findAll('.plan-task')[1].find('.plan-task-meta .plan-remove').trigger('click')
    expect(wrapper.findAll('.plan-task')).toHaveLength(1)

    await wrapper.find('.plan-confirm').trigger('click')
    await flushPromises()

    expect(api.createPlanTodos).toHaveBeenCalledTimes(1)
    const payload = vi.mocked(api.createPlanTodos).mock.calls[0][0] as Todo[]
    expect(payload.map((t) => t.title)).toEqual(['修改后的任务', '新加子项'])
    const [parent, child] = payload
    expect(parent.date).toBe('2026-12-03')
    expect(parent.time).toBe('14:30')
    expect(parent.description).toBe('新描述')
    expect(parent.parentId).toBeNull()
    expect(parent.done).toBe(false)
    expect(parent.repeat).toBe('none')
    expect(child.parentId).toBe(parent.id)
    expect(child.date).toBe(parent.date)
    expect(child.time).toBeNull()

    expect(store.todos.map((t) => t.title)).toEqual(['修改后的任务', '新加子项'])
    expect(wrapper.find('.plan-success-banner').text()).toContain('已加入待办：2 条')
    expect(wrapper.find('.plan-draft-head').exists()).toBe(false)
    expect(wrapper.find('.plan-confirm').exists()).toBe(false)
  })

  it('草稿存在空标题或无效日期时阻止确认，不写库', async () => {
    const wrapper = mount(AIPlanner, { props: { configured: true, sessionId: 'sess-1' } })
    await generate(wrapper)

    await wrapper.findAll('.plan-title-input')[0].setValue('   ')
    await wrapper.find('.plan-confirm').trigger('click')
    await flushPromises()

    expect(wrapper.find('.plan-error-banner').text()).toContain('请补全所有条目的标题并设置有效日期与时间')
    expect(api.createPlanTodos).not.toHaveBeenCalled()
    expect(store.todos).toHaveLength(0)
    expect(wrapper.findAll('.plan-task')).toHaveLength(2)
  })

  it('解析失败或无有效条目时显示错误、保留旧草稿且不写库', async () => {
    const wrapper = mount(AIPlanner, { props: { configured: true, sessionId: 'sess-1' } })
    vi.mocked(api.aiChatStream).mockImplementationOnce(async (...args: unknown[]) => {
      ;(args[6] as (delta: string) => void)('这不是 JSON')
    })
    await generate(wrapper)
    expect(wrapper.find('.plan-error-banner').text()).toContain('AI 返回的内容无法解析为计划')
    expect(wrapper.find('.plan-draft-head').exists()).toBe(false)
    expect(api.createPlanTodos).not.toHaveBeenCalled()

    mockReply('{"tasks":[{"title":"x","date":"2020-01-01"}]}')
    await wrapper.find('.plan-generate').trigger('click')
    await flushPromises()
    expect(wrapper.find('.plan-error-banner').text()).toContain('AI 没有返回有效的计划条目')

    mockReply()
    await wrapper.find('.plan-generate').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.plan-task')).toHaveLength(2)

    vi.mocked(api.aiChatStream).mockRejectedValueOnce(new Error('network down'))
    await wrapper.find('.plan-generate').trigger('click')
    await flushPromises()
    expect(wrapper.find('.plan-error-banner').text()).toContain('生成失败：network down')
    expect(wrapper.findAll('.plan-task')).toHaveLength(2) // 失败保留旧草稿
  })

  it('提交失败保留草稿，重试成功后清空并写入', async () => {
    const wrapper = mount(AIPlanner, { props: { configured: true, sessionId: 'sess-1' } })
    await generate(wrapper)
    vi.mocked(api.createPlanTodos).mockRejectedValueOnce(new Error('磁盘已满'))

    await wrapper.find('.plan-confirm').trigger('click')
    await flushPromises()
    expect(wrapper.find('.plan-error-banner').text()).toContain('加入待办失败：磁盘已满')
    expect(wrapper.findAll('.plan-task')).toHaveLength(2)
    expect(store.todos).toHaveLength(0)

    await wrapper.find('.plan-confirm').trigger('click')
    await flushPromises()
    expect(api.createPlanTodos).toHaveBeenCalledTimes(2)
    expect(store.todos).toHaveLength(3)
    expect(wrapper.find('.plan-draft-head').exists()).toBe(false)
  })

  it('提交期间禁用确认按钮，重复点击不会重复创建', async () => {
    const wrapper = mount(AIPlanner, { props: { configured: true, sessionId: 'sess-1' } })
    await generate(wrapper)

    let finish!: () => void
    vi.mocked(api.createPlanTodos).mockImplementationOnce(
      (todos) =>
        new Promise<Todo[]>((resolve) => {
          finish = () => resolve(todos)
        }),
    )
    const confirmBtn = wrapper.find('.plan-confirm')
    await confirmBtn.trigger('click')
    expect(confirmBtn.attributes('disabled')).toBeDefined()
    await confirmBtn.trigger('click')
    expect(api.createPlanTodos).toHaveBeenCalledTimes(1)

    finish()
    await flushPromises()
    expect(store.todos).toHaveLength(3)
    expect(wrapper.find('.plan-draft-head').exists()).toBe(false)
  })

  it('未配置时提示并打开配置；表单校验禁用生成', async () => {
    const wrapper = mount(AIPlanner, { props: { configured: false, sessionId: 'sess-1' } })
    expect(wrapper.find('.plan-need').exists()).toBe(true)
    await wrapper.find('.plan-config-btn').trigger('click')
    expect(wrapper.emitted('open-config')).toHaveLength(1)

    await wrapper.setProps({ configured: true })
    await wrapper.find('.plan-goal').setValue('目标')
    await wrapper.find('.plan-start').setValue('2026-11-30')
    expect(wrapper.find('.plan-error').text()).toContain('开始日期不能早于今天')
    expect(wrapper.find('.plan-generate').attributes('disabled')).toBeDefined()

    await wrapper.find('.plan-start').setValue('2026-12-01')
    await wrapper.find('.plan-deadline').setValue('2026-11-30')
    expect(wrapper.find('.plan-error').text()).toContain('截止日期不能早于开始日期')

    await wrapper.find('.plan-deadline').setValue('2027-02-01')
    expect(wrapper.find('.plan-error').text()).toContain('计划范围最长 60 天')

    await wrapper.find('.plan-deadline').setValue('')
    await wrapper.find('.plan-max').setValue('21')
    expect(wrapper.find('.plan-error').text()).toContain('每日最多需为 1–20 的整数')
    expect(wrapper.find('.plan-generate').attributes('disabled')).toBeDefined()

    await wrapper.find('.plan-max').setValue('')
    expect(wrapper.find('.plan-error').exists()).toBe(false)
    expect(wrapper.find('.plan-generate').attributes('disabled')).toBeUndefined()
    expect(wrapper.find('.plan-range').text()).toContain('2026-12-01 ~ 2027-01-29')
  })
})
