/**
 * 本地加密密码箱：Web Crypto（PBKDF2-HMAC-SHA256 + AES-256-GCM）。
 * 关键不变量：主密码与明文只存在于调用方内存；跨 IPC / localStorage 的只有密文。
 */

export const VAULT_VERSION = 1
export const PBKDF2_ITERATIONS = 100_000
const KEY_BITS = 256
const SALT_BYTES = 16
const NONCE_BYTES = 12
/** 固定校验串：用派生密钥加密它，解密成功即视为密码正确，不存密码哈希 */
const VERIFIER = 'xqnote-vault-verifier-v1'

/**
 * 用户指定的找回码：圆周率小数点后 20 位 = 14159265358979323846（20 位数字）。
 * 历史数据中曾有错误常量 13141592653589793238（13 开头），为兼容旧密码箱仍可作为兜底尝试。
 * 注意：这是公开常量，任何知道此机制的人都能解锁任何密码箱；仅作为用户主动要求的便利后门。
 * 主密码副本用「由该常量派生的密钥」加密保存，因此磁盘上仍无明文密码。
 */
export const RECOVERY_CODE = '14159265358979323846'
export const LEGACY_RECOVERY_CODE = '13141592653589793238'

/** 接受 "1415…"（小数点后 20 位）或 "3.1415…"，忽略非数字字符 */
export function normalizeRecoveryCode(input: string): string {
  const trimmed = input.trim()
  const withoutPrefix = trimmed.startsWith('3.') ? trimmed.slice(2) : trimmed
  return withoutPrefix.replace(/\D/g, '')
}

export function verifyRecoveryCode(input: string): boolean {
  const normalized = normalizeRecoveryCode(input)
  return normalized === RECOVERY_CODE || normalized === LEGACY_RECOVERY_CODE
}

export interface VaultKdf {
  name: 'PBKDF2'
  hash: 'SHA-256'
  iterations: number
}

/** 落盘结构：KDF 参数 + 两套独立随机 nonce（校验串 / 正文）+ 密文 */
export interface VaultBlob {
  v: number
  kdf: VaultKdf
  salt: string
  verifyNonce: string
  verifyCipher: string
  nonce: string
  cipher: string
  /** 找回数据：用 RECOVERY_CODE 派生密钥加密的主密码副本（用户要求的后门） */
  recovery?: { salt: string; nonce: string; cipher: string }
}

export class WrongPasswordError extends Error {
  constructor() {
    super('wrong password')
    this.name = 'WrongPasswordError'
  }
}

export class CorruptVaultError extends Error {
  constructor() {
    super('corrupt vault')
    this.name = 'CorruptVaultError'
  }
}

export function hasWebCrypto(): boolean {
  return typeof globalThis !== 'undefined' && !!globalThis.crypto?.subtle
}

function api(): Crypto {
  if (!hasWebCrypto()) throw new Error('Web Crypto 不可用')
  return globalThis.crypto
}

