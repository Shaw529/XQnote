import { describe, expect, it } from 'vitest'
import {
  changePassword,
  CorruptVaultError,
  createVaultBlob,
  encryptIntoBlob,
  hasWebCrypto,
  isPasswordStrong,
  parseVault,
  readVaultBlob,
  recoverPassword,
  RECOVERY_CODE,
  LEGACY_RECOVERY_CODE,
  deriveKey,
  randomNonce,
  encryptText,
  serializeVault,
  verifyRecoveryCode,
  WrongPasswordError,
} from './vaultCrypto'

const SECRET = 'github: demo / p@ssw0rd-2026\n邮箱: me@example.com / 123456'

describe('vaultCrypto 本地加密', () => {
  it('测试环境提供 Web Crypto，强度校验按 ≥8 位且字母+数字', () => {
    expect(hasWebCrypto()).toBe(true)
    expect(isPasswordStrong('abc12345')).toBe(true)
    expect(isPasswordStrong('abcdefgh')).toBe(false)
    expect(isPasswordStrong('12345678')).toBe(false)
    expect(isPasswordStrong('abc123')).toBe(false)
  })

  it('加密后序列化结果不含任何明文，且能正确往返', async () => {
    const { blob } = await createVaultBlob('abc12345', SECRET)
    const raw = serializeVault(blob)
    expect(raw).not.toContain('github')
    expect(raw).not.toContain('p@ssw0rd-2026')
    expect(raw).not.toContain('abc12345')

    const parsed = parseVault(raw)
    expect(parsed.v).toBe(1)
    expect(parsed.kdf.name).toBe('PBKDF2')
    expect(parsed.salt).not.toBe(parsed.nonce)
    const { text } = await readVaultBlob(raw, 'abc12345')
    expect(text).toBe(SECRET)
  })

  it('错误密码抛出 WrongPasswordError 且不泄露正文', async () => {
    const { blob } = await createVaultBlob('abc12345', SECRET)
    await expect(readVaultBlob(serializeVault(blob), 'wrong123')).rejects.toBeInstanceOf(WrongPasswordError)
  })

  it('正文被篡改时抛出 CorruptVaultError', async () => {
    const { blob } = await createVaultBlob('abc12345', SECRET)
    const tampered = { ...blob, cipher: 'AAAAAAAAAAAAAAAAAAAAAA==' }
    await expect(readVaultBlob(tampered, 'abc12345')).rejects.toBeInstanceOf(CorruptVaultError)
  })

  it('结构损坏（非 JSON / 字段缺失）视为 CorruptVaultError', () => {
    expect(() => parseVault('{not json')).toThrow(CorruptVaultError)
    expect(() => parseVault('{"v":1}')).toThrow(CorruptVaultError)
  })

  it('修改密码后旧密码失效、新密码可解锁且内容不变', async () => {
    const { blob } = await createVaultBlob('abc12345', SECRET)
    const { blob: rotated } = await changePassword(serializeVault(blob), 'abc12345', 'newpass123')
    expect(rotated.salt).not.toBe(blob.salt)
    await expect(readVaultBlob(rotated, 'abc12345')).rejects.toBeInstanceOf(WrongPasswordError)
    const { text } = await readVaultBlob(serializeVault(rotated), 'newpass123')
    expect(text).toBe(SECRET)
  })

  it('圆周率 20 位找回码可回显主密码，错误码失败，磁盘上仍无明文密码', async () => {
    expect(RECOVERY_CODE).toBe('14159265358979323846')
    expect(verifyRecoveryCode(`3.${RECOVERY_CODE}`)).toBe(true)
    expect(verifyRecoveryCode(LEGACY_RECOVERY_CODE)).toBe(true)
    expect(verifyRecoveryCode('14159265358979323847')).toBe(false)

    const { blob } = await createVaultBlob('abc12345', SECRET)
    const raw = serializeVault(blob)
    expect(raw).not.toContain('abc12345')
    expect(blob.recovery).toBeDefined()
    expect(await recoverPassword(raw, RECOVERY_CODE)).toBe('abc12345')
    await expect(recoverPassword(raw, '14159265358979323847')).rejects.toBeInstanceOf(WrongPasswordError)
  })

  it('历史错误码加密的找回数据仍可解锁', async () => {
    const { blob } = await createVaultBlob('abc12345', SECRET)
    const salt = new Uint8Array(16)
    crypto.getRandomValues(salt)
    const nonce = randomNonce()
    const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
    blob.recovery = {
      salt: b64(salt),
      nonce: b64(nonce),
      cipher: await encryptText('abc12345', await deriveKey(LEGACY_RECOVERY_CODE, salt), nonce),
    }
    expect(await recoverPassword(serializeVault(blob), LEGACY_RECOVERY_CODE)).toBe('abc12345')
    expect(await recoverPassword(serializeVault(blob), RECOVERY_CODE)).toBe('abc12345')
  })

  it('修改密码后找回数据同步更新，旧密码不再被回显', async () => {
    const { blob } = await createVaultBlob('abc12345', SECRET)
    const { blob: rotated } = await changePassword(serializeVault(blob), 'abc12345', 'newpass123')
    expect(await recoverPassword(rotated, RECOVERY_CODE)).toBe('newpass123')
    expect(await recoverPassword(rotated, RECOVERY_CODE)).not.toBe('abc12345')
  })

  it('每次保存换新 nonce：相同明文两次加密得到不同密文但均可解密', async () => {
    const { blob, key } = await createVaultBlob('abc12345', 'one')
    const first = await encryptIntoBlob(blob, SECRET, key)
    const second = await encryptIntoBlob(first, SECRET, key)
    expect(first.nonce).not.toBe(second.nonce)
    expect(first.cipher).not.toBe(second.cipher)
    const { text } = await readVaultBlob(second, 'abc12345')
    expect(text).toBe(SECRET)
  })
})
