import { reactive } from 'vue'
import * as api from '../api'
import type { TimerStateSnapshot } from '../types'

/** 各窗口共享的计时器快照（由 Rust 引擎的 timer-state 事件驱动） */
export const timerStore = reactive<{
  snapshot: TimerStateSnapshot | null
}>({ snapshot: null })

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export function applyTimerSnapshot(next: TimerStateSnapshot | null | undefined): void {
  if (!next || !next.focus || !next.countdown) return
  timerStore.snapshot = next
}

let wired = false
let unlisten: (() => void) | null = null

/** 拉取一次初始快照并监听广播；重复调用安全（同一窗口只订阅一次） */
export async function initTimerSync(): Promise<void> {
  if (wired) return
  wired = true
  try {
    if (typeof api.getTimerState === 'function') {
      applyTimerSnapshot(await api.getTimerState())
    }
  } catch {
    // 预览 / 存储不可用时保持默认空闲展示
  }
  if (!isTauri()) return
  try {
    const { listen } = await import('@tauri-apps/api/event')
    unlisten = await listen<TimerStateSnapshot>('timer-state', (event) => {
      applyTimerSnapshot(event.payload)
    })
  } catch {
    wired = false
  }
}

export function disposeTimerSync(): void {
  unlisten?.()
  unlisten = null
  wired = false
}
