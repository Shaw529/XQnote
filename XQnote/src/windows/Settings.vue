<script setup lang="ts">
import { ref, watch, onMounted } from 'vue'
import { store, actions, applyTheme } from '../store'
import { applyLanguage, t } from '../i18n'
import type { AppSettings } from '../types'
import * as api from '../api'
import AppIcon from '../components/AppIcon.vue'

type ToolAction = 'overview' | 'pomodoro' | 'export' | 'import'

/** 设置页只管理这些字段；AI 配置已迁至独立 AI 窗口，不能被本页草稿覆盖 */
const MANAGED_KEYS = [
  'theme', 'skin', 'backgroundImage', 'language', 'autoDefer', 'autoStart', 'clickToComplete',
  'showCompleted', 'doneAtBottom', 'floatingOpacity', 'floatingOnTop',
] as const

function pickManaged(src: AppSettings): Partial<AppSettings> {
  const out: Partial<AppSettings> = {}
  for (const key of MANAGED_KEYS) {
    (out as Record<string, unknown>)[key] = src[key]
  }
  return out
}

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'action', action: ToolAction): void
}>()

const original = { ...store.settings }
const draft = ref<AppSettings>({ ...store.settings })
const dataDir = ref('')
const newDir = ref('')
const saving = ref(false)
const message = ref('')
const imageInput = ref<HTMLInputElement | null>(null)
const imageError = ref('')

function pickBackground(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!file.type.startsWith('image/')) {
    imageError.value = t('backgroundHint')
    return
  }
  if (file.size > 8 * 1024 * 1024) {
    imageError.value = t('imageTooLarge')
    return
  }
  imageError.value = ''
  const reader = new FileReader()
  reader.onload = () => {
    if (typeof reader.result === 'string') draft.value.backgroundImage = reader.result
  }
  reader.readAsDataURL(file)
}

function clearBackground() {
  draft.value.backgroundImage = undefined
  imageError.value = ''
}

/** 实时预览：只应用本页管理的字段，AI 配置以独立窗口为准 */
watch(
  draft,
  (value) => {
    store.settings = { ...store.settings, ...pickManaged(value) }
    applyTheme()
    applyLanguage(value.language)
    // 透明度即时预览：独立浮窗窗口不会共享内存，需要事件推送
    void api.previewFloatingOpacity(value.floatingOpacity)
  },
  { deep: true },
)

function close() {
  store.settings = { ...store.settings, ...pickManaged(original) }
  applyTheme()
  applyLanguage(original.language)
  // 取消时把浮窗透明度还原到打开设置前的值
  void api.previewFloatingOpacity(original.floatingOpacity)
  emit('close')
}

async function save() {
  saving.value = true
  try {
    store.settings = { ...store.settings, ...pickManaged(draft.value) }
    await actions.updateSettings()
    Object.assign(original, store.settings)
    message.value = t('save')
  } catch (e) {
    message.value = String(e)
  } finally {
    saving.value = false
  }
}

async function openDataDir() {
  if (!dataDir.value || dataDir.value.startsWith('浏览器预览')) {
    message.value = '浏览器预览模式不支持打开系统目录'
    return
  }
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('plugin:opener|open_path', { path: dataDir.value })
  } catch (e) {
    message.value = String(e)
  }
}

async function changeDir() {
  if (!newDir.value.trim()) return
  try {
    await api.changeDataDir(newDir.value.trim())
    dataDir.value = await api.dataDir()
    newDir.value = ''
    message.value = t('save')
  } catch (e) {
    message.value = String(e)
  }
}

onMounted(async () => {
  applyTheme()
  try {
    dataDir.value = await api.dataDir()
  } catch {
    dataDir.value = ''
  }
})
</script>

