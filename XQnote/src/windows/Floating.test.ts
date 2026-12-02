import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const api = vi.hoisted(() => ({ showMainWindow: vi.fn(async () => undefined) }))
vi.mock('../api', () => api)

const listeners: Record<string, (event: { payload: unknown }) => void> = {}
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async (name: string, cb: (event: { payload: unknown }) => void) => {
    listeners[name] = cb
    return () => { delete listeners[name] }
  }),
}))
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    setAlwaysOnTop: vi.fn(async () => undefined),
    startDragging: vi.fn(async () => undefined),
  }),
}))

import Floating from './Floating.vue'
import { store } from '../store'
import { defaultSettings } from '../types'

function todo(id: string, title: string, done: boolean) {
  return { id, title, description: '', date: store.today, time: null, repeat: 'none' as const,
    color: null, done, parentId: null, createdAt: 1, updatedAt: 1 }
}

describe('浮窗气泡', () => {
  beforeEach(() => {
    store.todos.splice(0, store.todos.length)
    store.settings = defaultSettings()
    store.today = '2026-12-01'
    store.loaded = true
    Object.keys(listeners).forEach((key) => delete listeners[key])
  })

  it('显示今日待办与已办数量，点击气泡唤起主窗口', async () => {
    store.todos.push(todo('a', '待办一', false), todo('b', '待办二', true))
    const wrapper = mount(Floating)
    await flushPromises()

    expect(wrapper.find('.bubble-pending').text()).toBe('1')
    expect(wrapper.find('.bubble-done').text()).toContain('1')
    await wrapper.find('.float-bubble').trigger('click')
    expect(api.showMainWindow).toHaveBeenCalled()
  })

  it('透明度设置变化即时生效，事件预览无需保存', async () => {
    store.settings.floatingOpacity = 0.5
    const wrapper = mount(Floating)
    await flushPromises()
    const bubble = () => wrapper.find('.float-bubble').element as HTMLElement
    expect(bubble().style.opacity).toBe('0.5')

    // 模拟设置页拖动时广播的预览值
    listeners['xqnote:floating-opacity']?.({ payload: 0.75 })
    await flushPromises()
    expect(bubble().style.opacity).toBe('0.75')
  })
})
