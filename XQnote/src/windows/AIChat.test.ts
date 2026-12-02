import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

vi.mock('../api', () => ({
  loadAll: vi.fn(async () => ({ todos: [], settings: {} })),
  saveSettings: vi.fn(async () => undefined),
  setAutostart: vi.fn(async () => undefined),
  aiChatStream: vi.fn(
    async (_messages: unknown, _base: string, _key: string, _model: string, onDelta: (s: string) => void) => {
      onDelta('周')
      onDelta('报内容')
    },
  ),
  testAiConnection: vi.fn(async () => 'deepseek-chat'),
}))

import AIChat from './AIChat.vue'
import * as api from '../api'
import { store } from '../store'
import { defaultSettings } from '../types'

const HISTORY_KEY = 'xqnote:ai-chat'

function doneTodo(id: string, title: string, date: string) {
  return { id, title, description: '', date, time: null, repeat: 'none' as const, color: null,
    done: true, parentId: null, createdAt: 1, updatedAt: 1 }
}

function lastPrompt(): string {
  const calls = vi.mocked(api.aiChatStream).mock.calls
  const history = calls[calls.length - 1][0] as Array<{ role: string; content: string }>
  return history[history.length - 1].content
}

describe('AI 周报对话窗口', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    store.todos.splice(0, store.todos.length)
    store.settings = defaultSettings()
    store.settings.aiBaseUrl = 'https://api.example.com/v1'
    store.settings.aiApiKey = 'sk-test'
    store.settings.aiModel = 'gpt-4o-mini'
    store.settings.aiPrompt = '自定义总结：{items}（{from}~{to}）'
    store.today = '2026-11-27'
    store.loaded = true
    localStorage.removeItem(HISTORY_KEY)
    vi.mocked(api.aiChatStream).mockImplementation(
      async (_messages, _base, _key, _model, onDelta) => {
        onDelta('周')
        onDelta('报内容')
      },
    )
  })

  it('按本周周期生成周报，流式内容逐字拼接', async () => {
    store.todos.push(doneTodo('d1', '已完成事项A', '2026-11-26'))
    const wrapper = mount(AIChat)
    await flushPromises()

    await wrapper.find('.generate-btn').trigger('click')
    await flushPromises()

    expect(api.aiChatStream).toHaveBeenCalledTimes(1)
    expect(lastPrompt()).toContain('自定义总结：')
    expect(lastPrompt()).toContain('已完成事项A')
    expect(lastPrompt()).toContain('2026-11-23')
    expect(lastPrompt()).toContain('2026-11-29')
    expect(wrapper.find('.msg.user .msg-display').text()).toContain('2026-11-23')
    expect(wrapper.find('.msg.assistant .msg-content').text()).toBe('周报内容')
  })

  it('切换周期后注入对应日期范围（上周/自定义）', async () => {
    const wrapper = mount(AIChat)
    await flushPromises()

    const lastWeek = wrapper.findAll('.period-btn').find((b) => b.text() === '上周')!
    await lastWeek.trigger('click')
    await flushPromises()
    await wrapper.find('.generate-btn').trigger('click')
    await flushPromises()
    expect(lastPrompt()).toContain('2026-11-16')
    expect(lastPrompt()).toContain('2026-11-22')

    const custom = wrapper.findAll('.period-btn').find((b) => b.text() === '自定义')!
    await custom.trigger('click')
    await flushPromises()
    const dates = wrapper.findAll('.period-bar input[type="date"]')
    await dates[0].setValue('2026-11-01')
    await dates[1].setValue('2026-11-10')
    await wrapper.find('.generate-btn').trigger('click')
    await flushPromises()
    expect(lastPrompt()).toContain('2026-11-01')
    expect(lastPrompt()).toContain('2026-11-10')
  })

  it('追问消息与回复持久化，重开窗口仍可见', async () => {
    const wrapper = mount(AIChat)
    await wrapper.find('.composer textarea').setValue('继续追问')
    await wrapper.find('.send-btn').trigger('click')
    await flushPromises()
    expect(localStorage.getItem(HISTORY_KEY)).toContain('继续追问')
    wrapper.unmount()

    const again = mount(AIChat)
    await flushPromises()
    expect(again.text()).toContain('继续追问')
    expect(again.text()).toContain('周报内容')
  })

  it('请求失败显示错误并可重试', async () => {
    vi.mocked(api.aiChatStream).mockRejectedValueOnce(new Error('网络中断'))
    const wrapper = mount(AIChat)
    await wrapper.find('.composer textarea').setValue('你好')
    await wrapper.find('.send-btn').trigger('click')
    await flushPromises()
    expect(wrapper.find('.msg.error').text()).toContain('网络中断')

    await wrapper.find('.retry-btn').trigger('click')
    await flushPromises()
    expect(wrapper.find('.msg.error').exists()).toBe(false)
    expect(wrapper.text()).toContain('周报内容')
  })

  it('配置抽屉可自动填充供应商、保存并测试连通性', async () => {
    const wrapper = mount(AIChat)
    await wrapper.find('button[aria-label="AI 配置"]').trigger('click')
    expect(wrapper.find('.config-drawer').exists()).toBe(true)

    await wrapper.find('.config-key').setValue('sk-new')
    await wrapper.find('.save-btn').trigger('click')
    await flushPromises()
    expect(store.settings.aiApiKey).toBe('sk-new')
    expect(api.saveSettings).toHaveBeenCalled()

    await wrapper.find('.config-drawer select').setValue('deepseek')
    await flushPromises()
    expect(store.settings.aiBaseUrl).toBe('https://api.deepseek.com/v1')
    expect(store.settings.aiModel).toBe('deepseek-chat')

    await wrapper.find('.test-btn').trigger('click')
    await flushPromises()
    expect(wrapper.find('.config-drawer').text()).toContain('连接成功：deepseek-chat')
  })

  it('AI 配置按页签分离，提示词在独立页签编辑', async () => {
    const wrapper = mount(AIChat)
    await wrapper.find('button[aria-label="AI 配置"]').trigger('click')

    expect(wrapper.findAll('.config-tab').map((tab) => tab.text())).toEqual(['接口配置', '提示词模板'])
    expect(wrapper.find('.config-base').exists()).toBe(true)
    expect(wrapper.find('.config-prompt').exists()).toBe(false)

    await wrapper.findAll('.config-tab')[1].trigger('click')
    expect(wrapper.find('.config-base').exists()).toBe(false)
    await wrapper.find('.config-prompt').setValue('新模板：{items}')
    await wrapper.find('.save-btn').trigger('click')
    await flushPromises()
    expect(store.settings.aiPrompt).toBe('新模板：{items}')

    await wrapper.find('.reset-btn').trigger('click')
    await flushPromises()
    expect(store.settings.aiPrompt).toContain('本周已完成待办')
  })

  it('清空对话移除全部消息与历史', async () => {
    const wrapper = mount(AIChat)
    await wrapper.find('.composer textarea').setValue('一条消息')
    await wrapper.find('.send-btn').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.msg')).toHaveLength(2)

    await wrapper.find('button[aria-label="清空对话"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.msg')).toHaveLength(0)
    expect(localStorage.getItem(HISTORY_KEY)).toBe('[]')
  })
})
