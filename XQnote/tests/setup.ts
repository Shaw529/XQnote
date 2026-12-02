import { webcrypto } from 'node:crypto'
import { vi } from 'vitest'

let seq = 0
// 密码箱依赖 Web Crypto；用 Node 的实现补足 subtle/getRandomValues，保留可预测的 randomUUID
vi.stubGlobal('crypto', {
  randomUUID: () => `test-id-${++seq}`,
  getRandomValues: (arr: ArrayBufferView) => webcrypto.getRandomValues(arr as never),
  subtle: webcrypto.subtle,
})

// jsdom / Node 环境可能没有 localStorage，提供一个内存实现供预览降级逻辑使用
if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map<string, string>()
  const memoryStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, String(value)),
    removeItem: (key: string) => void store.delete(key),
    clear: () => store.clear(),
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() { return store.size },
  }
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage, configurable: true })
}

if (!window.matchMedia) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }))
}
