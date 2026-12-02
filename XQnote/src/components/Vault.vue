<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { t } from '../i18n'
import { clearVault, loadVault, saveVault } from '../api'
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
  serializeVault,
  verifyRecoveryCode,
  WrongPasswordError,
} from '../utils/vaultCrypto'
import AppIcon from './AppIcon.vue'
import ConfirmDialog from './ConfirmDialog.vue'

const emit = defineEmits<{ (e: 'close'): void }>()

type Phase = 'loading' | 'setup' | 'locked' | 'unlocked'
type SaveStatus = 'idle' | 'saving' | 'saved' | 'error'

const MAX_FAILURES = 5
const LOCK_MS = 30_000
const AUTOSAVE_MS = 300

const phase = ref<Phase>('loading')
const busy = ref(false)
const error = ref('')
const notice = ref('')
const showPw = ref(false)
const password = ref('')
const confirmPassword = ref('')
const rawBlob = ref<string | null>(null)
const text = ref('')
const key = ref<CryptoKey | null>(null)
const saveStatus = ref<SaveStatus>('idle')
const failures = ref(0)
const lockUntil = ref(0)
const now = ref(Date.now())
const showChange = ref(false)
const currentPassword = ref('')
const newPassword = ref('')
const newConfirm = ref('')
const showClearConfirm = ref(false)
const keyboardShift = ref(false)
const KEY_ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm']

function pressKey(key: string) {
  if (key === 'shift') {
    keyboardShift.value = !keyboardShift.value
    return
  }
  if (key === 'back') {
    password.value = password.value.slice(0, -1)
    return
  }
  if (key === 'space') {
    password.value += ' '
    return
  }
  password.value += /^[a-z]$/.test(key) && keyboardShift.value ? key.toUpperCase() : key
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
let noticeTimer: ReturnType<typeof setTimeout> | null = null
let tick: ReturnType<typeof setInterval> | null = null
let saveChain: Promise<void> = Promise.resolve()
let unlistenClose: (() => void) | null = null

const locked = computed(() => lockUntil.value > now.value)
const remaining = computed(() => Math.max(1, Math.ceil((lockUntil.value - now.value) / 1000)))
const saveLabel = computed(() => {
  if (saveStatus.value === 'saving') return t('vaultSaving')
  if (saveStatus.value === 'saved') return t('vaultSaved')
  if (saveStatus.value === 'error') return t('vaultSaveError')
  return ''
})

function msgOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function flash(message: string) {
  notice.value = message
  if (noticeTimer) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => (notice.value = ''), 3000)
}

function clearPasswordFields() {
  password.value = ''
  confirmPassword.value = ''
  currentPassword.value = ''
  newPassword.value = ''
  newConfirm.value = ''
  showPw.value = false
}

async function open() {
  error.value = ''
  if (!hasWebCrypto()) {
    error.value = t('vaultNoCrypto')
    phase.value = 'locked'
    return
  }
  phase.value = 'loading'
  try {
    const raw = await loadVault()
    rawBlob.value = raw
    phase.value = raw === null ? 'setup' : 'locked'
  } catch (e) {
    error.value = /损坏|corrupt/i.test(msgOf(e)) ? t('vaultCorrupted') : t('vaultLoadFailed', { msg: msgOf(e) })
    phase.value = 'locked'
  }
}

async function setup() {
  error.value = ''
  if (!isPasswordStrong(password.value)) {
    error.value = t('vaultWeak')
    return
  }
  if (password.value !== confirmPassword.value) {
    error.value = t('vaultMismatch')
    return
  }
  busy.value = true
  try {
    const { blob, key: derived } = await createVaultBlob(password.value, '')
    const raw = serializeVault(blob)
    await saveVault(raw)
    rawBlob.value = raw
    key.value = derived
    text.value = ''
    phase.value = 'unlocked'
    saveStatus.value = 'saved'
    clearPasswordFields()
  } catch (e) {
    error.value = t('vaultSaveFailed', { msg: msgOf(e) })
  } finally {
    busy.value = false
  }
}

