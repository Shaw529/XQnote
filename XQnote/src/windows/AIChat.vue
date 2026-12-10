<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { store, actions, applyTheme } from '../store'
import { applyLanguage, t } from '../i18n'
import type { AppSettings, AiProtocol } from '../types'
import * as api from '../api'
import type { ChatMessage, AiModel } from '../api'
import AppIcon from '../components/AppIcon.vue'
import {
  AI_PROTOCOLS,
  CUSTOM_PROVIDER,
  providerFromBaseUrl,
  providersForProtocol,
  defaultBaseUrl,
} from '../utils/aiProviders'
import { DEFAULT_WEEKLY_PROMPT, buildWeeklyPrompt } from '../utils/aiPrompt'
import { monthRange, shiftDate, weekRange } from '../utils/date'

defineEmits<{ (e: 'close'): void }>()

type Period = 'week' | 'lastWeek' | 'month' | 'custom'

interface UiMessage extends ChatMessage {
  id: string
  /** 周报请求显示友好标题，content 保留真正发给模型的 prompt */
  display?: string
  error?: boolean
}

const HISTORY_KEY = 'xqnote:ai-chat'

function uid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function loadHistory(): UiMessage[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((m): m is UiMessage =>
        !!m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .map((m) => ({ ...m, id: m.id || uid() }))
  } catch {
    return []
  }
}

const messages = ref<UiMessage[]>(loadHistory())
const input = ref('')
const streaming = ref(false)
const listRef = ref<HTMLElement | null>(null)
const period = ref<Period>('week')
const customFrom = ref('')
const customTo = ref('')

const periods: Period[] = ['week', 'lastWeek', 'month', 'custom']

const configured = computed(() => !!store.settings.aiBaseUrl && !!store.settings.aiApiKey && !!store.settings.aiModel)

/** 当前可用模型：优先已勾选列表，兼容旧配置只有 aiModel */
const currentModels = computed(() => {
  const selected = (store.settings.aiModels ?? []).filter(Boolean)
  if (selected.length) return selected
  return store.settings.aiModel ? [store.settings.aiModel] : []
})

const range = computed(() => {
  const today = store.today
  if (period.value === 'week') return weekRange(today)
  if (period.value === 'lastWeek') {
    const r = weekRange(today)
    return { from: shiftDate(r.from, -7), to: shiftDate(r.to, -7) }
  }
  if (period.value === 'month') return monthRange(today.slice(0, 7))
  return { from: customFrom.value, to: customTo.value }
})

const doneInRange = computed(() =>
  store.todos.filter(
    (todo) => todo.done && !!todo.date && todo.date >= range.value.from && todo.date <= range.value.to,
  ),
)

const canGenerate = computed(
  () => configured.value && !streaming.value && !!range.value.from && !!range.value.to &&
    range.value.from <= range.value.to,
)

watch(messages, (value) => {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(value))
  } catch { /* 隐私模式下忽略持久化失败 */ }
}, { deep: true })

watch(period, (value) => {
  if (value === 'custom' && !customFrom.value) {
    const r = weekRange(store.today)
    customFrom.value = r.from
    customTo.value = r.to
  }
})

async function scrollToBottom() {
  await nextTick()
  const el = listRef.value
  if (el) el.scrollTop = el.scrollHeight
}

async function stream() {
  if (streaming.value || !configured.value) return
  streaming.value = true
  const id = uid()
  messages.value.push({ id, role: 'assistant', content: '' })
  const index = messages.value.length - 1
  const history: ChatMessage[] = messages.value.slice(0, index).map(({ role, content }) => ({ role, content }))
  let received = false

  try {
    await api.aiChatStream(
      store.settings.aiProtocol ?? 'openai',
      history,
      store.settings.aiBaseUrl!.replace(/\/$/, ''),
      store.settings.aiApiKey!,
      store.settings.aiModel!,
      (delta) => {
        received = true
        messages.value[index].content += delta
        void scrollToBottom()
      },
    )
    if (!received) messages.value[index].content = t('emptyReport')
  } catch (e) {
    messages.value[index].content = t('aiChatError', { msg: e instanceof Error ? e.message : String(e) })
    messages.value[index].error = true
  } finally {
    streaming.value = false
    void scrollToBottom()
  }
}

/** 顶部当前模型下拉：切换后立即保存，下一次对话生效 */
async function switchModel(model: string) {
  if (!model || model === store.settings.aiModel) return
  store.settings.aiModel = model
  await actions.updateSettings()
}

