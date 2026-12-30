<script setup lang="ts">
import { ref, watch, onMounted } from 'vue'
import { store, actions, applyTheme } from '../store'
import { applyLanguage, t } from '../i18n'
import { FLOATING_STYLES, normalizeFloatingStyle, type AppSettings, type FloatingStyle } from '../types'
import * as api from '../api'
import { updateStore, checkForUpdates, loadCurrentVersion, updateErrorKey } from '../utils/update'
import AppIcon from '../components/AppIcon.vue'

type ToolAction = 'overview' | 'pomodoro' | 'export' | 'import'

/** 设置页只管理这些字段；AI 配置已迁至独立 AI 窗口，不能被本页草稿覆盖 */
const MANAGED_KEYS = [
  'theme', 'skin', 'backgroundImage', 'language', 'autoDefer', 'autoStart', 'clickToComplete',
  'showCompleted', 'doneAtBottom', 'floatingOpacity', 'floatingOnTop', 'floatingStyle',
] as const

const FLOAT_STYLE_LABELS: Record<FloatingStyle, string> = {
  dynamic: 'floatingStyleDynamic',
  rings: 'floatingStyleRings',
  widget: 'floatingStyleWidget',
  orbit: 'floatingStyleOrbit',
  glyph: 'floatingStyleGlyph',
  pixel: 'floatingStylePixel',
}

function floatStyleLabel(style: FloatingStyle): string {
  return t(FLOAT_STYLE_LABELS[style])
}

function selectFloatStyle(style: FloatingStyle) {
  draft.value.floatingStyle = style
}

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
    // 透明度/样式即时预览：独立浮窗窗口不会共享内存，需要事件推送
    void api.previewFloatingOpacity(value.floatingOpacity)
    void api.previewFloatingStyle(normalizeFloatingStyle(value.floatingStyle))
  },
  { deep: true },
)

