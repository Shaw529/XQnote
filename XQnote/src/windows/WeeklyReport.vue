<script setup lang="ts">
import { computed, ref } from 'vue'
import { store } from '../store'
import * as api from '../api'
import { t } from '../i18n'
import { weekRange } from '../utils/date'
import AppIcon from '../components/AppIcon.vue'
import { buildWeeklyPrompt } from '../utils/aiPrompt'

const emit = defineEmits<{ (e: 'close'): void }>()

const loading = ref(false)
const error = ref('')
const report = ref('')

const range = computed(() => weekRange(store.today))
const doneThisWeek = computed(() =>
  store.todos.filter((t) => t.done && t.date && t.date >= range.value.from && t.date <= range.value.to),
)

const configured = computed(() => !!store.settings.aiBaseUrl && !!store.settings.aiApiKey)

async function generate() {
  if (!configured.value || loading.value) return
  loading.value = true
  error.value = ''
  try {
    const lines = doneThisWeek.value.map((t) => `- [x] ${t.title} (${t.date})`).join('\n')
    const prompt = buildWeeklyPrompt(store.settings.aiPrompt, {
      items: lines || '（本周暂无已完成事项）',
      from: range.value.from,
      to: range.value.to,
    })
    report.value = await api.aiReport(
      store.settings.aiBaseUrl!.replace(/\/$/, ''),
      store.settings.aiApiKey!,
      store.settings.aiModel || 'gpt-4o-mini',
      prompt,
    )
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="overlay-mask" @click.self="emit('close')">
    <div class="report">
      <div class="set-head">
        <b>{{ t('weeklyReport') }}</b>
        <span class="hint">{{ range.from }} ~ {{ range.to }}</span>
        <div class="spacer" />
        <button class="icon-btn" :aria-label="t('close')" @click="emit('close')"><AppIcon name="x" /></button>
      </div>
      <div v-if="!configured" class="empty small">请先在设置中填写接口地址与 API Key</div>
      <template v-else>
        <button class="primary" :disabled="loading" @click="generate">
          {{ loading ? t('generating') : t('generate') }}
        </button>
        <div class="hint">{{ t('promptCustomHint') }}</div>
        <div v-if="error" class="err">
          {{ t('aiError', { msg: error }) }}
          <button class="mini" @click="generate"><AppIcon name="retry" :size="14" /> {{ t('retry') }}</button>
        </div>
        <pre v-if="report" class="result">{{ report }}</pre>
        <div v-else-if="!loading && !error" class="hint">{{ t('aiEmpty') }}</div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.report { background: var(--glass-strong); backdrop-filter: var(--glass-blur); border: 1px solid var(--glass-border); color: var(--fg); border-radius: 18px; padding: 18px; width: min(560px, 92vw); max-height: 84vh; overflow: auto; box-shadow: var(--glass-shadow); }
.set-head { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.err { color: var(--danger); font-size: 12px; margin: 10px 0; }
.mini { font-size: 12px; border: 1px solid var(--border); border-radius: 6px; background: transparent; color: var(--fg); }
.result { white-space: pre-wrap; word-break: break-word; background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 12px; font-family: inherit; line-height: 1.6; }
</style>
