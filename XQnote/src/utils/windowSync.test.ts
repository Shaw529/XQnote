import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  emit: vi.fn(async (_event: string, _payload?: unknown): Promise<void> => undefined),
  listen: vi.fn(async (_event: string, _cb: (e: { payload: string }) => void): Promise<void> => undefined),
}))
vi.mock('@tauri-apps/api/event', () => m)
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'main' }) }))

import { bindStoreSync, notifyStoreChanged } from './windowSync'

describe('跨窗口数据同步', () => {
  beforeEach(() => {
    ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}
    m.emit.mockClear()
    m.listen.mockClear()
  })

  it('写入后广播携带自身窗口 label 的事件', async () => {
    await notifyStoreChanged()
    expect(m.emit).toHaveBeenCalledWith('xqnote:store-changed', 'main')
  })

  it('只响应其他窗口的变更，忽略自己发出的事件', async () => {
    const callback = vi.fn()
    await bindStoreSync(callback)
    expect(m.listen).toHaveBeenCalledWith('xqnote:store-changed', expect.any(Function))

    const handler = m.listen.mock.calls[0][1]
    handler({ payload: 'floating' })
    expect(callback).toHaveBeenCalledTimes(1)
    handler({ payload: 'main' })
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('浏览器预览（无 Tauri IPC）不注册也不广播事件', async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__
    await notifyStoreChanged()
    await bindStoreSync(vi.fn())
    expect(m.emit).not.toHaveBeenCalled()
    expect(m.listen).not.toHaveBeenCalled()
  })
})