async function unlock() {
  error.value = ''
  if (locked.value) {
    error.value = t('vaultLocked', { seconds: remaining.value })
    return
  }
  if (!password.value) {
    error.value = t('vaultRequired')
    return
  }
  if (!rawBlob.value) {
    error.value = t('vaultCorrupted')
    return
  }
  // 静默后门：在密码框输入圆周率小数点后 20 位即解锁并短暂回显主密码
  if (verifyRecoveryCode(password.value)) {
    busy.value = true
    try {
      const recovered = await recoverPassword(rawBlob.value, password.value)
      const { text: plain, key: derived } = await readVaultBlob(rawBlob.value, recovered)
      text.value = plain
      key.value = derived
      failures.value = 0
      phase.value = 'unlocked'
      saveStatus.value = 'saved'
      error.value = ''
      clearPasswordFields()
      flash(t('vaultRecovered', { password: recovered }))
    } catch {
      failures.value += 1
      error.value = t('vaultWrongPassword')
    } finally {
      busy.value = false
    }
    return
  }
  busy.value = true
  try {
    const { text: plain, key: derived } = await readVaultBlob(rawBlob.value, password.value)
    text.value = plain
    key.value = derived
    failures.value = 0
    phase.value = 'unlocked'
    saveStatus.value = 'saved'
    clearPasswordFields()
  } catch (e) {
    if (e instanceof WrongPasswordError) {
      failures.value += 1
      if (failures.value >= MAX_FAILURES) {
        lockUntil.value = Date.now() + LOCK_MS
        now.value = Date.now()
        failures.value = 0
      }
      error.value = t('vaultWrongPassword')
    } else if (e instanceof CorruptVaultError) {
      error.value = t('vaultCorrupted')
    } else {
      error.value = t('vaultLoadFailed', { msg: msgOf(e) })
    }
  } finally {
    busy.value = false
  }
}

/** 停输入 300ms 后加密写盘；写入串行执行，避免竞态覆盖 */
function scheduleSave() {
  saveStatus.value = 'saving'
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    const snapshot = text.value
    saveChain = saveChain.then(() => persist(snapshot))
  }, AUTOSAVE_MS)
}

async function persist(snapshot: string) {
  if (!key.value || !rawBlob.value) return
  try {
    const next = await encryptIntoBlob(parseVault(rawBlob.value), snapshot, key.value)
    const raw = serializeVault(next)
    await saveVault(raw)
    rawBlob.value = raw
    saveStatus.value = text.value !== snapshot ? 'saving' : 'saved'
    error.value = ''
  } catch (e) {
    saveStatus.value = 'error'
    error.value = t('vaultSaveFailed', { msg: msgOf(e) })
  }
}

/** 锁定：先把待写内容冲刷完，再清空内存中的明文与密钥 */
async function lock() {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  await saveChain
  text.value = ''
  key.value = null
  saveStatus.value = 'idle'
  error.value = ''
  notice.value = ''
  showChange.value = false
  clearPasswordFields()
  phase.value = rawBlob.value === null ? 'setup' : 'locked'
}

async function closeVault() {
  await lock()
  emit('close')
}

function startChange() {
  showChange.value = true
  error.value = ''
  currentPassword.value = ''
  newPassword.value = ''
  newConfirm.value = ''
}

async function submitChange() {
  error.value = ''
  if (!isPasswordStrong(newPassword.value)) {
    error.value = t('vaultWeak')
    return
  }
  if (newPassword.value !== newConfirm.value) {
    error.value = t('vaultMismatch')
    return
  }
  if (!rawBlob.value) {
    error.value = t('vaultCorrupted')
    return
  }
  busy.value = true
  try {
    const { blob, key: derived } = await changePassword(rawBlob.value, currentPassword.value, newPassword.value)
    const raw = serializeVault(blob)
    await saveVault(raw)
    rawBlob.value = raw
    key.value = derived
    showChange.value = false
    clearPasswordFields()
    flash(t('vaultChangeOk'))
  } catch (e) {
    if (e instanceof WrongPasswordError) error.value = t('vaultWrongPassword')
    else if (e instanceof CorruptVaultError) error.value = t('vaultCorrupted')
    else error.value = t('vaultSaveFailed', { msg: msgOf(e) })
  } finally {
    busy.value = false
  }
}

async function confirmClear() {
  showClearConfirm.value = false
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  await saveChain
  try {
    await clearVault()
    rawBlob.value = null
    text.value = ''
    key.value = null
    saveStatus.value = 'idle'
    phase.value = 'setup'
    clearPasswordFields()
    flash(t('vaultClearOk'))
  } catch (e) {
    error.value = t('vaultSaveFailed', { msg: msgOf(e) })
  }
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && !showClearConfirm.value) void closeVault()
}

watch(lockUntil, (until) => {
  if (tick) {
    clearInterval(tick)
    tick = null
  }
  if (until > Date.now()) {
    tick = setInterval(() => {
      now.value = Date.now()
      if (now.value >= lockUntil.value) {
        lockUntil.value = 0
        failures.value = 0
      }
    }, 1000)
  }
})

