/**
 * 跨窗口数据同步：每个 Tauri 窗口是独立 WebView，各自有一份 store 内存态。
 * 写入方广播事件（携带自身 label），其他窗口收到后从磁盘重载，避免自己重载打断编辑。
 */

let currentLabel: string | null = null

function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

async function getLabel(): Promise<string | null> {
  if (!isTauri()) return null
  if (currentLabel) return currentLabel
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    currentLabel = getCurrentWindow().label
    return currentLabel
  } catch {
    return null // 浏览器预览无窗口对象
  }
}

/** 数据变更后调用：通知其他窗口刷新，不通知自己 */
export async function notifyStoreChanged(): Promise<void> {
  try {
    const label = await getLabel()
    if (!label) return
    const { emit } = await import('@tauri-apps/api/event')
    await emit('xqnote:store-changed', label)
  } catch {
    // 浏览器预览 / 事件不可用：本窗口内存态已更新，忽略
  }
}

/** 在每个窗口启动时绑定：收到其他窗口的变更事件后执行刷新回调 */
export async function bindStoreSync(onRemoteChange: () => void): Promise<void> {
  if (!isTauri()) return
  try {
    const label = await getLabel()
    if (!label) return
    const { listen } = await import('@tauri-apps/api/event')
    await listen<string>('xqnote:store-changed', (event) => {
      if (event.payload === label) return
      onRemoteChange()
    })
  } catch {
    // 浏览器预览：多窗口同步不适用
  }
}