function sendText(text: string, display?: string) {
  const content = text.trim()
  if (!content || streaming.value || !configured.value) return
  messages.value.push({ id: uid(), role: 'user', content, display })
  void stream()
}

function sendMessage() {
  const text = input.value.trim()
  if (!text) return
  input.value = ''
  sendText(text)
}

function generateReport() {
  if (!canGenerate.value) return
  const { from, to } = range.value
  const items = doneInRange.value.map((todo) => `- [x] ${todo.title} (${todo.date})`).join('\n')
  const prompt = buildWeeklyPrompt(store.settings.aiPrompt, { items: items || t('emptyReport'), from, to })
  sendText(prompt, `${t('generate')} · ${from} ~ ${to}`)
}

function retry(message: UiMessage) {
  if (streaming.value) return
  const index = messages.value.findIndex((m) => m.id === message.id)
  if (index < 1) return
  messages.value.splice(index, 1)
  void stream()
}

function clearChat() {
  messages.value = []
}

// ---- AI 配置（从设置页迁入，按页签拆分） ----
const configOpen = ref(false)
type ConfigTab = 'provider' | 'prompt'
const configTab = ref<ConfigTab>('provider')
const configTabs: ConfigTab[] = ['provider', 'prompt']
const draft = ref<AppSettings>({ ...store.settings })
const providerId = ref(providerFromBaseUrl(draft.value.aiBaseUrl, draft.value.aiProtocol)?.id ?? CUSTOM_PROVIDER)
const availableModels = ref<AiModel[]>([])
const modelFilter = ref('')
const loadingModels = ref(false)
const modelError = ref('')
const manualModel = ref('')
const testing = ref(false)
const testResult = ref('')
const testOk = ref(false)
const saveState = ref('')
let loadTimer: number | null = null
let loadSeq = 0

const protocol = computed(() => draft.value.aiProtocol ?? 'openai')
const protocolOptions = computed(() =>
  AI_PROTOCOLS.map((p) => ({ ...p, label: t(`protocol_${p.id}`) })),
)
const protocolProviders = computed(() => providersForProtocol(protocol.value))
const filteredModels = computed(() => {
  const q = modelFilter.value.trim().toLowerCase()
  const list = q
    ? availableModels.value.filter(
        (m) => m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q),
      )
    : availableModels.value
  return list.slice(0, 200)
})
const selectedCount = computed(() => (draft.value.aiModels ?? []).length)

function isModelSelected(id: string): boolean {
  return (draft.value.aiModels ?? []).includes(id)
}

function scheduleLoadModels() {
  if (loadTimer) window.clearTimeout(loadTimer)
  if (!draft.value.aiBaseUrl?.trim() || !draft.value.aiApiKey?.trim()) return
  loadTimer = window.setTimeout(() => void loadModels(), 800)
}

async function loadModels() {
  const baseUrl = draft.value.aiBaseUrl?.trim()
  const apiKey = draft.value.aiApiKey?.trim()
  if (!baseUrl || !apiKey) return
  const seq = ++loadSeq
  loadingModels.value = true
  modelError.value = ''
  try {
    const list = await api.aiListModels(protocol.value, baseUrl, apiKey)
    if (seq !== loadSeq) return
    availableModels.value = list
    if (!list.length) {
      modelError.value = t('noModels')
      return
    }
    const selected = (draft.value.aiModels ?? []).filter((id) => list.some((m) => m.id === id))
    if (!selected.length) {
      const current = draft.value.aiModel && list.some((m) => m.id === draft.value.aiModel)
        ? draft.value.aiModel
        : list[0].id
      selected.push(current)
    }
    draft.value.aiModels = selected
    if (!draft.value.aiModel || !selected.includes(draft.value.aiModel)) {
      draft.value.aiModel = selected[0]
    }
    await saveConfig()
  } catch (e) {
    if (seq !== loadSeq) return
    modelError.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (seq === loadSeq) loadingModels.value = false
  }
}

function applyProtocol(id: AiProtocol) {
  draft.value.aiProtocol = id
  availableModels.value = []
  modelError.value = ''
  modelFilter.value = ''
  const preset = providersForProtocol(id)[0]
  providerId.value = preset?.id ?? CUSTOM_PROVIDER
  draft.value.aiBaseUrl = preset?.baseUrl ?? defaultBaseUrl(id)
  draft.value.aiModels = []
  draft.value.aiModel = ''
  testResult.value = ''
  void saveConfig()
  scheduleLoadModels()
}