<template>
  <div class="overlay-mask" @click.self="close">
    <div class="settings">
      <div class="set-head">
        <b>{{ t('settings') }}</b><div class="spacer" /><button class="icon-btn" :aria-label="t('close')" @click="close"><AppIcon name="x" /></button>
      </div>

      <div class="set-section">{{ t('quickTools') }}</div>
      <div class="tool-grid">
        <button @click="emit('action', 'overview')"><AppIcon name="calendar" :size="18" /> {{ t('overview') }}</button>
        <button @click="emit('action', 'pomodoro')"><AppIcon name="timer" :size="18" /> {{ t('pomodoro') }}</button>
        <button @click="emit('action', 'export')"><AppIcon name="download" :size="18" /> {{ t('export') }}</button>
        <button @click="emit('action', 'import')"><AppIcon name="upload" :size="18" /> {{ t('import') }}</button>
      </div>

      <div class="set-row">
        <label>{{ t('theme') }}</label>
        <select v-model="draft.theme">
          <option value="light">{{ t('light') }}</option>
          <option value="dark">{{ t('dark') }}</option>
          <option value="system">{{ t('system') }}</option>
        </select>
      </div>
      <div class="set-row">
        <label>{{ t('skin') }}</label>
        <select v-model="draft.skin">
          <option value="mint">{{ t('skinMint') }}</option>
          <option value="ocean">{{ t('skinOcean') }}</option>
          <option value="violet">{{ t('skinViolet') }}</option>
          <option value="sunset">{{ t('skinSunset') }}</option>
          <option value="mono">{{ t('skinMono') }}</option>
          <option value="rose">{{ t('skinRose') }}</option>
          <option value="amber">{{ t('skinAmber') }}</option>
          <option value="forest">{{ t('skinForest') }}</option>
          <option value="aurora">{{ t('skinAurora') }}</option>
        </select>
      </div>
      <div class="set-row">
        <label>{{ t('background') }}</label>
        <input
          ref="imageInput"
          type="file"
          accept="image/*"
          class="bg-file"
          :aria-label="t('pickImage')"
          @change="pickBackground"
        />
        <button class="mini" @click="imageInput?.click()">{{ t('pickImage') }}</button>
        <button class="mini" :disabled="!draft.backgroundImage" @click="clearBackground">{{ t('clearImage') }}</button>
      </div>
      <div v-if="draft.backgroundImage" class="bg-preview" :style="{ backgroundImage: `url('${draft.backgroundImage}')` }" />
      <div class="hint">{{ imageError || t('backgroundHint') }}</div>
      <div class="set-row">
        <label>{{ t('language') }}</label>
        <select v-model="draft.language">
          <option value="zh">中文</option>
          <option value="en">English</option>
        </select>
      </div>
      <div class="set-row">
        <label>{{ t('autoDefer') }}</label>
        <input type="checkbox" v-model="draft.autoDefer" />
        <span class="hint">{{ t('autoDeferHint') }}</span>
      </div>
      <div class="set-row">
        <label>{{ t('autoStart') }}</label>
        <input type="checkbox" v-model="draft.autoStart" />
        <span class="hint">{{ t('autoStartHint') }}</span>
      </div>
      <div class="set-row">
        <label>{{ t('clickToComplete') }}</label>
        <input type="checkbox" v-model="draft.clickToComplete" />
        <span class="hint">{{ t('clickToCompleteHint') }}</span>
      </div>
      <div class="set-row">
        <label>{{ t('showCompleted') }}</label>
        <input type="checkbox" v-model="draft.showCompleted" />
      </div>
      <div class="set-row">
        <label>{{ t('doneAtBottom') }}</label>
        <input type="checkbox" v-model="draft.doneAtBottom" />
      </div>
      <div class="set-row">
        <label>{{ t('onTop') }}</label>
        <input type="checkbox" v-model="draft.floatingOnTop" />
      </div>
      <div class="set-row">
        <label>{{ t('opacity') }}</label>
        <input v-model.number="draft.floatingOpacity" type="range" min="0.3" max="1" step="0.05" />
        <span class="hint">{{ Math.round(draft.floatingOpacity * 100) }}%</span>
      </div>

      <div class="set-section">{{ t('dataDir') }}</div>
      <div class="set-row">
        <label>{{ t('dataDir') }}</label>
        <span class="mono" :title="dataDir">{{ dataDir || '—' }}</span>
        <button class="mini" @click="openDataDir">{{ t('open') }}</button>
      </div>
      <div class="set-row">
        <label>{{ t('changeDir') }}</label>
        <input v-model="newDir" placeholder="D:\XQnote\data" />
        <button class="mini" @click="changeDir">{{ t('changeDir') }}</button>
      </div>

      <div class="set-actions">
        <span class="hint">{{ message }}</span>
        <button class="primary" :disabled="saving" @click="save">{{ t('save') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings { background: var(--glass-strong); backdrop-filter: var(--glass-blur); border: 1px solid var(--glass-border); color: var(--fg); border-radius: 18px; padding: 18px; width: min(480px, 92vw); max-height: 82vh; overflow: auto; box-shadow: var(--glass-shadow); }
.set-head { display: flex; align-items: center; margin-bottom: 12px; }
.set-row { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.set-row > label { width: 128px; flex: none; font-size: 13px; }
.set-row select, .set-row input:not([type="checkbox"]) { flex: 1; min-width: 0; border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; background: var(--card); color: var(--fg); }
.set-section { font-weight: 600; font-size: 13px; margin: 14px 0 8px; color: var(--accent); }
.set-actions { display: flex; gap: 8px; align-items: center; justify-content: flex-end; margin-top: 16px; }
.mono { font-family: monospace; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.mini { font-size: 12px; border: 1px solid var(--border); background: transparent; color: var(--fg); border-radius: 6px; cursor: pointer; padding: 2px 8px; flex: none; }
.tool-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 14px; }
.tool-grid button {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-height: 64px;
  font-size: 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--glass-bg);
  color: var(--fg);
}
.tool-grid button:hover { border-color: var(--accent); color: var(--accent); background: var(--hover); }
.prompt-row { align-items: flex-start; }
.set-row textarea { flex: 1; min-width: 0; font-family: inherit; line-height: 1.5; }
.bg-file { display: none; }
.bg-preview {
  height: 64px;
  margin: 2px 0 8px;
  border: 1px solid var(--glass-border);
  border-radius: 10px;
  background-size: cover;
  background-position: center;
}
.hint.ok { color: var(--accent); }
.hint.err { color: var(--danger); }
</style>