function close() {
  store.settings = { ...store.settings, ...pickManaged(original) }
  applyTheme()
  applyLanguage(original.language)
  // 取消时把浮窗透明度与样式还原到打开设置前的值
  void api.previewFloatingOpacity(original.floatingOpacity)
  void api.previewFloatingStyle(normalizeFloatingStyle(original.floatingStyle))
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

async function checkNow() {
  if (updateStore.checking) return
  await checkForUpdates({ force: true })
}

function updateDateText(value: string): string {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function openUpdateDownload() {
  const url = updateStore.info?.downloadUrl || updateStore.info?.releaseUrl
  if (url) void api.openExternalUrl(url).catch((e) => { message.value = String(e) })
}

function openReleasePage() {
  const url = updateStore.info?.releaseUrl
  if (url) void api.openExternalUrl(url).catch((e) => { message.value = String(e) })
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
  if (!updateStore.currentVersion) void loadCurrentVersion()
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

      <div class="set-section">{{ t('floatingStyle') }}</div>
      <div class="float-style-grid" role="radiogroup" :aria-label="t('floatingStyle')">
        <button
          v-for="style in FLOATING_STYLES"
          :key="style"
          type="button"
          class="float-style-card"
          :class="[{ active: (draft.floatingStyle ?? 'dynamic') === style }]"
          role="radio"
          :aria-checked="(draft.floatingStyle ?? 'dynamic') === style"
          :data-style="style"
          @click="selectFloatStyle(style)"
        >
          <span class="pv" :class="'pv-' + style" aria-hidden="true">
            <template v-if="style === 'dynamic'">
              <i class="pv-dot" /><i class="pv-line" /><i class="pv-chip" />
            </template>
            <template v-else-if="style === 'rings'">
              <i class="pv-ring" /><i class="pv-core" />
            </template>
            <template v-else-if="style === 'widget'">
              <i class="pv-tile" /><i class="pv-tilebar" />
            </template>
            <template v-else-if="style === 'orbit'">
              <i class="pv-orbit" /><i class="pv-planet" /><i class="pv-moondot" />
            </template>
            <template v-else-if="style === 'glyph'">
              <i class="pv-glyph" />
            </template>
            <template v-else>
              <i class="pv-pet" /><i class="pv-eyes" />
            </template>
          </span>
          <span class="pv-name">{{ floatStyleLabel(style) }}</span>
        </button>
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

      <div class="set-section">{{ t('aboutUpdate') }}</div>
      <div class="about-card">
        <div class="about-line">
          <span class="about-label">{{ t('currentVersion') }}</span>
          <b class="about-version">v{{ updateStore.currentVersion || '—' }}</b>
          <span class="spacer" />
          <button class="mini" :disabled="updateStore.checking" @click="checkNow">
            {{ updateStore.checking ? t('updateChecking') : t('checkUpdate') }}
          </button>
        </div>
        <div v-if="updateStore.error && !updateStore.checking" class="update-status err">{{ t(updateErrorKey(updateStore.error)) }}</div>
        <template v-else-if="updateStore.info">
          <div v-if="updateStore.info.hasUpdate" class="update-found">
            <div class="update-found-head">
              <b>{{ t('updateFound', { version: updateStore.info.latestVersion }) }}</b>
              <span v-if="updateDateText(updateStore.info.publishedAt)" class="hint">{{ updateDateText(updateStore.info.publishedAt) }}</span>
            </div>
            <p v-if="updateStore.info.releaseNotes" class="update-notes">{{ updateStore.info.releaseNotes }}</p>
            <div class="update-actions">
              <button class="primary" @click="openUpdateDownload">{{ t('downloadUpdate') }}</button>
              <button class="mini" @click="openReleasePage">{{ t('viewRelease') }}</button>
            </div>
          </div>
          <div v-else class="update-status ok">{{ t('updateUpToDate') }}</div>
        </template>
        <div v-else class="hint">{{ t('updateAutoHint') }}</div>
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

/* ---- 悬浮窗样式选择：2×3 可视化预览卡片 ---- */
.float-style-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
  margin-bottom: 14px;
}
.float-style-card {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 9px;
  min-height: 54px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--glass-bg);
  color: var(--fg);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, box-shadow 0.15s ease;
}
.float-style-card:hover {
  border-color: var(--accent);
  background: var(--hover);
}
.float-style-card.active {
  border-color: var(--accent);
  background: var(--accent-soft);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 30%, transparent);
}
.float-style-card.active::after {
  content: '';
  position: absolute;
  top: 8px;
  right: 8px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent);
}
.pv-name {
  font-size: 12px;
  font-weight: 500;
  line-height: 1.3;
}
.pv {
  position: relative;
  flex: none;
  width: 46px;
  height: 36px;
  border-radius: 10px;
  background: linear-gradient(150deg, #232a34, #0b0e13);
  border: 1px solid rgba(255, 255, 255, 0.1);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.12);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  overflow: hidden;
}
/* 灵动胶囊 */
.pv-dot { width: 4px; height: 4px; border-radius: 50%; background: #ffb020; box-shadow: 0 0 4px rgba(255, 176, 32, 0.7); }
.pv-line { width: 11px; height: 2px; border-radius: 2px; background: rgba(255, 255, 255, 0.25); position: relative; overflow: hidden; }
.pv-line::after { content: ''; position: absolute; inset: 0 50% 0 0; background: #ffb020; }
.pv-chip { width: 12px; height: 7px; border-radius: 4px; background: rgba(255, 255, 255, 0.14); }
/* 活动圆环 */
.pv-ring {
  width: 23px;
  height: 23px;
  border-radius: 50%;
  border: 3px solid #ffb020;
  box-shadow: inset 0 0 0 3px #0e141c, inset 0 0 0 5px #5ac8fa;
}
.pv-core { position: absolute; width: 5px; height: 5px; border-radius: 50%; background: #e5edf7; }
/* 桌面小组件 */
.pv-tile {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: linear-gradient(155deg, rgba(255, 255, 255, 0.26), rgba(255, 255, 255, 0.06)), #3a4b58;
  border: 1px solid color-mix(in srgb, var(--accent) 45%, transparent);
}
.pv-tilebar { position: absolute; bottom: 9px; width: 15px; height: 2px; border-radius: 2px; background: rgba(255, 255, 255, 0.2); }
.pv-tilebar::after { content: ''; display: block; width: 60%; height: 100%; border-radius: inherit; background: var(--accent); }
/* 星轨 */
.pv-orbit { width: 29px; height: 29px; border-radius: 50%; border: 1px dashed rgba(125, 211, 252, 0.6); }
.pv-planet {
  position: absolute;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: radial-gradient(circle at 34% 30%, #7dd3fc, #14263e 70%);
  border: 1px solid rgba(125, 211, 252, 0.5);
}
.pv-moondot { position: absolute; top: 5px; right: 8px; width: 4px; height: 4px; border-radius: 50%; background: #ffd60a; box-shadow: 0 0 4px rgba(255, 214, 10, 0.75); }
/* 点阵徽章 */
.pv-glyph {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background-color: #08090b;
  background-image: radial-gradient(circle, rgba(255, 255, 255, 0.88) 1px, transparent 1.35px);
  background-size: 4px 4px;
  background-position: 2px 2px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: inset 0 0 5px rgba(0, 0, 0, 0.9);
}
/* 像素搭子 */
.pv-pet {
  position: relative;
  width: 20px;
  height: 17px;
  margin-top: 3px;
  border-radius: 7px 7px 8px 8px;
  background: #67d9bc;
}
.pv-pet::before {
  content: '';
  position: absolute;
  top: -3px;
  left: 2px;
  width: 5px;
  height: 5px;
  border-radius: 2px;
  background: #9cebd4;
  box-shadow: 11px 0 0 #9cebd4;
}
.pv-eyes {
  position: absolute;
  width: 3px;
  height: 3px;
  border-radius: 1px;
  background: #143c35;
  box-shadow: 7px 0 0 #143c35;
}

/* ---- 关于与更新 ---- */
.about-card {
  border: 1px solid var(--glass-border);
  border-radius: 12px;
  background: var(--glass-bg);
  padding: 10px 12px;
  margin-bottom: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.about-line { display: flex; align-items: center; gap: 8px; }
.about-label { font-size: 12px; color: var(--hint, var(--fg)); opacity: 0.75; }
.about-version { font-size: 13px; font-variant-numeric: tabular-nums; }
.about-card .mini:disabled { opacity: 0.55; cursor: default; }
.update-status { font-size: 12px; }
.update-status.ok { color: var(--accent); }
.update-status.err { color: var(--danger); }
.update-found { display: flex; flex-direction: column; gap: 7px; }
.update-found-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; font-size: 13px; }
.update-found-head b { color: var(--accent); }
.update-notes {
  margin: 0;
  max-height: 112px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 12px;
  line-height: 1.55;
  color: var(--fg);
  opacity: 0.85;
  padding: 8px 9px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--fg) 5%, transparent);
}
.update-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.update-actions .primary { padding: 6px 14px; font-size: 12px; }
</style>
