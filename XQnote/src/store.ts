import { computed, reactive } from 'vue'
import * as api from './api'
import { defaultSettings, makeTodo } from './types'
import type { Todo, AppSettings } from './types'
import { todayStr } from './utils/date'
import { applyLanguage } from './i18n'
import type { ParsedLine } from './utils/import'
import { parsedToTodo } from './utils/import'
import { notifyStoreChanged } from './utils/windowSync'

/** 本窗口的响应式 store；多窗口之间通过 windowSync 事件保持一致 */
export const store = reactive({
  todos: [] as Todo[],
  settings: defaultSettings() as AppSettings,
  loaded: false,
  today: todayStr(),
})

function normalize(raw: Partial<Todo>): Todo {
  return { ...makeTodo(), ...raw } as Todo
}

export const actions = {
  /** 从磁盘重载本窗口内存态（供启动与其他窗口变更时调用） */
  async syncFromDisk() {
    const data = await api.loadAll()
    store.todos = (data.todos ?? []).map(normalize)
    store.settings = { ...defaultSettings(), ...(data.settings ?? {}) } as AppSettings
    store.today = todayStr()
    store.loaded = true
    applyTheme()
    applyLanguage(store.settings.language)
  },

  async init() {
    await actions.syncFromDisk()
    await actions.autoDefer()
  },

  async addTodo(title: string, date: string | null, extra: Partial<Todo> = {}) {
    const todo = makeTodo({ title, date, ...extra })
    store.todos.push(todo)
    await persist(todo)
    return todo
  },

  async addSubTodo(parent: Todo, title: string) {
    const child = await api.addSubTodo(parent.id, title)
    store.todos.push(child)
    await notifyStoreChanged()
    return child
  },

  async update(todo: Todo) {
    todo.updatedAt = Date.now()
    await persist(todo)
  },

  async toggleDone(todo: Todo) {
    todo.done = !todo.done
    todo.updatedAt = Date.now()
    await persist(todo)
  },

  /** 批量设置完成状态（总览批量操作），只广播一次 */
  async batchDone(todos: Todo[], done: boolean) {
    for (const t of todos) {
      t.done = done
      t.updatedAt = Date.now()
      await api.saveTodo(t)
    }
    await notifyStoreChanged()
  },

  async remove(todo: Todo) {
    const ids = new Set([todo.id, ...store.todos.filter((t) => t.parentId === todo.id).map((t) => t.id)])
    store.todos = store.todos.filter((t) => !ids.has(t.id))
    await api.deleteTodo(todo.id, todo.date)
    await notifyStoreChanged()
  },

  /** 改期：父待办与其子待办同步迁移；Rust 侧会清理旧分片残留 */
  async moveTodo(todo: Todo, date: string | null) {
    todo.date = date
    todo.updatedAt = Date.now()
    await persist(todo)
    for (const child of store.todos.filter((t) => t.parentId === todo.id)) {
      child.date = date
      child.updatedAt = Date.now()
      await persist(child)
    }
  },

  /** 跨天自动延期：昨天及更早的未完成待办顺延到今天（仅当设置开启） */
  async autoDefer() {
    if (!store.settings.autoDefer) return
    for (const t of store.todos) {
      if (!t.done && !t.parentId && t.date && t.date < store.today) {
        await actions.moveTodo(t, store.today)
      }
    }
  },

  async importLines(lines: ParsedLine[], fallbackDate: string | null) {
    const created: Todo[] = []
    for (const line of lines) {
      const t = parsedToTodo(line, fallbackDate)
      store.todos.push(t)
      await persist(t)
      created.push(t)
    }
    return created
  },

  /** 保存设置到 Rust 侧 settings.json，并同步副作用 */
  async updateSettings() {
    await api.saveSettings(store.settings)
    applyTheme()
    applyLanguage(store.settings.language)
    try {
      await api.setAutostart(store.settings.autoStart)
    } catch {
      // 自启插件不可用时不影响其他设置
    }
    await notifyStoreChanged()
  },
}

async function persist(todo: Todo) {
  const saved = await api.saveTodo(todo)
  Object.assign(todo, saved)
  await notifyStoreChanged()
}

export type SortMode = 'time' | 'color'

/** 按完成状态排序：未完成在前 / 完成置底（可配置），可按颜色分组 */
export function sortTodos(list: Todo[], doneAtBottom = true, mode: SortMode = 'time'): Todo[] {
  return [...list].sort((a, b) => {
    if (a.done !== b.done) return doneAtBottom ? (a.done ? 1 : -1) : a.done ? -1 : 1
    if (mode === 'color') {
      const ac = a.color ?? ''
      const bc = b.color ?? ''
      if (ac !== bc) return ac.localeCompare(bc)
    }
    return a.createdAt - b.createdAt
  })
}

/** 选择器 */
export const selectors = {
  byDate: (date: string | null) =>
    computed(() => {
      let list = store.todos.filter((t) => t.date === date && !t.parentId)
      if (!store.settings.showCompleted) list = list.filter((t) => !t.done)
      return sortTodos(list, store.settings.doneAtBottom)
    }),
  childrenOf: (parentId: string) => computed(() => store.todos.filter((t) => t.parentId === parentId)),
  inbox: () =>
    computed(() => {
      let list = store.todos.filter((t) => t.date === null && !t.parentId)
      if (!store.settings.showCompleted) list = list.filter((t) => !t.done)
      return sortTodos(list, store.settings.doneAtBottom)
    }),
}

export function applyTheme() {
  const pref = store.settings.theme
  const dark =
    pref === 'dark' ||
    (pref === 'system' && typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.documentElement.dataset.skin = store.settings.skin || 'mint'
    // 自定义背景：以 CSS 变量挂到 html 上，所有窗口共用同一前端逻辑
    const image = store.settings.backgroundImage
    document.documentElement.style.setProperty('--user-bg-image', image ? `url("${image}")` : 'none')
    document.documentElement.style.setProperty('--bg-overlay', image
      ? `linear-gradient(${dark ? 'rgba(6, 18, 16, 0.55)' : 'rgba(255, 255, 255, 0.5)'}, ${dark ? 'rgba(6, 18, 16, 0.55)' : 'rgba(255, 255, 255, 0.5)'})`
      : 'none')
  }
}
