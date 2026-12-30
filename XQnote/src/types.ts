import { DEFAULT_WEEKLY_PROMPT } from './utils/aiPrompt'

export type Repeat = 'none' | 'daily' | 'weekly' | 'monthly'

export interface Todo {
  id: string
  title: string
  description: string
  date: string | null // 'YYYY-MM-DD'；null = 收集箱
  time: string | null // 'HH:mm'
  repeat: Repeat
  color: string | null
  done: boolean
  parentId: string | null
  createdAt: number
  updatedAt: number
}

export type Skin = 'mint' | 'ocean' | 'violet' | 'sunset' | 'mono' | 'rose' | 'amber' | 'forest' | 'aurora'

export type AiProtocol = 'openai' | 'anthropic' | 'gemini' | 'ollama'

/** 悬浮窗视觉样式：6 种均适配 96×96 透明窗口 */
export type FloatingStyle = 'dynamic' | 'rings' | 'widget' | 'orbit' | 'glyph' | 'pixel'

export const FLOATING_STYLES: FloatingStyle[] = ['dynamic', 'rings', 'widget', 'orbit', 'glyph', 'pixel']

/** 把设置里未知/缺失的样式归一化为默认灵动胶囊 */
export function normalizeFloatingStyle(style: unknown): FloatingStyle {
  return FLOATING_STYLES.includes(style as FloatingStyle) ? (style as FloatingStyle) : 'dynamic'
}

/** 计时浮窗样式：灵动胶囊 / 活动圆环 */
export interface UpdateAsset {
  name: string
  downloadUrl: string
  size: number
}

export interface UpdateInfo {
  currentVersion: string
  latestVersion: string
  hasUpdate: boolean
  releaseName: string
  releaseNotes: string
  releaseUrl: string
  downloadUrl: string | null
  publishedAt: string
  assets: UpdateAsset[]
}

export type TimerStyle = 'capsule' | 'rings'
export type TimerActive = 'focus' | 'countdown'
export type FocusPhase = 'work' | 'break'

export interface FocusTimerState {
  phase: FocusPhase
  workMinutes: number
  breakMinutes: number
  remainingSecs: number
  totalSecs: number
  running: boolean
  started: boolean
}

export interface CountdownTimerState {
  name: string
  repeat: Repeat
  targetMs: number
  remainingSecs: number
  totalSecs: number
  running: boolean
  finished: boolean
  started: boolean
}

export interface TimerStateSnapshot {
  style: TimerStyle
  active: TimerActive
  focus: FocusTimerState
  countdown: CountdownTimerState
}

export function normalizeTimerStyle(style: unknown): TimerStyle {
  return style === 'rings' ? 'rings' : 'capsule'
}

export interface AppSettings {
  theme: 'light' | 'dark' | 'system'
  skin: Skin // 配色皮肤（与浅/深色独立叠加）
  backgroundImage?: string // 自定义背景图 data URL（本地存储，不上传）
  autoDefer: boolean // 自动延期：跨天未完成顺延到今天
  language: 'zh' | 'en'
  aiProtocol?: AiProtocol
  aiBaseUrl?: string
  aiApiKey?: string
  aiModel?: string
  aiModels?: string[] // 已勾选的可用模型
  aiPrompt: string // AI 周报提示词模板，支持 {items}/{from}/{to}
  autoStart: boolean // 开机自启（不弹主界面）
  clickToComplete: boolean // 单击标题直接完成（默认 false=编辑）
  showCompleted: boolean // 显示模式：true 全部，false 仅未完成
  doneAtBottom: boolean // 完成项置底
  floatingOpacity: number // 浮窗透明度 0.3~1
  floatingOnTop: boolean // 浮窗置顶（false=置底显示在桌面）
  floatingStyle?: FloatingStyle // 悬浮窗样式（默认 dynamic 灵动胶囊）
  previewDataDir?: string // 仅浏览器预览模式记录的目录
}

export const COLORS = ['#4f8cff', '#ff8f4f', '#4fc47f', '#e0526e', '#9a6bff', '#4fc3e8']

export const REPEATS: Repeat[] = ['none', 'daily', 'weekly', 'monthly']

export function defaultSettings(): AppSettings {
  return {
    theme: 'system',
    skin: 'mint',
    autoDefer: false,
    language: 'zh',
    aiProtocol: 'openai',
    aiModels: [],
    autoStart: false,
    clickToComplete: false,
    showCompleted: true,
    doneAtBottom: true,
    floatingOpacity: 1,
    floatingOnTop: true,
    floatingStyle: 'dynamic',
    aiPrompt: DEFAULT_WEEKLY_PROMPT,
  }
}

export function makeTodo(partial: Partial<Todo> = {}): Todo {
  const now = Date.now()
  return {
    id: crypto.randomUUID(),
    title: '',
    description: '',
    date: null,
    time: null,
    repeat: 'none',
    color: null,
    done: false,
    parentId: null,
    createdAt: now,
    updatedAt: now,
    ...partial,
  }
}
