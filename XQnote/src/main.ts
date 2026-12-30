import { createApp, defineComponent, h } from 'vue'
import App from './App.vue'
import Floating from './windows/Floating.vue'
import TimerWidget from './windows/TimerWidget.vue'
import Overview from './windows/Overview.vue'
import Settings from './windows/Settings.vue'
import Pomodoro from './windows/Pomodoro.vue'
import AIChat from './windows/AIChat.vue'
import Vault from './components/Vault.vue'
import { actions, store, applyTheme } from './store'
import { todayStr } from './utils/date'
import { playReminderSound } from './utils/sound'
import { bindStoreSync } from './utils/windowSync'

/** 多窗口共用同一前端 bundle：按 Tauri 窗口 label 选择根组件 */
async function detectWindow(): Promise<string> {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    return getCurrentWindow().label
  } catch {
    return new URLSearchParams(location.search).get('window') ?? 'main'
  }
}

const roots: Record<string, unknown> = {
  main: App,
  floating: Floating,
  timer: TimerWidget,
  overview: Overview,
  settings: Settings,
  pomodoro: Pomodoro,
  ai: AIChat,
  vault: Vault,
}

async function hideCurrentWindow() {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    await getCurrentWindow().hide()
  } catch { /* 浏览器预览环境忽略 */ }
}

async function bootstrap() {
  const label = await detectWindow()
  // 浮窗气泡 / 计时浮窗需要透明底（圆角外露出桌面），在首帧前打标，避免闪现渐变背景
  if (label === 'floating' || label === 'timer') document.documentElement.dataset.window = label
  const Comp = roots[label] ?? App
  // 各子窗口的 ✕ 关闭按钮统一隐藏当前窗口；主窗口 App.vue 不使用 close 事件
  const Root = defineComponent({
    setup: () => () => h(Comp as never, { onClose: () => void hideCurrentWindow() }),
  })
  createApp(Root).mount('#app')

  void actions.init().catch(() => {
    // 存储不可用时仍可只读浏览
    store.loaded = true
  })

  // 其他窗口改动数据后，本窗口从磁盘重载（浮窗数字因此实时更新）
  await bindStoreSync(() => void actions.syncFromDisk())

  await bindGlobalEvents()
}

/** 提醒事件：Rust 负责系统通知，前端补声音 */
async function bindGlobalEvents() {
  try {
    const { listen } = await import('@tauri-apps/api/event')
    await listen('reminder-due', () => playReminderSound())
    await listen('quick-add', () => window.dispatchEvent(new CustomEvent('xqnote:quick-add')))
    await listen('open-settings', () => window.dispatchEvent(new CustomEvent('xqnote:open-settings')))
    await listen('toggle-floating', async () => {
      try {
        const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow')
        const w = await WebviewWindow.getByLabel('floating')
        if (!w) return
        if (await w.isVisible()) await w.hide()
        else await w.show()
      } catch { /* 非 Tauri 环境忽略 */ }
    })
  } catch { /* 浏览器预览环境无 Tauri 事件 */ }
}

/** 0 点自动跳转新一天；跨天延期由 store 处理 */
window.setInterval(() => {
  const today = todayStr()
  if (today !== store.today) {
    store.today = today
    void actions.autoDefer()
  }
}, 30_000)

/** 跟随系统主题 */
if (typeof window.matchMedia === 'function') {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (store.settings.theme === 'system') applyTheme()
  })
}

void bootstrap()
