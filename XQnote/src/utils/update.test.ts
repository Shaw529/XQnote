import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateInfo } from '../types'

const mocks = vi.hoisted(() => ({
  checkUpdate: vi.fn(),
  getAppVersion: vi.fn(),
}))

vi.mock('../api', () => ({
  checkUpdate: mocks.checkUpdate,
  getAppVersion: mocks.getAppVersion,
}))

import {
  UPDATE_CHECK_INTERVAL_MS,
  checkForUpdates,
  dismissUpdate,
  loadCurrentVersion,
  resetUpdateStoreForTests,
  updateAvailable,
  updateErrorKey,
  updateStore,
} from './update'

function info(overrides: Partial<UpdateInfo> = {}): UpdateInfo {
  return {
    currentVersion: '1.0.2',
    latestVersion: '1.2.0',
    hasUpdate: true,
    releaseName: 'XQnote v1.2.0',
    releaseNotes: '更新说明',
    releaseUrl: 'https://github.com/Shaw529/XQnote/releases/tag/v1.2.0',
    downloadUrl: 'https://github.com/Shaw529/XQnote/releases/download/v1.2.0/XQnote_1.2.0_x64-setup.exe',
    publishedAt: '2026-12-20T00:00:00Z',
    assets: [],
    ...overrides,
  }
}

describe('update 更新检查状态', () => {
  beforeEach(() => {
    resetUpdateStoreForTests()
    mocks.checkUpdate.mockReset()
    mocks.getAppVersion.mockReset()
    localStorage.clear()
  })

  it('发现新版本并允许忽略当前版本', async () => {
    mocks.checkUpdate.mockResolvedValue(info())
    await checkForUpdates({ force: true })
    expect(updateStore.info?.latestVersion).toBe('1.2.0')
    expect(updateStore.currentVersion).toBe('1.0.2')
    expect(updateAvailable.value).toBe(true)

    dismissUpdate()
    expect(updateAvailable.value).toBe(false)
    expect(localStorage.getItem('xqnote:update:dismissed-version')).toBe('1.2.0')
  })

  it('24 小时冷却内自动检查不重复请求，force 可绕过', async () => {
    mocks.checkUpdate.mockResolvedValue(info())
    await checkForUpdates()
    await checkForUpdates()
    expect(mocks.checkUpdate).toHaveBeenCalledTimes(1)

    await checkForUpdates({ force: true })
    expect(mocks.checkUpdate).toHaveBeenCalledTimes(2)
    expect(updateStore.lastCheckedAt).toBeGreaterThan(0)
  })

  it('已有结果但超过间隔后会再次检查', async () => {
    mocks.checkUpdate.mockResolvedValue(info())
    await checkForUpdates()
    updateStore.lastCheckedAt = Date.now() - UPDATE_CHECK_INTERVAL_MS - 1
    await checkForUpdates()
    expect(mocks.checkUpdate).toHaveBeenCalledTimes(2)
  })

  it('自动检查失败静默，手动检查记录错误', async () => {
    mocks.checkUpdate.mockRejectedValueOnce(new Error('update_network'))
    const auto = await checkForUpdates()
    expect(auto).toBeNull()
    expect(updateStore.error).toBe('')

    mocks.checkUpdate.mockRejectedValueOnce(new Error('update_rate_limited'))
    const manual = await checkForUpdates({ force: true })
    expect(manual).toBeNull()
    expect(updateStore.error).toContain('update_rate_limited')
  })

  it('错误码映射为本地化文案键', () => {
    expect(updateErrorKey('update_network')).toBe('updateNetworkError')
    expect(updateErrorKey('update_rate_limited')).toBe('updateRateLimited')
    expect(updateErrorKey('update_http')).toBe('updateHttpError')
    expect(updateErrorKey('update_parse')).toBe('updateParseError')
    expect(updateErrorKey('something-else')).toBe('updateCheckFailed')
  })

  it('加载当前版本号', async () => {
    mocks.getAppVersion.mockResolvedValue('1.0.2')
    await loadCurrentVersion()
    expect(updateStore.currentVersion).toBe('1.0.2')
  })
})
