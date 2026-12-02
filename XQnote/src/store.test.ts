import { beforeEach, describe, expect, it, vi } from 'vitest'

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
}))

import * as api from './api'
import { actions, selectors, sortTodos, store, applyTheme } from './store'
import { defaultSettings, makeTodo } from './types'
import type { Todo } from './types'
import { applyLanguage, lang, t } from './i18n'

const today = '2026-11-27'

beforeEach(() => {
  store.todos.splice(0, store.todos.length)
  store.settings = defaultSettings()
  store.today = today
  store.loaded = false
  applyLanguage('zh')
  vi.mocked(api.loadAll).mockResolvedValue({ todos: [], settings: {} })
})

describe('store actions', () => {
  it('init 加载数据、补齐字段并应用默认设置', async () => {
    vi.mocked(api.loadAll).mockResolvedValue({
      todos: [{ id: 'a', title: '旧数据', date: today } as Partial<Todo>],
      settings: { theme: 'dark' },
    } as never)
    await actions.init()
    expect(store.loaded).toBe(true)
    expect(store.todos[0].description).toBe('')
    expect(store.todos[0].repeat).toBe('none')
    expect(store.settings.theme).toBe('dark')
    expect(store.settings.autoDefer).toBe(false)
  })

  it('skin 与自定义背景图经 applyTheme 挂到页面', () => {
    store.settings.skin = 'ocean'
    store.settings.backgroundImage = 'data:image/png;base64,AAAA'
    applyTheme()
    expect(document.documentElement.dataset.skin).toBe('ocean')
    expect(document.documentElement.style.getPropertyValue('--user-bg-image')).toContain('data:image/png')
    expect(document.documentElement.style.getPropertyValue('--bg-overlay')).toContain('linear-gradient')

    store.settings.backgroundImage = undefined
    applyTheme()
    expect(document.documentElement.style.getPropertyValue('--user-bg-image')).toBe('none')
    expect(document.documentElement.style.getPropertyValue('--bg-overlay')).toBe('none')
  })

  it('所有皮肤都能应用且不丢失深色基调', () => {
    const skins = ['mint', 'ocean', 'violet', 'sunset', 'mono', 'rose', 'amber', 'forest', 'aurora'] as const
    for (const skin of skins) {
      store.settings.skin = skin
      store.settings.theme = 'dark'
      applyTheme()
      expect(document.documentElement.dataset.skin).toBe(skin)
      expect(document.documentElement.dataset.theme).toBe('dark')
    }
  })

  it('addTodo 写入内存并持久化', async () => {
    const todo = await actions.addTodo('测试', today)
    expect(todo.title).toBe('测试')
    expect(store.todos.some((x) => x.id === todo.id)).toBe(true)
    expect(api.saveTodo).toHaveBeenCalledWith(todo)
  })

  it('toggleDone 切换完成状态并更新时间', async () => {
    const todo = makeTodo({ title: 'x', date: today })
    store.todos.push(todo)
    await actions.toggleDone(todo)
    expect(todo.done).toBe(true)
    expect(api.saveTodo).toHaveBeenCalled()
  })

  it('remove 同时清除子待办并调用删除命令', async () => {
    const parent = makeTodo({ title: '父', date: today })
    const child = makeTodo({ title: '子', date: today, parentId: parent.id })
    store.todos.push(parent, child)
    await actions.remove(parent)
    expect(store.todos).toHaveLength(0)
    expect(api.deleteTodo).toHaveBeenCalledWith(parent.id, today)
  })

  it('moveTodo 改期时同步迁移子待办', async () => {
    const parent = makeTodo({ title: '父', date: today })
    const child = makeTodo({ title: '子', date: today, parentId: parent.id })
    store.todos.push(parent, child)
    await actions.moveTodo(parent, '2026-11-30')
    expect(parent.date).toBe('2026-11-30')
    expect(child.date).toBe('2026-11-30')
    expect(api.saveTodo).toHaveBeenCalledTimes(2)
  })

  it('autoDefer 仅在开关开启时顺延过期未完成待办', async () => {
    const old = makeTodo({ title: '旧', date: '2026-11-01' })
    const done = makeTodo({ title: '已完成', date: '2026-11-01', done: true })
    store.todos.push(old, done)

    await actions.autoDefer()
    expect(old.date).toBe('2026-11-01')

    store.settings.autoDefer = true
    await actions.autoDefer()
    expect(old.date).toBe(today)
    expect(done.date).toBe('2026-11-01')
  })

  it('batchDone 批量设置状态', async () => {
    const a = makeTodo({ title: 'a', date: today })
    const b = makeTodo({ title: 'b', date: today })
    store.todos.push(a, b)
    await actions.batchDone([a, b], true)
    expect(a.done).toBe(true)
    expect(b.done).toBe(true)
  })

  it('importLines 按行创建待办', async () => {
    const created = await actions.importLines(
      [
        { title: '导入1', done: false, date: null, time: null },
        { title: '导入2', done: true, date: today, time: '09:00' },
      ],
      '2026-11-30',
    )
    expect(created).toHaveLength(2)
    expect(created[0].date).toBe('2026-11-30')
    expect(created[1].done).toBe(true)
    expect(store.todos).toHaveLength(2)
  })

  it('importItems 重建父子关系并跳过重复项', async () => {
    store.todos.push(makeTodo({ title: '已有', date: today, time: null }))
    const result = await actions.importItems(
      [
        { title: '已有', done: false, date: today, time: null },
        { title: '父', done: false, date: today, time: null, sourceKey: 'p' },
        { title: '子', done: false, date: today, time: null, sourceKey: 'c', parentKey: 'p' },
      ],
      null,
      { skipDuplicates: true },
    )
    expect(result.skipped).toBe(1)
    expect(result.created.map((t) => t.title)).toEqual(['父', '子'])
    expect(result.created[1].parentId).toBe(result.created[0].id)
    expect(store.todos).toHaveLength(3)
  })

  it('importItems 收集箱条目不使用回退日期', async () => {
    const result = await actions.importItems(
      [{ title: '想法', done: false, date: null, time: null, inbox: true }],
      today,
      { skipDuplicates: false },
    )
    expect(result.created[0].date).toBeNull()
  })

  it('updateSettings 保存设置并同步自启开关', async () => {
    store.settings.autoStart = true
    await actions.updateSettings()
    expect(api.saveSettings).toHaveBeenCalled()
    expect(api.setAutostart).toHaveBeenCalledWith(true)
  })
})