/** TS 6 的 Uint8Array<ArrayBufferLike> 与 DOM BufferSource 泛型不兼容，集中在此收口 */
function buf(bytes: Uint8Array): BufferSource {
  return bytes as unknown as BufferSource
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000 // 避免大数组展开导致栈溢出
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/** 每次加密都必须使用全新的随机 nonce，否则 GCM 会失效 */
export function randomNonce(): Uint8Array {
  const bytes = new Uint8Array(NONCE_BYTES)
  api().getRandomValues(bytes)
  return bytes
}

export async function deriveKey(
  password: string,
  salt: Uint8Array,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<CryptoKey> {
  const material = await api().subtle.importKey(
    'raw',
    buf(new TextEncoder().encode(password)),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  return api().subtle.deriveKey(
    { name: 'PBKDF2', salt: buf(salt), iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: KEY_BITS },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function encryptText(text: string, key: CryptoKey, nonce: Uint8Array): Promise<string> {
  const encrypted = await api().subtle.encrypt(
    { name: 'AES-GCM', iv: buf(nonce) },
    key,
    buf(new TextEncoder().encode(text)),
  )
  return toBase64(new Uint8Array(encrypted))
}

export async function decryptText(cipher: string, key: CryptoKey, nonce: Uint8Array): Promise<string> {
  const decrypted = await api().subtle.decrypt(
    { name: 'AES-GCM', iv: buf(nonce) },
    key,
    buf(fromBase64(cipher)),
  )
  return new TextDecoder().decode(decrypted)
}

/** 首次设置：生成 salt/密钥并加密空文本 */
export async function createVaultBlob(
  password: string,
  text: string,
): Promise<{ blob: VaultBlob; key: CryptoKey }> {
  const salt = new Uint8Array(SALT_BYTES)
  api().getRandomValues(salt)
  const key = await deriveKey(password, salt)
  const verifyNonce = randomNonce()
  const nonce = randomNonce()
  // 找回数据独立 salt/nonce；即使主密码变更，修改密码时会整体重建
  const recoverySalt = new Uint8Array(SALT_BYTES)
  api().getRandomValues(recoverySalt)
  const recoveryKey = await deriveKey(RECOVERY_CODE, recoverySalt)
  const recoveryNonce = randomNonce()
  const blob: VaultBlob = {
    v: VAULT_VERSION,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: PBKDF2_ITERATIONS },
    salt: toBase64(salt),
    verifyNonce: toBase64(verifyNonce),
    verifyCipher: await encryptText(VERIFIER, key, verifyNonce),
    nonce: toBase64(nonce),
    cipher: await encryptText(text, key, nonce),
    recovery: {
      salt: toBase64(recoverySalt),
      nonce: toBase64(recoveryNonce),
      cipher: await encryptText(password, recoveryKey, recoveryNonce),
    },
  }
  return { blob, key }
}

/** 解析并校验结构，不合法视为损坏（保留原文件，不自动重建） */
export function parseVault(raw: string): VaultBlob {
  let obj: unknown
  try {
    obj = JSON.parse(raw)
  } catch {
    throw new CorruptVaultError()
  }
  if (!obj || typeof obj !== 'object') throw new CorruptVaultError()
  const b = obj as Record<string, unknown>
  const kdf = b.kdf as Record<string, unknown> | undefined
  const valid =
    b.v === VAULT_VERSION &&
    kdf?.name === 'PBKDF2' &&
    kdf?.hash === 'SHA-256' &&
    typeof kdf?.iterations === 'number' &&
    kdf.iterations > 0 &&
    typeof b.salt === 'string' &&
    typeof b.verifyNonce === 'string' &&
    typeof b.verifyCipher === 'string' &&
    typeof b.nonce === 'string' &&
    typeof b.cipher === 'string'
  if (!valid) throw new CorruptVaultError()
  return b as unknown as VaultBlob
}

export function serializeVault(blob: VaultBlob): string {
  return JSON.stringify(blob)
}

/** 解锁：先验校验串，再解正文。密码错误与正文损坏区分抛出。 */
export async function readVaultBlob(
  raw: string | VaultBlob,
  password: string,
): Promise<{ text: string; key: CryptoKey }> {
  const blob = typeof raw === 'string' ? parseVault(raw) : raw
  const key = await deriveKey(password, fromBase64(blob.salt), blob.kdf.iterations)
  let verified: string
  try {
    verified = await decryptText(blob.verifyCipher, key, fromBase64(blob.verifyNonce))
  } catch {
    throw new WrongPasswordError()
  }
  if (verified !== VERIFIER) throw new WrongPasswordError()
  try {
    return { text: await decryptText(blob.cipher, key, fromBase64(blob.nonce)), key }
  } catch {
    throw new CorruptVaultError()
  }
}

/** 自动保存：用已解锁的密钥重新加密正文，并换新 nonce */
export async function encryptIntoBlob(blob: VaultBlob, text: string, key: CryptoKey): Promise<VaultBlob> {
  const nonce = randomNonce()
  return { ...blob, nonce: toBase64(nonce), cipher: await encryptText(text, key, nonce) }
}

/** 修改密码：用旧密码读出明文，再用新密码/新 salt 全量重建 */
export async function changePassword(
  raw: string | VaultBlob,
  oldPassword: string,
  newPassword: string,
): Promise<{ blob: VaultBlob; key: CryptoKey }> {
  const { text } = await readVaultBlob(raw, oldPassword)
  return createVaultBlob(newPassword, text)
}

/**
 * 找回后门：输入圆周率小数点后 20 位，解密并返回主密码。
 * 只接受正确找回码；旧版本（无 recovery 字段）的密码箱无法找回。
 */
export async function recoverPassword(raw: string | VaultBlob, inputCode: string): Promise<string> {
  const blob = typeof raw === 'string' ? parseVault(raw) : raw
  if (!blob.recovery) throw new CorruptVaultError()
  if (!verifyRecoveryCode(inputCode)) throw new WrongPasswordError()
  // 新文件用正确码加密，历史文件曾用错误常量；两者都试，任一成功即可
  for (const code of [RECOVERY_CODE, LEGACY_RECOVERY_CODE]) {
    try {
      const key = await deriveKey(code, fromBase64(blob.recovery.salt), blob.kdf.iterations)
      return await decryptText(blob.recovery.cipher, key, fromBase64(blob.recovery.nonce))
    } catch {
      // 尝试下一个码
    }
  }
  throw new WrongPasswordError()
}

/** 密码强度：≥ 8 位且同时包含字母与数字 */
export function isPasswordStrong(password: string): boolean {
  return password.length >= 8 && /[A-Za-z]/.test(password) && /[0-9]/.test(password)
}