function applyProvider(id: string, persist = true) {
  providerId.value = id
  testResult.value = ''
  const preset = providersForProtocol(protocol.value).find((p) => p.id === id)
  if (preset) {
    draft.value.aiBaseUrl = preset.baseUrl
    draft.value.aiModels = []
    draft.value.aiModel = ''
    availableModels.value = []
  }
  if (persist) {
    void saveConfig()
    scheduleLoadModels()
  }
}

watch(
  () => draft.value.aiBaseUrl,
  (url) => {
    const found = providerFromBaseUrl(url, protocol.value)
    if (found && found.id !== providerId.value) providerId.value = found.id
    else if (!found && providerId.value !== CUSTOM_PROVIDER) providerId.value = CUSTOM_PROVIDER
  },
)

watch(
  [() => draft.value.aiProtocol, () => draft.value.aiBaseUrl, () => draft.value.aiApiKey],
  scheduleLoadModels,
)

watch(configOpen, (open) => {
  if (open) scheduleLoadModels()
})

async function saveConfig() {
  const models = [...new Set((draft.value.aiModels ?? []).filter(Boolean))]
  let model = draft.value.aiModel ?? ''
  if (!model || !models.includes(model)) model = models[0] ?? model
  draft.value.aiModels = models
  draft.value.aiModel = model
  store.settings = {
    ...store.settings,
    aiProtocol: draft.value.aiProtocol ?? 'openai',
    aiBaseUrl: draft.value.aiBaseUrl,
    aiApiKey: draft.value.aiApiKey,
    aiModel: model,
    aiModels: models,
    aiPrompt: draft.value.aiPrompt,
  }
  applyTheme()
  applyLanguage(store.settings.language)
  try {
    await actions.updateSettings()
    saveState.value = t('saved')
  } catch (e) {
    saveState.value = String(e)
  }
}

async function testConnection() {
  testing.value = true
  testResult.value = ''
  try {
    const model = draft.value.aiModel || draft.value.aiModels?.[0] || ''
    const res = await api.testAiConnection(
      protocol.value,
      draft.value.aiBaseUrl ?? '',
      draft.value.aiApiKey ?? '',
      model,
    )
    testOk.value = true
    testResult.value = t('connectionOk', { model: res })
  } catch (e) {
    testOk.value = false
    testResult.value = t('connectionFail', { msg: e instanceof Error ? e.message : String(e) })
  } finally {
    testing.value = false
  }
}

function toggleModel(id: string) {
  const set = new Set(draft.value.aiModels ?? [])
  if (set.has(id)) set.delete(id)
  else set.add(id)
  draft.value.aiModels = [...set]
  if (!draft.value.aiModel || !set.has(draft.value.aiModel)) {
    draft.value.aiModel = draft.value.aiModels[0] ?? ''
  }
  void saveConfig()
}

function selectAllFiltered() {
  const set = new Set(draft.value.aiModels ?? [])
  for (const model of filteredModels.value) set.add(model.id)
  draft.value.aiModels = [...set]
  if (!draft.value.aiModel) draft.value.aiModel = draft.value.aiModels[0] ?? ''
  void saveConfig()
}

function clearModels() {
  draft.value.aiModels = []
  draft.value.aiModel = ''
  void saveConfig()
}

function addManualModel() {
  const id = manualModel.value.trim()
  if (!id) return
  if (!availableModels.value.some((m) => m.id === id)) {
    availableModels.value.push({ id, label: id })
  }
  if (!isModelSelected(id)) draft.value.aiModels = [...(draft.value.aiModels ?? []), id]
  if (!draft.value.aiModel) draft.value.aiModel = id
  manualModel.value = ''
  void saveConfig()
}

function resetPrompt() {
  draft.value.aiPrompt = DEFAULT_WEEKLY_PROMPT
  void saveConfig()
}

// 其他窗口改动设置时同步配置草稿（编辑中不打断）
watch(
  () => [
    store.settings.aiProtocol,
    store.settings.aiBaseUrl,
    store.settings.aiApiKey,
    store.settings.aiModel,
    store.settings.aiModels,
    store.settings.aiPrompt,
  ],
  () => {
    if (configOpen.value) return
    draft.value = { ...store.settings }
    providerId.value = providerFromBaseUrl(draft.value.aiBaseUrl, draft.value.aiProtocol)?.id ?? CUSTOM_PROVIDER
  },
)

