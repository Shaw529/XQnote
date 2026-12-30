import { invoke } from '@tauri-apps/api/core'
import type { Todo, AppSettings, FloatingStyle, TimerStateSnapshot, TimerStyle, TimerActive, Repeat, UpdateInfo } from './types'

/** 浏览器预览（非 Tauri）下降级到 localStorage，便于无桌面环境调试与自动化测试 */
const LOCAL_KEY = 'xqnote:preview-data'

interface LocalData {
  todos: Todo[]
  settings: Partial<AppSettings>
}

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

const memoryStorage = new Map<string, string>()

function storageGet(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage.getItem(key)
  } catch { /* 隐私模式下回退内存 */ }
  return memoryStorage.get(key) ?? null
}

function storageSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value)
      return
    }
  } catch { /* 隐私模式下回退内存 */ }
  memoryStorage.set(key, value)
}

function storageRemove(key: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key)
      return
    }
  } catch { /* 隐私模式下回退内存 */ }
  memoryStorage.delete(key)
}

function readLocal(): LocalData {
  try {
    const raw = storageGet(LOCAL_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<LocalData>
      return { todos: parsed.todos ?? [], settings: parsed.settings ?? {} }
    }
  } catch { /* 损坏数据按空处理 */ }
  return { todos: [], settings: {} }
}

function writeLocal(data: LocalData): void {
  storageSet(LOCAL_KEY, JSON.stringify(data))
}

export async function loadAll(): Promise<{ todos: Todo[]; settings: Partial<AppSettings> }> {
  if (!isTauri()) {
    const data = readLocal()
    return { todos: data.todos, settings: data.settings }
  }
  return invoke('load_all')
}

export async function saveTodo(todo: Todo): Promise<Todo> {
  if (!isTauri()) {
    const data = readLocal()
    const i = data.todos.findIndex((t) => t.id === todo.id)
    if (i >= 0) data.todos[i] = todo
    else data.todos.push(todo)
    writeLocal(data)
    return todo
  }
  return invoke('save_todo', { todo })
}

let localSeq = 0

/** 子待办专用追加：服务端/本地生成唯一 id，只追加不覆盖 */
export async function addSubTodo(parentId: string, title: string): Promise<Todo> {
  if (!isTauri()) {
    const data = readLocal()
    const parent = data.todos.find((t) => t.id === parentId)
    const now = Date.now()
    const child: Todo = {
      id: `sub-${now}-${++localSeq}`,
      title: title.trim(),
      description: '',
      date: parent?.date ?? null,
      time: null,
      repeat: 'none',
      color: null,
      done: false,
      parentId,
      createdAt: now,
      updatedAt: now,
    }
    data.todos.push(child)
    writeLocal(data)
    return child
  }
  return invoke('add_sub_todo', { parentId, title })
}

/** AI 规划确认后批量创建待办（父+子一次写入，已存在的 id 不会覆盖） */
export async function createPlanTodos(todos: Todo[]): Promise<Todo[]> {
  if (!isTauri()) {
    if (!todos.length) return []
    const data = readLocal()
    const existing = new Set(data.todos.map((t) => t.id))
    const added: Todo[] = []
    for (const todo of todos) {
      if (existing.has(todo.id)) continue
      existing.add(todo.id)
      data.todos.push(todo)
      added.push(todo)
    }
    if (added.length) writeLocal(data)
    return added
  }
  return invoke('create_plan_todos', { todos })
}

export async function deleteTodo(id: string, date: string | null): Promise<void> {
  if (!isTauri()) {
    const data = readLocal()
    data.todos = data.todos.filter((t) => t.id !== id && t.parentId !== id)
    writeLocal(data)
    return
  }
  return invoke('delete_todo', { id, date })
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  if (!isTauri()) {
    const data = readLocal()
    data.settings = { ...settings }
    writeLocal(data)
    return
  }
  return invoke('save_settings', { settings })
}

export async function dataDir(): Promise<string> {
  if (!isTauri()) return '浏览器预览模式（数据保存在 localStorage）'
  return invoke('data_dir')
}

export async function changeDataDir(newDir: string): Promise<void> {
  if (!isTauri()) {
    const data = readLocal()
    data.settings = { ...data.settings, previewDataDir: newDir }
    writeLocal(data)
    return
  }
  return invoke('change_data_dir', { newDir })
}

export async function setAutostart(enabled: boolean): Promise<void> {
  if (!isTauri()) return
  return invoke('set_autostart', { enabled })
}

export type ExportFormat = 'md' | 'csv' | 'html' | 'txt'