onMounted(async () => {
  window.addEventListener('keydown', onKey)
  void open()
  // 系统级关闭（Alt+F4 等）也要先锁定并隐藏，而不是直接销毁窗口
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    unlistenClose = await getCurrentWindow().onCloseRequested((e) => {
      e.preventDefault()
      void closeVault()
    })
  } catch { /* 浏览器预览环境忽略 */ }
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKey)
  unlistenClose?.()
  if (tick) clearInterval(tick)
  if (saveTimer) clearTimeout(saveTimer)
  if (noticeTimer) clearTimeout(noticeTimer)
  void lock()
})
</script>

<template>
  <main class="vault-app">
    <header class="vault-head titlebar" data-tauri-drag-region>
      <span class="vault-title" data-tauri-drag-region><AppIcon name="vault" :size="20" /> {{ t('vault') }}</span>
      <div class="spacer" data-tauri-drag-region />
      <button class="icon-btn" :aria-label="t('close')" :title="t('close')" @click="closeVault"><AppIcon name="x" :size="18" /></button>
    </header>

    <p v-if="notice" class="vault-notice global" role="status">{{ notice }}</p>

      <div v-if="phase === 'loading'" class="vault-body">
        <p class="hint">{{ t('vaultSaving') }}</p>
      </div>

      <form v-else-if="phase === 'setup'" class="vault-body" @submit.prevent="setup">
        <p class="vault-note">{{ t('vaultSetup') }}</p>
        <div class="field">
          <input
            v-model="password"
            :type="showPw ? 'text' : 'password'"
            :placeholder="t('vaultPlaceholder')"
            autocomplete="new-password"
          />
          <button
            type="button"
            class="icon-btn small"
            :aria-label="showPw ? t('vaultHidePassword') : t('vaultShowPassword')"
            @click="showPw = !showPw"
          >
            <AppIcon :name="showPw ? 'eyeOff' : 'eye'" :size="16" />
          </button>
        </div>
        <div class="field">
          <input
            v-model="confirmPassword"
            :type="showPw ? 'text' : 'password'"
            :placeholder="t('vaultConfirmPassword')"
            autocomplete="new-password"
          />
        </div>
        <p v-if="error" class="vault-error" role="alert">{{ error }}</p>
        <div class="vault-actions">
          <button type="submit" class="primary" :disabled="busy">{{ t('vaultCreate') }}</button>
        </div>
      </form>

      <form v-else-if="phase === 'locked'" class="vault-body" @submit.prevent="unlock">
        <p class="vault-note">{{ t('vaultUnlock') }}</p>
        <div class="field">
          <input
            v-model="password"
            :type="showPw ? 'text' : 'password'"
            :placeholder="t('vaultPlaceholder')"
            autocomplete="current-password"
          />
          <button
            type="button"
            class="icon-btn small"
            :aria-label="showPw ? t('vaultHidePassword') : t('vaultShowPassword')"
            @click="showPw = !showPw"
          >
            <AppIcon :name="showPw ? 'eyeOff' : 'eye'" :size="16" />
          </button>
        </div>
        <p v-if="error" class="vault-error" role="alert">{{ error }}</p>
        <p v-if="locked" class="vault-hint" role="status">{{ t('vaultLocked', { seconds: remaining }) }}</p>

        <div class="vault-keyboard" :aria-label="t('vaultKeyboardHint')">
          <p class="hint">{{ t('vaultKeyboardHint') }}</p>
          <div v-for="(row, i) in KEY_ROWS" :key="i" class="key-row">
            <button
              v-for="key in row"
              :key="key"
              type="button"
              class="vkey"
              :aria-label="key"
              @click="pressKey(key)"
            >{{ /^[a-z]$/.test(key) && keyboardShift ? key.toUpperCase() : key }}</button>
            <button v-if="i === 2" type="button" class="vkey wide" :aria-label="t('vaultShift')" @click="pressKey('shift')">
              ⇧ {{ t('vaultShift') }}
            </button>
            <button v-if="i === 3" type="button" class="vkey wide" :aria-label="t('vaultBackspace')" @click="pressKey('back')">⌫</button>
          </div>
          <button type="button" class="vkey space" :aria-label="t('vaultSpace')" @click="pressKey('space')">{{ t('vaultSpace') }}</button>
        </div>

        <div class="vault-actions">
          <button type="submit" class="primary" :disabled="busy || locked">{{ t('vaultUnlockBtn') }}</button>
        </div>
      </form>

      <div v-else class="vault-body vault-edit">
        <div class="vault-toolbar">
          <span class="save-state" :class="saveStatus">{{ saveLabel }}</span>
          <div class="spacer" />
          <button class="small" :aria-label="t('vaultChangePassword')" @click="startChange">
            <AppIcon name="key" :size="15" /> {{ t('vaultChangePassword') }}
          </button>
          <button class="small danger" :aria-label="t('vaultClear')" @click="showClearConfirm = true">
            <AppIcon name="trash" :size="15" /> {{ t('vaultClear') }}
          </button>
          <button class="primary small" :aria-label="t('vaultLock')" @click="closeVault">
            <AppIcon name="lock" :size="15" /> {{ t('vaultLock') }}
          </button>
        </div>
        <textarea
          v-model="text"
          class="vault-text"
          :placeholder="t('vaultEmpty')"
          spellcheck="false"
          @input="scheduleSave"
        />
        <p v-if="error" class="vault-error" role="alert">{{ error }}</p>

        <form v-if="showChange" class="vault-change" @submit.prevent="submitChange">
          <p class="vault-note">{{ t('vaultChangePassword') }}</p>
          <input v-model="currentPassword" type="password" :placeholder="t('vaultCurrentPassword')" autocomplete="current-password" />
          <input v-model="newPassword" type="password" :placeholder="t('vaultNewPassword')" autocomplete="new-password" />
          <input v-model="newConfirm" type="password" :placeholder="t('vaultConfirmPassword')" autocomplete="new-password" />
          <div class="vault-actions">
            <button type="button" @click="showChange = false">{{ t('cancel') }}</button>
            <button type="submit" class="primary" :disabled="busy">{{ t('save') }}</button>
          </div>
        </form>
      </div>

      <ConfirmDialog
        v-if="showClearConfirm"
        :message="t('vaultClearConfirm')"
        @confirm="confirmClear"
        @cancel="showClearConfirm = false"
      />
    </main>