onUnmounted(() => {
  if (loadTimer) window.clearTimeout(loadTimer)
})

onMounted(() => {
  applyTheme()
  if (!store.loaded) void actions.init()
  const r = weekRange(store.today)
  customFrom.value = r.from
  customTo.value = r.to
  void scrollToBottom()
})
</script>

<template>
  <main class="ai-chat">
    <header class="ai-head titlebar" data-tauri-drag-region>
      <AppIcon name="sparkles" :size="19" />
      <b>{{ t('aiAssistant') }}</b>
      <div class="spacer" data-tauri-drag-region />
      <button class="icon-btn" :aria-label="t('clearChat')" :title="t('clearChat')" @click="clearChat">
        <AppIcon name="trash" :size="17" />
      </button>
      <button
        class="icon-btn"
        :aria-label="t('chatSettings')"
        :title="t('chatSettings')"
        :aria-pressed="configOpen"
        @click="configOpen = !configOpen"
      >
        <AppIcon name="settings" :size="17" />
      </button>
      <span class="win-divider" aria-hidden="true" />
      <button class="icon-btn win-close" :aria-label="t('close')" :title="t('close')" @click="$emit('close')">
        <AppIcon name="x" :size="16" />
      </button>
    </header>

    <section class="period-bar">
      <span class="hint">{{ t('from') }} ~ {{ t('to') }}</span>
      <button
        v-for="p in periods"
        :key="p"
        class="period-btn"
        :class="{ active: period === p }"
        :aria-pressed="period === p"
        @click="period = p"
      >
        {{ t({ week: 'periodWeek', lastWeek: 'periodLastWeek', month: 'periodMonth', custom: 'periodCustom' }[p]) }}
      </button>
      <template v-if="period === 'custom'">
        <input type="date" v-model="customFrom" :aria-label="t('from')" />
        <span class="hint">~</span>
        <input type="date" v-model="customTo" :aria-label="t('to')" />
      </template>
      <div class="spacer" />
      <select
        v-if="currentModels.length"
        class="model-picker"
        :value="store.settings.aiModel || ''"
        :aria-label="t('currentModel')"
        @change="switchModel(($event.target as HTMLSelectElement).value)"
      >
        <option v-for="model in currentModels" :key="model" :value="model">{{ model }}</option>
      </select>
      <span v-else class="hint model-warning">{{ t('needModel') }}</span>
      <button class="primary generate-btn" :disabled="!canGenerate" @click="generateReport">
        <AppIcon name="sparkles" :size="15" />
        {{ streaming ? t('streaming') : t('generate') }}
      </button>
    </section>

    <div v-if="!configured" class="need-config">{{ t('needConfig') }}</div>

    <div ref="listRef" class="msg-list">
      <div v-if="!messages.length" class="empty">{{ t('chatIntro') }}</div>
      <div
        v-for="message in messages"
        :key="message.id"
        class="msg"
        :class="[message.role, { error: message.error }]"
      >
        <span class="msg-role">{{ message.role === 'user' ? t('send') : t('aiAssistant') }}</span>
        <div class="msg-body">
          <b v-if="message.display" class="msg-display">{{ message.display }}</b>
          <span class="msg-content">{{ message.content }}</span>
          <span v-if="streaming && message.role === 'assistant' && message.content" class="caret">▍</span>
          <button v-if="message.error" class="mini retry-btn" @click="retry(message)">
            <AppIcon name="retry" :size="13" /> {{ t('retry') }}
          </button>
        </div>
      </div>
    </div>

    <footer class="composer">
      <textarea
        v-model="input"
        :placeholder="t('chatPlaceholder')"
        :disabled="streaming || !configured"
        rows="2"
        @keydown.enter.exact.prevent="sendMessage"
      />
      <button class="primary send-btn" :disabled="!input.trim() || streaming || !configured" @click="sendMessage">
        <AppIcon name="sparkles" :size="16" />
        {{ t('send') }}
      </button>
    </footer>

    <aside v-if="configOpen" class="config-drawer">
      <div class="set-head">
        <b>{{ t('chatSettings') }}</b>
        <div class="spacer" />
        <button class="icon-btn" :aria-label="t('close')" @click="configOpen = false"><AppIcon name="x" /></button>
      </div>

      <div class="config-tabs" role="tablist">
        <button
          v-for="tab in configTabs"
          :key="tab"
          class="config-tab"
          :class="{ active: configTab === tab }"
          role="tab"
          :aria-selected="configTab === tab"
          @click="configTab = tab"
        >
          {{ t(tab === 'provider' ? 'tabProvider' : 'tabPrompt') }}
        </button>
      </div>

      <template v-if="configTab === 'provider'">
        <div class="set-row">
          <label>{{ t('protocol') }}</label>
          <select
            class="config-protocol"
            :value="draft.aiProtocol ?? 'openai'"
            @change="applyProtocol(($event.target as HTMLSelectElement).value as AiProtocol)"
          >
            <option v-for="p in protocolOptions" :key="p.id" :value="p.id">{{ p.label }}</option>
          </select>
        </div>
        <div class="set-row">
          <label>{{ t('provider') }}</label>
          <select class="config-provider" :value="providerId" @change="applyProvider(($event.target as HTMLSelectElement).value)">
            <option v-for="p in protocolProviders" :key="p.id" :value="p.id">{{ p.name }}</option>
            <option :value="CUSTOM_PROVIDER">{{ t('customProvider') }}</option>
          </select>
        </div>
        <div class="set-row">
          <label>{{ t('apiUrl') }}</label>
          <input v-model="draft.aiBaseUrl" class="config-base" placeholder="https://api.openai.com/v1" @change="saveConfig" />
        </div>
        <div class="set-row">
          <label>{{ t('apiKey') }}</label>
          <input v-model="draft.aiApiKey" class="config-key" type="password" placeholder="sk-..." @change="saveConfig" />
        </div>

        <div class="set-row">
          <label>{{ t('model') }}</label>
          <button
            class="mini refresh-models-btn"
            :disabled="loadingModels || !draft.aiBaseUrl || !draft.aiApiKey"
            @click="loadModels"
          >
            {{ loadingModels ? t('loadingModels') : t('refreshModels') }}
          </button>
          <span class="hint">{{ availableModels.length ? t('modelCount', { count: availableModels.length }) : '' }}</span>
          <span v-if="selectedCount" class="hint">{{ t('selectedCount', { count: selectedCount }) }}</span>
        </div>
        <div v-if="availableModels.length" class="model-tools">
          <input v-model="modelFilter" class="config-model-search" :placeholder="t('modelSearch')" />
          <button class="mini" @click="selectAllFiltered">{{ t('selectAllModels') }}</button>
          <button class="mini" @click="clearModels">{{ t('clearModels') }}</button>
        </div>
        <div v-if="filteredModels.length" class="model-list">
          <label v-for="m in filteredModels" :key="m.id" class="model-item">
            <input type="checkbox" :checked="isModelSelected(m.id)" @change="toggleModel(m.id)" />
            <span class="model-label">{{ m.label }}</span>
            <small v-if="m.label !== m.id">{{ m.id }}</small>
          </label>
        </div>
        <div v-if="modelError" class="hint err">{{ modelError }}</div>
        <div class="set-row">
          <label>{{ t('manualModel') }}</label>
          <input
            v-model="manualModel"
            class="config-manual-model"
            :placeholder="t('manualModelHint')"
            @keydown.enter.prevent="addManualModel"
          />
          <button class="mini add-model-btn" @click="addManualModel">{{ t('addModel') }}</button>
        </div>
        <div class="set-row">
          <span class="spacer" />
          <button
            class="mini test-btn"
            :disabled="testing || !draft.aiBaseUrl || !draft.aiApiKey || !draft.aiModel"
            @click="testConnection"
          >
            {{ testing ? t('testing') : t('testConnection') }}
          </button>
        </div>
        <div v-if="testResult" class="hint" :class="testOk ? 'ok' : 'err'">{{ testResult }}</div>
        <div class="hint">{{ t('aiHint') }}</div>
      </template>

      <template v-else>
        <textarea v-model="draft.aiPrompt" class="config-prompt" rows="9" @change="saveConfig" />
        <div class="hint">{{ t('promptVariables') }}</div>
        <button class="mini reset-btn" @click="resetPrompt">{{ t('resetDefault') }}</button>
      </template>

      <div class="config-actions">
        <span class="hint">{{ saveState }}</span>
        <button class="primary save-btn" @click="saveConfig">{{ t('save') }}</button>
      </div>
    </aside>
  </main>
