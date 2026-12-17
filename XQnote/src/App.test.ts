import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

vi.mock('./api', () => ({
  loadAll: vi.fn(async () => ({ todos: [], settings: {} })),
  saveTodo: vi.fn(async (todo: unknown) => todo),
  addSubTodo: vi.fn(async (parentId: string, title: string) => ({
    id: `sub-${Math.random()}`, title, description: '', date: null, time: null, repeat: 'none',
    color: null, done: false, parentId, createdAt: 1, updatedAt: 1,
  })),
  deleteTodo: vi.fn(async () => undefined),
  saveSettings: vi.fn(async () => undefined),
  setAutostart: vi.fn(async () => undefined),
  testAiConnection: vi.fn(async () => 'deepseek-chat'),
  aiListModels: vi.fn(async () => []),
  aiReport: vi.fn(async () => '周报内容'),
  aiChatStream: vi.fn(async () => undefined),
  showAIWindow: vi.fn(async () => undefined),
  showVaultWindow: vi.fn(async () => undefined),
  previewFloatingOpacity: vi.fn(async () => undefined),
  previewFloatingStyle: vi.fn(async () => undefined),
  showOverviewWindow: vi.fn(async () => undefined),
  loadVault: vi.fn(async () => null),
  saveVault: vi.fn(async () => undefined),
  clearVault: vi.fn(async () => undefined),
}))

import App from './App.vue'
import TodoDetail from './windows/TodoDetail.vue'
import Settings from './windows/Settings.vue'
import ConfirmDialog from './components/ConfirmDialog.vue'
import * as api from './api'
import { store } from './store'
import { defaultSettings } from './types'

const today = '2026-11-27'

beforeEach(() => {
  store.todos.splice(0, store.todos.length)
  store.settings = defaultSettings()
  store.today = today
  store.loaded = true
})

