import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createVaultBlob, serializeVault } from '../utils/vaultCrypto'

const api = vi.hoisted(() => ({
  loadVault: vi.fn(async (): Promise<string | null> => null),
  saveVault: vi.fn(async (_content: string): Promise<void> => undefined),
  clearVault: vi.fn(async (): Promise<void> => undefined),
}))
vi.mock('../api', () => api)

import Vault from './Vault.vue'
import ConfirmDialog from './ConfirmDialog.vue'

const SECRET = 'github: demo / p@ssw0rd-2026'

/** Web Crypto 的 PBKDF2 在线程池中完成，flushPromises 不足以等待，需额外留出时间 */
async function settle() {
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 300))
}

describe('Vault 密码箱组件', () => {
  beforeEach(() => {
    api.loadVault.mockReset().mockResolvedValue(null)
    api.saveVault.mockReset().mockResolvedValue(undefined)
    api.clearVault.mockReset().mockResolvedValue(undefined)
  })

  it('首次使用：弱密码被拦截，设置后直接进入编辑态且落盘无明文', async () => {
    const wrapper = mount(Vault)
    await settle()
    expect(wrapper.text()).toContain('设置主密码')

    const passwords = () => wrapper.findAll('input[type="password"]')
    await passwords()[0].setValue('short')
    await passwords()[1].setValue('short')
    await wrapper.find('form').trigger('submit')
    await settle()
    expect(wrapper.text()).toContain('密码至少 8 位')

    await passwords()[0].setValue('abc12345')
    await passwords()[1].setValue('abc12345')
    await wrapper.find('form').trigger('submit')
    await settle()

    expect(wrapper.find('textarea').exists()).toBe(true)
    expect(api.saveVault).toHaveBeenCalledTimes(1)
    const saved = api.saveVault.mock.calls[0][0]
    expect(saved).toContain('"v":1')
    expect(saved).not.toContain('abc12345')
  })

  it('解锁：错误密码报错，正确密码恢复明文；锁定发出 close 并清空内存', async () => {
    const { blob } = await createVaultBlob('abc12345', SECRET)
    api.loadVault.mockResolvedValue(serializeVault(blob))

    const wrapper = mount(Vault)
    await settle()
    expect(wrapper.text()).toContain('输入主密码')

    await wrapper.find('input[type="password"]').setValue('wrong123')
    await wrapper.find('form').trigger('submit')
    await settle()
    expect(wrapper.text()).toContain('密码错误')

    await wrapper.find('input[type="password"]').setValue('abc12345')
    await wrapper.find('form').trigger('submit')
    await settle()
    const area = wrapper.find('textarea')
    expect(area.exists()).toBe(true)
    expect((area.element as HTMLTextAreaElement).value).toBe(SECRET)

    await wrapper.find('button.primary.small').trigger('click')
    await settle()
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.text()).toContain('输入主密码')
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('独立窗口布局：占满窗口、可拖拽标题栏、无遮罩', async () => {
    const wrapper = mount(Vault)
    await settle()
    expect(wrapper.find('.vault-app').exists()).toBe(true)
    expect(wrapper.find('.vault-head[data-tauri-drag-region]').exists()).toBe(true)
    expect(wrapper.find('.overlay-mask').exists()).toBe(false)
  })

  it('关闭按钮锁定明文并发出 close', async () => {
    const { blob } = await createVaultBlob('abc12345', SECRET)
    api.loadVault.mockResolvedValue(serializeVault(blob))
    const wrapper = mount(Vault)
    await settle()
    await wrapper.find('input[type="password"]').setValue('abc12345')
    await wrapper.find('form').trigger('submit')
    await settle()
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe(SECRET)

    await wrapper.find('button[aria-label="关闭"]').trigger('click')
    await settle()
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(wrapper.find('textarea').exists()).toBe(false)
  })

  it('解锁页虚拟键盘可按字母数字、切换大小写并退格', async () => {
    const { blob } = await createVaultBlob('abc12345', '')
    api.loadVault.mockResolvedValue(serializeVault(blob))
    const wrapper = mount(Vault)
    await settle()

    expect(wrapper.find('.vault-keyboard').exists()).toBe(true)
    const keys = () => wrapper.findAll('.vault-keyboard .vkey')
    const key = (label: string) => keys().find((k) => k.text().trim() === label)!
    await key('a').trigger('click')
    await key('1').trigger('click')
    expect((wrapper.find('input[type="password"]').element as HTMLInputElement).value).toBe('a1')

    await wrapper.find('button[aria-label="大小写"]').trigger('click')
    await key('A').trigger('click')
    expect((wrapper.find('input[type="password"]').element as HTMLInputElement).value).toBe('a1A')

    await wrapper.find('button[aria-label="退格"]').trigger('click')
    expect((wrapper.find('input[type="password"]').element as HTMLInputElement).value).toBe('a1')
  })

  it('静默找回后门：密码框输入圆周率 20 位即解锁并短暂回显主密码', async () => {
    const { blob } = await createVaultBlob('abc12345', SECRET)
    api.loadVault.mockResolvedValue(serializeVault(blob))
    const wrapper = mount(Vault)
    await settle()
    expect(wrapper.text()).not.toContain('忘记主密码')
    expect(wrapper.find('input[type="checkbox"]').exists()).toBe(false)

    await wrapper.find('input[type="password"]').setValue('14159265358979323846')
    await wrapper.find('form').trigger('submit')
    await settle()
    expect(wrapper.text()).toContain('主密码：abc12345')
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe(SECRET)
  })

  it('连续输错 5 次后锁定 30 秒，锁定期间拒绝解锁', async () => {
    const { blob } = await createVaultBlob('abc12345', '')
    api.loadVault.mockResolvedValue(serializeVault(blob))
    const wrapper = mount(Vault)
    await settle()

    for (let i = 0; i < 5; i++) {
      await wrapper.find('input[type="password"]').setValue('wrong123')
      await wrapper.find('form').trigger('submit')
      await settle()
    }
    expect(wrapper.text()).toMatch(/秒后重试/)
    expect(wrapper.find('form button.primary').attributes('disabled')).toBeDefined()
  })

  it('修改密码：验证旧密码后用新密码重新加密，旧密码失效', async () => {
    const { blob } = await createVaultBlob('abc12345', SECRET)
    api.loadVault.mockResolvedValue(serializeVault(blob))
    const wrapper = mount(Vault)
    await settle()
    await wrapper.find('input[type="password"]').setValue('abc12345')
    await wrapper.find('form').trigger('submit')
    await settle()

    const changeBtn = wrapper.findAll('button').find((b) => b.text().includes('修改密码'))!
    await changeBtn.trigger('click')
    const inputs = wrapper.find('.vault-change').findAll('input')
    await inputs[0].setValue('abc12345')
    await inputs[1].setValue('newpass123')
    await inputs[2].setValue('newpass123')
    await wrapper.find('.vault-change').trigger('submit')
    await settle()

    expect(wrapper.text()).toContain('密码已修改')
    const saved = api.saveVault.mock.calls[api.saveVault.mock.calls.length - 1][0]
    expect(saved).not.toContain('newpass123')
    expect(saved).not.toContain(SECRET)

    await wrapper.find('button.primary.small').trigger('click')
    await settle()
    api.loadVault.mockResolvedValue(saved)
    const again = mount(Vault)
    await settle()
    await again.find('input[type="password"]').setValue('abc12345')
    await again.find('form').trigger('submit')
    await settle()
    expect(again.text()).toContain('密码错误')

    await again.find('input[type="password"]').setValue('newpass123')
    await again.find('form').trigger('submit')
    await settle()
    expect((again.find('textarea').element as HTMLTextAreaElement).value).toBe(SECRET)
  })

  it('清空重建：二次确认后删除密文并回到首次设置态', async () => {
    const { blob } = await createVaultBlob('abc12345', '')
    api.loadVault.mockResolvedValue(serializeVault(blob))
    const wrapper = mount(Vault)
    await settle()
    await wrapper.find('input[type="password"]').setValue('abc12345')
    await wrapper.find('form').trigger('submit')
    await settle()

    const clearBtn = wrapper.findAll('button').find((b) => b.text().includes('清空密码箱'))!
    await clearBtn.trigger('click')
    const dialog = wrapper.findComponent(ConfirmDialog)
    expect(dialog.exists()).toBe(true)
    await dialog.vm.$emit('confirm')
    await settle()

    expect(api.clearVault).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('设置主密码')
    expect(wrapper.text()).toContain('密码箱已清空')
  })
})
