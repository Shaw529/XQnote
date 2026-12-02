import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

vi.mock('../api', () => ({
  loadAll: vi.fn(async () => ({ todos: [], settings: {} })),
  saveTodo: vi.fn(async (todo: unknown) => todo),
  addSubTodo: vi.fn(async () => undefined),
  deleteTodo: vi.fn(async () => undefined),
  saveSettings: vi.fn(async () => undefined),
  setAutostart: vi.fn(async () => undefined),
  exportTodos: vi.fn(async () => '导出内容'),
}))

import Overview from './Overview.vue'
import { store } from '../store'
import { defaultSettings } from '../types'

describe('总览窗口', () => {
  beforeEach(() => {
    store.todos.splice(0, store.todos.length)
    store.settings = defaultSettings()
    store.today = '2026-12-02'
    store.loaded = true
  })

  it('月历改为全窗口布局，每格最多缩略显示 3 条，多余折叠为 +N', async () => {
    for (let i = 1; i <= 5; i++) {
      store.todos.push({
        id: `t${i}`, title: `待办${i}`, description: '', date: '2026-12-02',
        time: null, repeat: 'none', color: null, done: i === 1,
        parentId: null, createdAt: i, updatedAt: i,
      })
    }
    const wrapper = mount(Overview)
    await flushPromises()

    expect(wrapper.find('.overview-app').exists()).toBe(true)
    expect(wrapper.find('.ov-head[data-tauri-drag-region]').exists()).toBe(true)
    expect(wrapper.find('.overlay-mask').exists()).toBe(false)

    const todayCell = wrapper.findAll('.ov-cell.today')[0]
    expect(todayCell.findAll('.ov-todo')).toHaveLength(3)
    expect(todayCell.find('.ov-more').text()).toBe('+2')
  })

  it('月历行高随月份周数铺满可用高度', async () => {
    const wrapper = mount(Overview)
    await flushPromises()
    const grid = wrapper.find('.ov-grid')
    const rows = Number(grid.attributes('style')?.match(/repeat\((\d+),/)?.[1])
    expect(rows).toBeGreaterThanOrEqual(5)
  })

  it('点击总览待办切换完成状态，关闭按钮发出 close', async () => {
    store.todos.push({
      id: 'a', title: '切换我', description: '', date: '2026-12-02',
      time: null, repeat: 'none', color: null, done: false, parentId: null, createdAt: 1, updatedAt: 1,
    })
    const wrapper = mount(Overview)
    await flushPromises()

    await wrapper.find('.ov-todo').trigger('click')
    await flushPromises()
    expect(store.todos[0].done).toBe(true)

    await wrapper.find('.ov-head button[aria-label="关闭"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})