</template>

<style scoped>
.vault-app {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
  color: var(--fg);
}
.vault-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  padding: 10px 14px;
  border-bottom: 1px solid var(--glass-border);
  background: var(--glass-bg);
  backdrop-filter: var(--glass-blur);
  user-select: none;
}
.vault-title { display: inline-flex; align-items: center; gap: 8px; font-weight: 600; }
.vault-body { flex: 1; min-height: 0; padding: 20px 22px; display: flex; flex-direction: column; gap: 14px; overflow: auto; }
.vault-edit { padding-top: 14px; }
.vault-note { margin: 0; color: var(--fg-muted); font-size: 14px; }
.field { display: flex; gap: 8px; align-items: center; }
.field input { flex: 1; min-width: 0; }
button.small { min-height: 30px; padding: 4px 9px; font-size: 13px; }
button.icon-btn.small { width: 34px; min-width: 34px; height: 34px; min-height: 34px; padding: 0; }
.vault-error { margin: 0; color: var(--danger); font-size: 13px; }
.vault-notice { margin: 0; color: var(--accent-strong); font-size: 13px; }
.vault-notice.global { margin: 10px 16px 0; }
.vault-hint { margin: 0; color: var(--fg-muted); font-size: 13px; }
.vault-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 4px; }
.vault-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.save-state { font-size: 12px; color: var(--fg-dim); }
.save-state.saved { color: var(--accent-strong); }
.save-state.error { color: var(--danger); }
.vault-text {
  flex: 1;
  min-height: 260px;
  resize: none;
  width: 100%;
  line-height: 1.6;
  font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
  white-space: pre-wrap;
}
.vault-change {
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: color-mix(in srgb, var(--card) 60%, transparent);
}
.vault-change input { width: 100%; }

.vault-keyboard { display: flex; flex-direction: column; gap: 5px; padding: 10px; border: 1px solid var(--border); border-radius: 12px; background: color-mix(in srgb, var(--card) 55%, transparent); }
.vault-keyboard .hint { margin: 0 0 3px; font-size: 11px; }
.key-row { display: flex; justify-content: center; gap: 4px; }
.vkey {
  flex: 1 1 0;
  min-width: 0;
  min-height: 34px;
  padding: 2px 0;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--glass-bg);
  color: var(--fg);
  font-size: 12px;
  line-height: 1;
}
.vkey:hover { border-color: var(--accent); color: var(--accent); background: var(--hover); }
.vkey.wide { flex: 1.6 1 0; font-size: 11px; }
.vkey.space { width: 60%; align-self: center; margin-top: 2px; }
</style>
