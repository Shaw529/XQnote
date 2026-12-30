import { computed, reactive } from 'vue'
import * as api from '../api'
import type { UpdateInfo } from '../types'

const LAST_CHECKED_KEY = 'xqnote:update:last-checked'
const DISMISSED_KEY = 'xqnote:update:dismissed-version'

export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
export const UPDATE_INITIAL_DELAY_MS = 2000

function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
  } catch { /* 存储不可用时仅保留内存状态 */ }
}

export const updateStore = reactive({
  checking: false,
  info: null as UpdateInfo | null,
  error: '',
  lastCheckedAt: Number(readStorage(LAST_CHECKED_KEY)) || 0,
  dismissedVersion: readStorage(DISMISSED_KEY) || '',
  currentVersion: '',
})

/** 发现新版本且用户未忽略该版本时显示提示条 */
export const updateAvailable = computed(
  () => !!updateStore.info?.hasUpdate && updateStore.info.latestVersion !== updateStore.dismissedVersion,
)

/** 把后端错误码映射为 i18n key */
export function updateErrorKey(raw: unknown): string {
  const code = String(raw ?? '').replace(/^Error:\s*/i, '').trim()
  if (code === 'update_network') return 'updateNetworkError'
  if (code === 'update_rate_limited') return 'updateRateLimited'
  if (code === 'update_http') return 'updateHttpError'
  if (code === 'update_parse') return 'updateParseError'
  return 'updateCheckFailed'
}

export async function loadCurrentVersion(): Promise<string> {
  try {
    const version = await api.getAppVersion()
    updateStore.currentVersion = version
    return version
  } catch {
    return updateStore.currentVersion
  }
}

let pending: Promise<UpdateInfo | null> | null = null

export async function checkForUpdates(opts: { force?: boolean } = {}): Promise<UpdateInfo | null> {
  const force = !!opts.force
  if (pending) return pending
  const now = Date.now()
  if (!force && updateStore.info && now - updateStore.lastCheckedAt < UPDATE_CHECK_INTERVAL_MS) {
    return updateStore.info
  }
  updateStore.checking = true
  if (force) updateStore.error = ''
  pending = (async () => {
    try {
      const info = await api.checkUpdate()
      updateStore.info = info
      updateStore.currentVersion = info.currentVersion || updateStore.currentVersion
      updateStore.lastCheckedAt = Date.now()
      updateStore.error = ''
      writeStorage(LAST_CHECKED_KEY, String(updateStore.lastCheckedAt))
      return info
    } catch (e) {
      // 自动检查失败保持静默，手动检查才展示错误
      updateStore.error = force ? String(e) : ''
      if (force) updateStore.lastCheckedAt = Date.now()
      return null
    } finally {
      updateStore.checking = false
      pending = null
    }
  })()
  return pending
}

export function dismissUpdate(): void {
  const latest = updateStore.info?.latestVersion
  if (!latest) return
  updateStore.dismissedVersion = latest
  writeStorage(DISMISSED_KEY, latest)
}

let initTimer: ReturnType<typeof setTimeout> | null = null

/** 主窗口启动后延迟发起一次自动检查（24 小时内不重复请求） */
export function initUpdateCheck(): void {
  if (initTimer) return
  initTimer = setTimeout(() => {
    initTimer = null
    void checkForUpdates({ force: false })
  }, UPDATE_INITIAL_DELAY_MS)
}

/** 仅测试用：重置内存状态，避免用例间串扰 */
export function resetUpdateStoreForTests(): void {
  if (initTimer) {
    clearTimeout(initTimer)
    initTimer = null
  }
  pending = null
  updateStore.checking = false
  updateStore.info = null
  updateStore.error = ''
  updateStore.lastCheckedAt = 0
  updateStore.dismissedVersion = ''
  updateStore.currentVersion = ''
}
