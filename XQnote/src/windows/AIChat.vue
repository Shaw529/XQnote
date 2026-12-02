<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { store, actions, applyTheme } from '../store'
import { applyLanguage, t } from '../i18n'
import type { AppSettings } from '../types'
import * as api from '../api'
import type { ChatMessage } from '../api'
import AppIcon from '../components/AppIcon.vue'
import { AI_PROVIDERS, CUSTOM_PROVIDER, providerFromBaseUrl, modelsFor } from '../utils/aiProviders'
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

const configured = computed(() => !!store.settings.aiBaseUrl && !!store.settings.aiApiKey)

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
      history,
      store.settings.aiBaseUrl!.replace(/\/$/, ''),
      store.settings.aiApiKey!,
      store.settings.aiModel || 'gpt-4o-mini',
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
const providerId = ref(providerFromBaseUrl(draft.value.aiBaseUrl)?.id ?? CUSTOM_PROVIDER)
const modelOptions = ref<string[]>(modelsFor(providerId.value))
const testing = ref(false)
const testResult = ref('')
const testOk = ref(false)
const saveState = ref('')

function applyProvider(id: string, persist = true) {
  providerId.value = id
  modelOptions.value = modelsFor(id)
  testResult.value = ''
  const preset = AI_PROVIDERS.find((p) => p.id === id)
  if (preset) {
    draft.value.aiBaseUrl = preset.baseUrl
    draft.value.aiModel = preset.models[0]
  }
  if (persist) void saveConfig()
}

watch(
  () => draft.value.aiBaseUrl,
  (url) => {
    const found = providerFromBaseUrl(url)
    if (found && found.id !== providerId.value) applyProvider(found.id, false)
    else if (!found && providerId.value !== CUSTOM_PROVIDER) {
      providerId.value = CUSTOM_PROVIDER
      modelOptions.value = []
    }
  },
)

async function saveConfig() {
  store.settings = {
    ...store.settings,
    aiBaseUrl: draft.value.aiBaseUrl,
    aiApiKey: draft.value.aiApiKey,
    aiModel: draft.value.aiModel,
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
    const res = await api.testAiConnection(draft.value.aiBaseUrl ?? '', draft.value.aiApiKey ?? '', draft.value.aiModel ?? '')
    testOk.value = true
    testResult.value = t('connectionOk', { model: res })
  } catch (e) {
    testOk.value = false
    testResult.value = t('connectionFail', { msg: e instanceof Error ? e.message : String(e) })
  } finally {
    testing.value = false
  }
}

function resetPrompt() {
  draft.value.aiPrompt = DEFAULT_WEEKLY_PROMPT
  void saveConfig()
}

// 其他窗口改动设置时同步配置草稿（编辑中不打断）
watch(
  () => [store.settings.aiBaseUrl, store.settings.aiApiKey, store.settings.aiModel, store.settings.aiPrompt],
  () => {
    if (configOpen.value) return
    draft.value = { ...store.settings }
    providerId.value = providerFromBaseUrl(draft.value.aiBaseUrl)?.id ?? CUSTOM_PROVIDER
    modelOptions.value = modelsFor(providerId.value)
  },
)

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
          <label>{{ t('provider') }}</label>
        <select :value="providerId" @change="applyProvider(($event.target as HTMLSelectElement).value)">
          <option v-for="p in AI_PROVIDERS" :key="p.id" :value="p.id">{{ p.name }}</option>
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
        <input v-model="draft.aiModel" class="config-model" :list="modelOptions.length ? 'ai-models' : undefined" placeholder="gpt-4o-mini" @change="saveConfig" />
        <button class="mini test-btn" :disabled="testing || !draft.aiBaseUrl || !draft.aiApiKey || !draft.aiModel" @click="testConnection">
          {{ testing ? t('testing') : t('testConnection') }}
        </button>
        <datalist id="ai-models">
          <option v-for="m in modelOptions" :key="m" :value="m" />
        </datalist>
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