describe('选择器与排序', () => {
  it('sortTodos 完成置底，可配置为完成置顶', () => {
    const undone = makeTodo({ title: '未完成', createdAt: 2 })
    const done = makeTodo({ title: '已完成', done: true, createdAt: 1 })
    expect(sortTodos([done, undone]).map((x) => x.title)).toEqual(['未完成', '已完成'])
    expect(sortTodos([done, undone], false).map((x) => x.title)).toEqual(['已完成', '未完成'])
  })

  it('sortTodos 支持按颜色分组', () => {
    const blue = makeTodo({ title: '蓝', color: '#4f8cff', createdAt: 3 })
    const red = makeTodo({ title: '红', color: '#e0526e', createdAt: 2 })
    const none = makeTodo({ title: '无', createdAt: 1 })
    expect(sortTodos([blue, none, red], true, 'color').map((x) => x.title)).toEqual(['无', '蓝', '红'])
  })

  it('byDate/inbox 按日期过滤并支持隐藏已完成', () => {
    const inDay = makeTodo({ title: '当日', date: today })
    const inBox = makeTodo({ title: '收集箱', date: null })
    const done = makeTodo({ title: '已完成', date: today, done: true })
    store.todos.push(inDay, inBox, done)

    expect(selectors.byDate(today).value.map((x) => x.title)).toEqual(['当日', '已完成'])
    expect(selectors.inbox().value.map((x) => x.title)).toEqual(['收集箱'])

    store.settings.showCompleted = false
    expect(selectors.byDate(today).value.map((x) => x.title)).toEqual(['当日'])
  })
})

describe('i18n', () => {
  it('t 支持插值与中英文切换', () => {
    expect(t('deleteConfirm', { title: 'A' })).toBe('删除「A」？')
    applyLanguage('en')
    expect(lang.value).toBe('en')
    expect(t('deleteConfirm', { title: 'A' })).toBe('Delete "A"?')
  })
})