export async function exportTodos(fmt: ExportFormat, from?: string | null, to?: string | null): Promise<string> {
  if (!isTauri()) {
    const { todos } = readLocal()
    const rows = todos
      .filter((t) => !t.date || ((!from || t.date >= from) && (!to || t.date <= to)))
      .map((t) => `- [${t.done ? 'x' : ' '}] ${t.title} (${t.date ?? '收集箱'})`)
      .join('\n')
    return `预览导出（${fmt}）\n${rows}`
  }
  return invoke('export_todos', { fmt, from: from ?? null, to: to ?? null })
}

export async function aiReport(baseUrl: string, apiKey: string, model: string, prompt: string): Promise<string> {
  if (!isTauri()) throw new Error('浏览器预览模式不支持 AI 周报，请在桌面端使用')
  return invoke('ai_report', { baseUrl, apiKey, model, prompt })
}

export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface AiModel {
  id: string
  label: string
}

/** 拉取当前协议下账号可用的模型列表 */
export async function aiListModels(
  protocol: string,
  baseUrl: string,
  apiKey: string,
  sessionId: string,
): Promise<AiModel[]> {
  if (!isTauri()) throw new Error('浏览器预览模式不支持加载模型，请在桌面端使用')
  return invoke('ai_list_models', { protocol, baseUrl: baseUrl.replace(/\/$/, ''), apiKey, sessionId })
}

/** 流式 AI 对话：Rust 按协议逐块推送 delta，前端在这里拼给调用方 */
export async function aiChatStream(
  protocol: string,
  messages: ChatMessage[],
  baseUrl: string,
  apiKey: string,
  model: string,
  sessionId: string,
  onDelta: (delta: string) => void,
): Promise<void> {
  if (!isTauri()) throw new Error('浏览器预览模式不支持 AI 对话，请在桌面端使用')
  const { Channel, invoke: tauriInvoke } = await import('@tauri-apps/api/core')
  const channel = new Channel<string>()
  channel.onmessage = (msg) => onDelta(msg)
  await tauriInvoke('ai_chat_stream', {
    protocol,
    baseUrl: baseUrl.replace(/\/$/, ''),
    apiKey,
    model,
    messages,
    sessionId,
    onChunk: channel,
  })
}

export async function testAiConnection(
  protocol: string,
  baseUrl: string,
  apiKey: string,
  model: string,
  sessionId: string,
): Promise<string> {
  if (!isTauri()) throw new Error('浏览器预览模式不支持连通性测试，请在桌面端使用')
  return invoke('ai_test_connection', { protocol, baseUrl, apiKey, model, sessionId })
}

/** 唤起主窗口（与托盘菜单共用 Rust 侧逻辑，含最小化还原） */
export async function showMainWindow(): Promise<void> {
  if (!isTauri()) return
  return invoke('show_main_window')
}

/** 唤起独立总览窗口（预览环境退化为新标签页） */
export async function showOverviewWindow(): Promise<void> {
  if (!isTauri()) {
    try {
      window.open('/?window=overview', '_blank')
    } catch { /* 浏览器预览忽略 */ }
    return
  }
  return invoke('show_overview_window')
}

/** 唤起独立 AI 周报对话窗口（标题栏按钮；预览环境退化为新标签页） */
export async function showAIWindow(): Promise<void> {
  if (!isTauri()) {
    try {
      window.open('/?window=ai', '_blank')
    } catch { /* 浏览器预览忽略 */ }
    return
  }
  return invoke('show_ai_window')
}

/** 唤起独立密码箱窗口（预览环境退化为新标签页） */
export async function showVaultWindow(): Promise<void> {
  if (!isTauri()) {
    try {
      window.open('/?window=vault', '_blank')
    } catch { /* 浏览器预览忽略 */ }
    return
  }
  return invoke('show_vault_window')
}

export interface FloatingMenuState {
  style: FloatingStyle
  onTop: boolean
  opacity: number
}

/** 在悬浮球上弹出原生右键菜单；当前状态用于回显勾选项 */
export async function showFloatingMenu(state: FloatingMenuState): Promise<void> {
  if (!isTauri()) return
  return invoke('show_floating_menu', {
    style: state.style,
    onTop: state.onTop,
    opacity: state.opacity,
  })
}

/** 设置页拖动透明度时实时预览：广播给浮窗窗口，无需等保存落盘 */
export async function previewFloatingOpacity(opacity: number): Promise<void> {
  if (!isTauri()) return
  try {
    const { emit } = await import('@tauri-apps/api/event')
    await emit('xqnote:floating-opacity', opacity)
  } catch { /* 预览环境忽略 */ }
}

/** 设置页切换悬浮样式时实时预览：广播给浮窗窗口，无需等保存落盘 */
export async function previewFloatingStyle(style: FloatingStyle): Promise<void> {
  if (!isTauri()) return
  try {
    const { emit } = await import('@tauri-apps/api/event')
    await emit('xqnote:floating-style', style)
  } catch { /* 预览环境忽略 */ }
}

export async function notify(title: string, body: string): Promise<void> {
  if (!isTauri()) return
  return invoke('notify', { title, body })
}