</template>

<style scoped>
.ai-chat {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
  color: var(--fg);
  background: transparent;
}
.ai-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  padding: 10px 12px;
  border-bottom: 1px solid var(--glass-border);
  background: var(--glass-bg);
  backdrop-filter: var(--glass-blur);
  user-select: none;
}
.ai-head b { font-size: 15px; }
.icon-btn { width: 32px; height: 32px; min-width: 32px; min-height: 32px; }
button.win-close:hover { background: #e5484d; color: #fff; }

.period-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
  flex-wrap: wrap;
  padding: 8px 12px;
  background: var(--glass-bg);
  border-bottom: 1px solid var(--glass-border);
}
.period-btn {
  font-size: 12px;
  padding: 4px 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: transparent;
  color: var(--fg-muted);
  min-height: 28px;
}
.period-btn.active { color: var(--accent); border-color: var(--accent); background: var(--accent-soft); }
.period-bar input[type="date"] { width: 132px; font-size: 12px; padding: 4px 6px; }
.model-picker {
  max-width: 170px;
  min-height: 28px;
  font-size: 12px;
  padding: 3px 6px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--card);
  color: var(--fg);
}
.model-warning { font-size: 11px; }
.generate-btn { font-size: 12px; padding: 4px 12px; }

.need-config {
  flex: none;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
}
.msg-list { flex: 1; min-height: 0; overflow-y: auto; padding: 14px 12px; display: flex; flex-direction: column; gap: 12px; }
.msg { max-width: 88%; display: flex; flex-direction: column; gap: 3px; }
.msg.user { align-self: flex-end; align-items: flex-end; }
.msg.assistant { align-self: flex-start; }
.msg-role { font-size: 10px; color: var(--fg-dim); }
.msg-body {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 13px;
  line-height: 1.65;
  padding: 8px 12px;
  border-radius: 12px;
  background: var(--glass-strong);
  border: 1px solid var(--glass-border);
  backdrop-filter: var(--glass-blur);
}
.msg.user .msg-body { background: var(--accent-soft); border-color: transparent; }
.msg.error .msg-body { color: var(--danger); border-color: var(--danger); }
.msg-display { display: block; font-size: 12px; color: var(--accent); margin-bottom: 4px; }
.caret { color: var(--accent); animation: blink 1s step-end infinite; }
@keyframes blink { 50% { opacity: 0; } }
.retry-btn { margin-top: 6px; }

