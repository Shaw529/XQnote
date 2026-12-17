import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

const api = vi.hoisted(() => ({
  showMainWindow: vi.fn(async () => undefined),
  showFloatingMenu: vi.fn(async () => undefined),
  saveSettings: vi.fn(async (_settings: unknown) => undefined),
  setAutostart: vi.fn(async () => undefined),
}))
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
    api.showMainWindow.mockClear()
    api.showFloatingMenu.mockClear()
    api.saveSettings.mockClear()
    api.setAutostart.mockClear()
  })

  it('显示今日待办与已办数量，点击气泡唤起主窗口', async () => {
    store.todos.push(todo('a', '待办一', false), todo('b', '待办二', true))
    const wrapper = mount(Floating)
    await flushPromises()

    expect(wrapper.find('.bubble-pending').text()).toBe('1')
    expect(wrapper.find('.bubble-done').text()).toContain('1')
    const title = wrapper.find('.float-bubble').attributes('title') ?? ''
    expect(title).not.toContain('bubbleHintCounts')
    expect(title).toContain('待做 1')
    expect(title).toContain('已办 1')
    expect(title).toContain('右键打开菜单')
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

  it('六种悬浮样式均显示待办/已办数量、关闭按钮，并可点击唤起主窗', async () => {
    store.todos.push(todo('a', '待办一', false), todo('b', '待办二', true))
    const wrapper = mount(Floating)
    await flushPromises()
    const styles = ['dynamic', 'rings', 'widget', 'orbit', 'glyph', 'pixel'] as const
    for (const style of styles) {
      store.settings.floatingStyle = style
      await flushPromises()
      expect(wrapper.find('.float-bubble').attributes('data-style')).toBe(style)
      expect(wrapper.find('.bubble-pending').text()).toBe('1')
      expect(wrapper.find('.bubble-done').text()).toContain('1')
      expect(wrapper.find('.bubble-close').exists()).toBe(true)
      api.showMainWindow.mockClear()
      await wrapper.find('.float-bubble').trigger('click')
      expect(api.showMainWindow).toHaveBeenCalledTimes(1)
    }
  })

  it('样式预览事件即时切换，无需保存，未知值回退默认', async () => {
    const wrapper = mount(Floating)
    await flushPromises()
    expect(wrapper.find('.float-bubble').attributes('data-style')).toBe('dynamic')
    listeners['xqnote:floating-style']?.({ payload: 'pixel' })
    await flushPromises()
    expect(wrapper.find('.float-bubble').attributes('data-style')).toBe('pixel')
    listeners['xqnote:floating-style']?.({ payload: 'unknown-style' })
    await flushPromises()
    expect(wrapper.find('.float-bubble').attributes('data-style')).toBe('dynamic')
  })

  it('星轨最多显示 8 个轨道点并折叠 +N，全部完成时切换完成态', async () => {
    store.settings.floatingStyle = 'orbit'
    for (let i = 0; i < 10; i++) {
      store.todos.push(todo(`o${i}`, `任务${i}`, i === 0))
    }
    const wrapper = mount(Floating)
    await flushPromises()
    expect(wrapper.findAll('.orbit-dot')).toHaveLength(8)
    expect(wrapper.find('.orbit-extra').text()).toBe('+2')
    expect(wrapper.find('.float-bubble').classes()).toContain('has-pending')

    // 全部完成 → 绿色清空态，轨道停止
    store.todos.forEach((item) => { item.done = true })
    await flushPromises()
    const bubble = wrapper.find('.float-bubble')
    expect(bubble.classes()).toContain('all-done')
    expect(bubble.classes()).not.toContain('has-pending')
    expect(wrapper.find('.bubble-pending').text()).toBe('0')
    expect(wrapper.find('.bubble-done').text()).toContain('10')
  })

  it('右键弹出原生菜单并传入当前样式、置顶与透明度，同时阻止默认菜单', async () => {
    store.settings.floatingStyle = 'orbit'
    store.settings.floatingOnTop = false
    store.settings.floatingOpacity = 0.75
    const wrapper = mount(Floating)
    await flushPromises()

    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    wrapper.find('.float-bubble').element.dispatchEvent(event)
    await flushPromises()

    expect(event.defaultPrevented).toBe(true)
    expect(api.showFloatingMenu).toHaveBeenCalledWith({
      style: 'orbit',
      onTop: false,
      opacity: 0.75,
    })
    expect(api.showMainWindow).not.toHaveBeenCalled()
  })

  it('右键菜单的样式、透明度与置顶选择即时生效并持久化', async () => {
    const wrapper = mount(Floating)
    await flushPromises()
    const bubble = () => wrapper.find('.float-bubble')

    listeners['xqnote:floating-menu']?.({ payload: { action: 'style', value: 'rings' } })
    await flushPromises()
    expect(bubble().attributes('data-style')).toBe('rings')
    expect(store.settings.floatingStyle).toBe('rings')

    listeners['xqnote:floating-menu']?.({ payload: { action: 'opacity', value: 0.5 } })
    await flushPromises()
    expect((bubble().element as HTMLElement).style.opacity).toBe('0.5')
    expect(store.settings.floatingOpacity).toBe(0.5)

    listeners['xqnote:floating-menu']?.({ payload: { action: 'onTop' } })
    await flushPromises()
    expect(store.settings.floatingOnTop).toBe(false)

    expect(api.saveSettings).toHaveBeenCalledTimes(3)
    const calls = api.saveSettings.mock.calls
    const saved = calls[calls.length - 1]?.[0] as unknown as typeof store.settings | undefined
    expect(saved?.floatingOnTop).toBe(false)
  })
})