// ---------------------------------------------------------------------------
// 计时器（专注 / 倒计时）：状态由 Rust 引擎统一维护并广播给各窗口
// ---------------------------------------------------------------------------

function previewTimerSnapshot(): TimerStateSnapshot {
  const total = 25 * 60
  return {
    style: 'capsule',
    active: 'focus',
    focus: {
      phase: 'work', workMinutes: 25, breakMinutes: 5,
      remainingSecs: total, totalSecs: total, running: false, started: false,
    },
    countdown: {
      name: '', repeat: 'none', targetMs: 0,
      remainingSecs: 0, totalSecs: 0, running: false, finished: false, started: false,
    },
  }
}

function requireTauriTimer(): void {
  if (!isTauri()) throw new Error('preview')
}

export async function getTimerState(): Promise<TimerStateSnapshot> {
  if (!isTauri()) return previewTimerSnapshot()
  return invoke('timer_state')
}
export async function timerFocusStart(workMinutes: number, breakMinutes: number): Promise<TimerStateSnapshot> {
  requireTauriTimer()
  return invoke('timer_focus_start', { workMinutes, breakMinutes })
}
export async function timerFocusToggle(): Promise<TimerStateSnapshot> {
  requireTauriTimer()
  return invoke('timer_focus_toggle')
}
export async function timerFocusReset(): Promise<TimerStateSnapshot> {
  requireTauriTimer()
  return invoke('timer_focus_reset')
}
export async function timerCountdownStart(name: string, targetMs: number, repeat: Repeat): Promise<TimerStateSnapshot> {
  requireTauriTimer()
  return invoke('timer_countdown_start', { name, targetMs, repeat })
}
export async function timerCountdownToggle(): Promise<TimerStateSnapshot> {
  requireTauriTimer()
  return invoke('timer_countdown_toggle')
}
export async function timerCountdownStop(): Promise<TimerStateSnapshot> {
  requireTauriTimer()
  return invoke('timer_countdown_stop')
}
/** 计时浮窗点击：暂停/继续当前活动计时（专注空闲时直接开始） */
export async function timerToggle(): Promise<TimerStateSnapshot> {
  requireTauriTimer()
  return invoke('timer_toggle')
}
export async function timerSetStyle(style: TimerStyle): Promise<TimerStateSnapshot> {
  requireTauriTimer()
  return invoke('timer_set_style', { style })
}
export async function timerShowWindow(): Promise<void> {
  if (!isTauri()) return
  return invoke('timer_show_window')
}
export async function timerHideWindow(): Promise<void> {
  if (!isTauri()) return
  return invoke('timer_hide_window')
}

export interface TimerMenuState {
  style: TimerStyle
  active: TimerActive
  running: boolean
  finished: boolean
  started: boolean
}

/** 计时浮窗右键原生菜单（暂停/继续、重置/结束、样式、打开主窗、隐藏） */
export async function showTimerMenu(state: TimerMenuState): Promise<void> {
  if (!isTauri()) return
  return invoke('show_timer_menu', { ...state })
}

// ---------------------------------------------------------------------------
// 密码箱：只传输/存储前端加密后的密文，密码与明文绝不经过这里
// ---------------------------------------------------------------------------

const VAULT_LOCAL_KEY = 'xqnote:preview-vault'

export async function loadVault(): Promise<string | null> {
  if (!isTauri()) return storageGet(VAULT_LOCAL_KEY)
  return invoke('vault_load')
}

export async function saveVault(content: string): Promise<void> {
  if (!isTauri()) {
    storageSet(VAULT_LOCAL_KEY, content)
    return
  }
  return invoke('vault_save', { content })
}

export async function clearVault(): Promise<void> {
  if (!isTauri()) {
    storageRemove(VAULT_LOCAL_KEY)
    return
  }
  return invoke('vault_clear')
}

// ---------------------------------------------------------------------------
// 版本更新检查（GitHub Releases）
// ---------------------------------------------------------------------------

const PREVIEW_VERSION = '1.1.0'

export async function getAppVersion(): Promise<string> {
  if (!isTauri()) return PREVIEW_VERSION
  return invoke('app_version')
}

export async function checkUpdate(): Promise<UpdateInfo> {
  if (!isTauri()) {
    return {
      currentVersion: PREVIEW_VERSION,
      latestVersion: PREVIEW_VERSION,
      hasUpdate: false,
      releaseName: `XQnote v${PREVIEW_VERSION}`,
      releaseNotes: '',
      releaseUrl: 'https://github.com/Shaw529/XQnote/releases',
      downloadUrl: null,
      publishedAt: '',
      assets: [],
    }
  }
  return invoke('check_update')
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!isTauri()) {
    if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener,noreferrer')
    return
  }
  return invoke('plugin:opener|open_url', { url })
}