describe('App 主窗口集成', () => {
  it('空态引导 + 点击添加行创建待办', async () => {
    const wrapper = mount(App)
    expect(wrapper.text()).toContain('今天还没有待办')

    await wrapper.find('.add-row').trigger('click')
    await flushPromises()
    const detail = wrapper.findComponent(TodoDetail)
    await detail.find('input.wide').setValue('新任务')
    await detail.find('button.primary').trigger('click')
    await flushPromises()

    expect(store.todos).toHaveLength(1)
    expect(store.todos[0].title).toBe('新任务')
    expect(wrapper.text()).toContain('新任务')
  })

  it('点击今日完成统计卡快速回到今日待办', async () => {
    store.todos.push({ id: 'td', title: '今日事项', description: '', date: today, time: null, repeat: 'none', color: null, done: false, parentId: null, createdAt: 1, updatedAt: 1 })
    const wrapper = mount(App)
    await wrapper.find('button[aria-label="明天"]').trigger('click')
    expect(wrapper.find('.date-cell.selected').text()).not.toContain('今天')

    await wrapper.find('button.stat-card').trigger('click')
    expect(wrapper.find('.date-cell.selected').text()).toContain('今天')
    expect(wrapper.text()).toContain('今日事项')
  })

  it('日期条随窗口宽度增减天数，无滚动条', async () => {
    const setWidth = (value: number) => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value })
      window.dispatchEvent(new Event('resize'))
    }
    setWidth(400)
    const wrapper = mount(App)
    await wrapper.vm.$nextTick()
    expect(wrapper.findAll('.date-cell')).toHaveLength(5)

    setWidth(1000)
    await wrapper.vm.$nextTick()
    const cells = wrapper.findAll('.date-cell')
    expect(cells).toHaveLength(16)

    await cells[4].trigger('click')
    expect(wrapper.find('.date-cell.selected').text()).toBe(cells[4].text())
  })

  it('日期条对未完成待办显示橙色指示灯，全部完成后隐藏', async () => {
    const todo = { id: 'u1', title: '未完成', description: '', date: today, time: null, repeat: 'none' as const, color: null, done: false, parentId: null, createdAt: 1, updatedAt: 1 }
    store.todos.push(todo)
    const wrapper = mount(App)

    const cell = () => wrapper.findAll('.date-cell').find((c) => c.text().includes('今天'))!
    expect(cell().find('.due-dot').exists()).toBe(true)

    const reactiveTodo = store.todos.find((t) => t.id === 'u1')!
    reactiveTodo.done = true
    await wrapper.vm.$nextTick()
    expect(cell().find('.due-dot').exists()).toBe(false)
  })

  it('颜色标记作用于待办框，不作用于文字颜色', () => {
    store.todos.push({ id: 'p1', title: '有颜色', description: '', date: today, time: null, repeat: 'none', color: '#e0526e', done: false, parentId: null, createdAt: 1, updatedAt: 1 })
    const wrapper = mount(App)
    const item = wrapper.find('.todo-item').element as HTMLElement
    const title = wrapper.find('.todo-item .title').element as HTMLElement
    expect(item.style.getPropertyValue('--todo-color')).toBe('#e0526e')
    expect(title.style.color).toBe('')
  })

  it('点击加号直接创建待办并打开详情，取消不留空条目', async () => {
    const wrapper = mount(App)
    await wrapper.find('button[aria-label="添加待办"]').trigger('click')
    await flushPromises()

    expect(store.todos).toHaveLength(1)
    expect(store.todos[0].title).toBe('新待办')
    expect(wrapper.findComponent(TodoDetail).exists()).toBe(true)

    await wrapper.findComponent(TodoDetail).find('.set-head button').trigger('click')
    await flushPromises()
    expect(store.todos).toHaveLength(0)
  })

  it('加号创建的待办填写标题后保存', async () => {
    const wrapper = mount(App)
    await wrapper.find('button[aria-label="添加待办"]').trigger('click')
    await flushPromises()

    const detail = wrapper.findComponent(TodoDetail)
    await detail.find('input.wide').setValue('真实任务')
    await detail.find('button.primary').trigger('click')
    await flushPromises()

    expect(store.todos).toHaveLength(1)
    expect(store.todos[0].title).toBe('真实任务')
    expect(wrapper.findComponent(TodoDetail).exists()).toBe(false)
  })

  it('子待办用行内表单连续新增多条，Enter 与添加按钮都可用', async () => {
    store.todos.push({ id: 'p1', title: '父任务', description: '', date: today, time: null, repeat: 'none', color: null, done: false, parentId: null, createdAt: 1, updatedAt: 1 })
    const wrapper = mount(App)
    await wrapper.find('.child-ops button.op').trigger('click')

    const form = wrapper.find('.sub-composer')
    expect(form.exists()).toBe(true)
    const input = form.find('input')
    await input.setValue('行内新增子项')
    await input.trigger('keydown.enter')
    await flushPromises()

    expect(store.todos.some((t) => t.title === '行内新增子项' && t.parentId === 'p1')).toBe(true)
    // 表单保留、输入框清空，可连续添加
    expect(wrapper.find('.sub-composer').exists()).toBe(true)
    expect((input.element as HTMLInputElement).value).toBe('')

    await input.setValue('第二个子项')
    await input.trigger('keydown.enter')
    await flushPromises()
    await input.setValue('第三个子项')
    await wrapper.find('.sub-composer button.sub-add-btn').trigger('click')
    await flushPromises()

    expect(store.todos.filter((t) => t.parentId === 'p1').map((t) => t.title)).toEqual([
      '行内新增子项',
      '第二个子项',
      '第三个子项',
    ])
    expect((input.element as HTMLInputElement).value).toBe('')

    await form.find('button[aria-label="取消"]').trigger('click')
    expect(wrapper.find('.sub-composer').exists()).toBe(false)
  })

  it('输入法组合期间按 Enter 不提交子待办，也不拦截上屏', async () => {
    store.todos.push({ id: 'p1', title: '父任务', description: '', date: today, time: null, repeat: 'none', color: null, done: false, parentId: null, createdAt: 1, updatedAt: 1 })
    const wrapper = mount(App)
    await wrapper.find('.child-ops button.op').trigger('click')
    const input = wrapper.find('.sub-composer input')
    await input.setValue('中文子项')

    const composingEnter = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })
    input.element.dispatchEvent(composingEnter)
    await flushPromises()

    expect(composingEnter.defaultPrevented).toBe(false)
    expect(store.todos.filter((t) => t.parentId === 'p1')).toHaveLength(0)
    expect(wrapper.find('.sub-composer').exists()).toBe(true)
  })

  it('快速连续提交子待办时不丢弃下一条输入', async () => {
    store.todos.push({ id: 'p1', title: '父任务', description: '', date: today, time: null, repeat: 'none', color: null, done: false, parentId: null, createdAt: 1, updatedAt: 1 })
    let resolveFirst!: (todo: unknown) => void
    vi.mocked(api.addSubTodo).mockImplementationOnce(
      (parentId, title) =>
        new Promise((resolve) => {
          resolveFirst = () =>
            resolve({
              id: 'sub-slow', title, description: '', date: today, time: null, repeat: 'none',
              color: null, done: false, parentId, createdAt: 1, updatedAt: 1,
            })
        }),
    )
    const wrapper = mount(App)
    await wrapper.find('.child-ops button.op').trigger('click')
    const input = wrapper.find('.sub-composer input')

    await input.setValue('第一条')
    await input.trigger('keydown.enter')
    // 请求尚未返回时输入框已清空，可以继续输入下一条
    expect((input.element as HTMLInputElement).value).toBe('')
    await input.setValue('第二条')
    await input.trigger('keydown.enter')
    expect(store.todos.filter((t) => t.parentId === 'p1')).toHaveLength(0)

    resolveFirst(undefined)
    await flushPromises()
    expect(store.todos.filter((t) => t.parentId === 'p1').map((t) => t.title)).toEqual(['第一条'])
    expect((input.element as HTMLInputElement).value).toBe('第二条')

    await input.trigger('keydown.enter')
    await flushPromises()
    expect(store.todos.filter((t) => t.parentId === 'p1').map((t) => t.title)).toEqual(['第一条', '第二条'])
  })

  it('子待办添加失败时恢复输入并提示错误', async () => {
    store.todos.push({ id: 'p1', title: '父任务', description: '', date: today, time: null, repeat: 'none', color: null, done: false, parentId: null, createdAt: 1, updatedAt: 1 })
    vi.mocked(api.addSubTodo).mockRejectedValueOnce(new Error('磁盘已满'))
    const wrapper = mount(App)
    await wrapper.find('.child-ops button.op').trigger('click')
    const input = wrapper.find('.sub-composer input')
    await input.setValue('失败项')
    await input.trigger('keydown.enter')
    await flushPromises()

    expect(store.todos.filter((t) => t.parentId === 'p1')).toHaveLength(0)
    expect((input.element as HTMLInputElement).value).toBe('失败项')
    expect(wrapper.find('.sub-error').text()).toContain('磁盘已满')
  })

  it('删除使用统一确认弹窗，取消不删除、确认才删除', async () => {
    store.todos.push({ id: 'p1', title: '待删除', description: '', date: today, time: null, repeat: 'none', color: null, done: false, parentId: null, createdAt: 1, updatedAt: 1 })
    const wrapper = mount(App)
    await wrapper.find('.ops button[aria-label="删除"]').trigger('click')

    const dialog = wrapper.findComponent(ConfirmDialog)
    expect(dialog.exists()).toBe(true)
    await dialog.find('button:not(.danger-solid)').trigger('click')
    expect(store.todos).toHaveLength(1)

    await wrapper.find('.ops button[aria-label="删除"]').trigger('click')
    await wrapper.findComponent(ConfirmDialog).find('button.danger-solid').trigger('click')
    await flushPromises()
    expect(store.todos).toHaveLength(0)
  })

  it('子待办默认折叠，点击数量按钮展开', async () => {
    store.todos.push(
      { id: 'p1', title: '父任务', description: '', date: today, time: null, repeat: 'none', color: null, done: false, parentId: null, createdAt: 1, updatedAt: 1 },
      { id: 'c1', title: '隐藏的子项', description: '', date: today, time: null, repeat: 'none', color: null, done: false, parentId: 'p1', createdAt: 2, updatedAt: 2 },
    )
    const wrapper = mount(App)
    expect(wrapper.text()).not.toContain('隐藏的子项')

    const toggle = wrapper.find('.child-toggle')
    expect(toggle.exists()).toBe(true)
    await toggle.trigger('click')
    expect(wrapper.text()).toContain('隐藏的子项')
  })

  it('顶栏保留核心图标，设置不在左下角，工具入口移入设置', () => {
    const wrapper = mount(App)
    expect(wrapper.find('.topbar button[aria-label="导出"]').exists()).toBe(false)
    expect(wrapper.find('.topbar button[aria-label="AI 周报"]').exists()).toBe(true)
    expect(wrapper.find('.bottombar button[aria-label="设置"]').exists()).toBe(false)
    expect(wrapper.find('.topbar button[aria-label="设置"]').exists()).toBe(true)
    expect(wrapper.find('.topbar button[aria-label="总览"]').exists()).toBe(true)
  })

  it('标题栏总览按钮唤起独立窗口，不在主窗口内渲染月历', async () => {
    const wrapper = mount(App)
    await wrapper.find('.topbar button[aria-label="总览"]').trigger('click')
    await flushPromises()
    expect(api.showOverviewWindow).toHaveBeenCalled()
    expect(wrapper.find('.ov-grid').exists()).toBe(false)
  })

  it('无边框标题栏提供拖拽区、最小化与关闭按钮', async () => {
    const wrapper = mount(App)
    expect(wrapper.find('.titlebar[data-tauri-drag-region]').exists()).toBe(true)
    expect(wrapper.find('.titlebar .brand[data-tauri-drag-region]').exists()).toBe(true)

    await wrapper.find('.titlebar button[aria-label="最小化"]').trigger('click')
    await wrapper.find('.titlebar .win-close').trigger('click')
    await flushPromises()

    expect(wrapper.find('.titlebar .win-divider').exists()).toBe(true)
    expect(wrapper.find('.titlebar .win-close').attributes('aria-label')).toBe('关闭')
  })

  it('收集箱显示重要不紧急待排期说明', async () => {
    const wrapper = mount(App)
    await wrapper.find('.bottombar button[aria-label="收集箱"]').trigger('click')
    expect(wrapper.find('.inbox-note').text()).toContain('重要但不紧急')
  })

  it('左下角密码箱图标唤起独立窗口，不在主窗口内渲染加密弹层', async () => {
    const wrapper = mount(App)
    expect(wrapper.find('.bottombar button[aria-label="密码箱"]').exists()).toBe(true)
    await wrapper.find('.bottombar button[aria-label="密码箱"]').trigger('click')
    await flushPromises()
    expect(api.showVaultWindow).toHaveBeenCalled()
    expect(wrapper.text()).not.toContain('设置主密码')
    expect(store.todos).toHaveLength(0)
  })

  it('排期弹层同时只展开一条内容', async () => {
    store.todos.push(
      { id: 'i1', title: '待排期一', description: '', date: null, time: null, repeat: 'none', color: null, done: false, parentId: null, createdAt: 1, updatedAt: 1 },
      { id: 'i2', title: '待排期二', description: '', date: null, time: null, repeat: 'none', color: null, done: false, parentId: null, createdAt: 2, updatedAt: 2 },
    )
    const wrapper = mount(App)
    await wrapper.find('.bottombar button[aria-label="收集箱"]').trigger('click')

    const buttons = wrapper.findAll('.drawer .schedule-btn')
    await buttons[0].trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.date-pop')).toHaveLength(1)

    await buttons[1].trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.date-pop')).toHaveLength(1)
    expect(wrapper.findAll('.inbox-item')[1].classes()).toContain('schedule-open')
  })

  it('收集箱可连续添加多条无日期待办', async () => {
    const wrapper = mount(App)
    await wrapper.find('.bottombar button[aria-label="收集箱"]').trigger('click')
    await wrapper.find('.inbox-add').trigger('click')

    const input = wrapper.find('.inbox-composer input')
    await input.setValue('收集项一')
    await input.trigger('keydown.enter')
    await flushPromises()
    await input.setValue('收集项二')
    await input.trigger('keydown.enter')
    await flushPromises()

    expect(store.todos.filter((t) => t.date === null).map((t) => t.title)).toEqual(['收集项一', '收集项二'])
    expect(wrapper.find('.inbox-composer input').exists()).toBe(true)
  })

  it('收集箱待办点击排到后弹日期插件，可选日期并排期', async () => {
    store.todos.push({ id: 'i1', title: '待排期', description: '', date: null, time: null, repeat: 'none', color: null, done: false, parentId: null, createdAt: 1, updatedAt: 1 })
    const wrapper = mount(App)
    await wrapper.find('.bottombar button[aria-label="收集箱"]').trigger('click')

    expect(wrapper.find('.drawer input[type="date"]').exists()).toBe(false)
    await wrapper.find('.drawer .schedule-btn').trigger('click')
    await flushPromises()
    expect(wrapper.find('.drawer input[type="date"]').exists()).toBe(true)

    await wrapper.find('.drawer input[type="date"]').setValue('2026-12-01')
    await wrapper.find('.date-pop button.primary').trigger('click')
    await flushPromises()

    expect(store.todos.find((t) => t.id === 'i1')?.date).toBe('2026-12-01')
    expect(store.todos.filter((t) => t.date === null)).toHaveLength(0)
    expect(wrapper.find('.date-pop').exists()).toBe(false)
  })

  it('标题栏 AI 周报按钮唤起独立窗口，不在主窗口内渲染弹窗', async () => {
    const wrapper = mount(App)
    await wrapper.find('.topbar button[aria-label="AI 周报"]').trigger('click')
    await flushPromises()

    expect(api.showAIWindow).toHaveBeenCalled()
    expect(wrapper.text()).not.toContain('选择周期生成周报')
  })

  it('拖动浮窗透明度即时广播给浮窗，取消时回滚', async () => {
    const wrapper = mount(App)
    await wrapper.find('button[aria-label="设置"]').trigger('click')
    const settings = wrapper.findComponent(Settings)

    const range = settings.find('input[type="range"]')
    await range.setValue('0.45')
    await flushPromises()
    expect(api.previewFloatingOpacity).toHaveBeenCalledWith(0.45)

    await settings.find('.set-head button').trigger('click')
    await flushPromises()
    expect(api.previewFloatingOpacity).toHaveBeenLastCalledWith(defaultSettings().floatingOpacity)
  })

  it('切换悬浮窗样式即时广播给浮窗，取消时回滚', async () => {
    const wrapper = mount(App)
    await wrapper.find('button[aria-label="设置"]').trigger('click')
    const settings = wrapper.findComponent(Settings)

    expect(settings.findAll('.float-style-card')).toHaveLength(6)
    expect(settings.find('.float-style-card.active').attributes('data-style')).toBe('dynamic')

    await settings.find('.float-style-card[data-style="rings"]').trigger('click')
    await flushPromises()
    expect(store.settings.floatingStyle).toBe('rings')
    expect(api.previewFloatingStyle).toHaveBeenCalledWith('rings')
    expect(settings.find('.float-style-card.active').attributes('data-style')).toBe('rings')

    await settings.find('.set-head button').trigger('click')
    await flushPromises()
    expect(store.settings.floatingStyle).toBe(defaultSettings().floatingStyle)
    expect(api.previewFloatingStyle).toHaveBeenLastCalledWith(defaultSettings().floatingStyle)
  })

  it('收到 xqnote:open-settings 事件时打开设置', async () => {
    const wrapper = mount(App)
    expect(wrapper.findComponent(Settings).exists()).toBe(false)

    window.dispatchEvent(new CustomEvent('xqnote:open-settings'))
    await flushPromises()
    expect(wrapper.findComponent(Settings).exists()).toBe(true)
    wrapper.unmount()
  })

  it('设置修改即时预览，取消时回滚', async () => {
    const wrapper = mount(App)
    await wrapper.find('button[aria-label="设置"]').trigger('click')

    const settings = wrapper.findComponent(Settings)
    expect(settings.exists()).toBe(true)
    await settings.findAll('select')[0].setValue('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    await settings.findAll('select')[1].setValue('violet')
    expect(document.documentElement.dataset.skin).toBe('violet')

    await settings.find('.set-head button').trigger('click')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(document.documentElement.dataset.skin).toBe('mint')
  })

  it('单击标题打开详情，可编辑描述与重复策略', async () => {
    store.todos.push({
      id: 'p1', title: '父任务', description: '', date: today, time: null, repeat: 'none',
      color: null, done: false, parentId: null, createdAt: 1, updatedAt: 1,
    })
    const wrapper = mount(App)
    await wrapper.find('.todo-item .title').trigger('click')

    const detail = wrapper.findComponent(TodoDetail)
    expect(detail.exists()).toBe(true)
    await detail.find('textarea').setValue('详细说明')
    await detail.find('select').setValue('weekly')
    await detail.find('button.primary').trigger('click')
    await flushPromises()

    expect(store.todos[0].description).toBe('详细说明')
    expect(store.todos[0].repeat).toBe('weekly')
    expect(wrapper.findComponent(TodoDetail).exists()).toBe(false)
  })
})