.composer {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  flex: none;
  padding: 10px 12px 12px;
  border-top: 1px solid var(--glass-border);
  background: var(--glass-bg);
  backdrop-filter: var(--glass-blur);
}
.composer textarea {
  flex: 1;
  min-width: 0;
  resize: none;
  font: inherit;
  font-size: 13px;
  line-height: 1.5;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--card);
  color: var(--fg);
}
.send-btn { flex: none; }

.config-drawer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(400px, 94vw);
  overflow-y: auto;
  padding: 16px;
  background: var(--glass-strong);
  backdrop-filter: var(--glass-blur);
  border-left: 1px solid var(--glass-border);
  box-shadow: var(--glass-shadow);
  z-index: 20;
}
.config-drawer .set-head { display: flex; align-items: center; margin-bottom: 12px; }
.config-tabs {
  display: flex;
  gap: 4px;
  margin-bottom: 14px;
  border-bottom: 1px solid var(--glass-border);
}
.config-tab {
  flex: 1;
  min-height: 34px;
  font-size: 13px;
  border: none;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--fg-muted);
}
.config-tab.active { color: var(--accent); border-bottom-color: var(--accent); font-weight: 600; }
.config-drawer .set-row { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 10px; }
.config-drawer label { min-width: 66px; font-size: 12px; color: var(--fg-muted); }
.config-drawer input:not([type="checkbox"]), .config-drawer select {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  padding: 5px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--card);
  color: var(--fg);
}
.model-tools { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }
.model-tools .config-model-search { flex: 1; min-width: 0; }
.model-list {
  max-height: 190px;
  overflow-y: auto;
  margin-bottom: 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--card);
}
.config-drawer .model-item {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 5px 8px;
  font-size: 12px;
  cursor: pointer;
}
.config-drawer .model-item:hover { background: var(--hover); }
.model-item input { flex: none; margin: 0; }
.model-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.model-item small { max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--fg-dim); font-size: 10px; }
.config-drawer textarea.config-prompt {
  width: 100%;
  font: inherit;
  font-size: 12px;
  padding: 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--card);
  color: var(--fg);
  resize: vertical;
}
.config-actions { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
.set-section { font-size: 12px; font-weight: 600; color: var(--fg-muted); margin: 14px 0 8px; }
.hint.ok { color: var(--accent); }
.hint.err { color: var(--danger); }
</style>
