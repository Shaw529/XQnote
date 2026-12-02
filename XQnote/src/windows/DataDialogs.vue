<script setup lang="ts">
import { computed, ref } from 'vue'
import { store, actions } from '../store'
import * as api from '../api'
import type { ExportFormat } from '../api'
import { t } from '../i18n'
import { shiftDate } from '../utils/date'
import { parseTodoText, formatTodoLine } from '../utils/import'
import type { ParsedLine } from '../utils/import'
import type { Todo } from '../types'
import AppIcon from '../components/AppIcon.vue'

defineProps<{ mode: 'export' | 'import' }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'imported', count: number): void }>()

const fmt = ref<ExportFormat>('md')
const from = ref(shiftDate(store.today, -7))
const to = ref(store.today)
const busy = ref(false)
const message = ref('')

const raw = ref('')
const lines = computed<ParsedLine[]>(() => parseTodoText(raw.value))
const previews = computed<Todo[]>(() =>
  lines.value.slice(0, 50).map((l) => ({
    ...l,
    title: l.title,
    date: l.date,
    time: l.time,
    id: '',
    description: '',
    repeat: 'none' as const,
    color: null,
    parentId: null,
    createdAt: 0,
    updatedAt: 0,
  })),
)

async function doExport() {
  busy.value = true
  message.value = ''
  try {
    const path = await api.exportTodos(fmt.value, from.value || null, to.value || null)
    message.value = t('exportDone', { path })
  } catch (e) {
    message.value = String(e)
  } finally {
    busy.value = false
  }
}

async function doImport() {
  if (!lines.value.length) return
  busy.value = true
  try {
    const created = await actions.importLines(lines.value, store.today)
    emit('imported', created.length)
    emit('close')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="overlay-mask" @click.self="emit('close')">
    <div class="dlg">
      <div class="set-head">
        <b>{{ mode === 'export' ? t('export') : t('import') }}</b>
        <div class="spacer" />
        <button class="icon-btn" :aria-label="t('close')" @click="emit('close')"><AppIcon name="x" /></button>
      </div>

      <template v-if="mode === 'export'">
        <label class="fld">{{ t('exportFormat') }}</label>
        <select v-model="fmt">
          <option value="md">Markdown</option>
          <option value="csv">CSV (Excel)</option>
          <option value="html">HTML</option>
          <option value="txt">Text</option>
        </select>
        <div class="row">
          <div><label class="fld">{{ t('from') }}</label><input v-model="from" type="date" /></div>
          <div><label class="fld">{{ t('to') }}</label><input v-model="to" type="date" /></div>
        </div>
        <div class="set-actions"><button class="primary" :disabled="busy" @click="doExport">{{ t('export') }}</button></div>
        <pre v-if="message" class="msg">{{ message }}</pre>
      </template>

      <template v-else>
        <div class="hint">{{ t('importHint') }}</div>
        <textarea v-model="raw" rows="8" class="wide" />
        <div class="hint">{{ t('importPreview', { count: lines.length }) }}</div>
        <div class="preview">
          <div v-for="(p, i) in previews" :key="i" class="preview-line">{{ formatTodoLine(p) }}</div>
          <div v-if="!previews.length" class="empty small">—</div>
        </div>
        <div class="set-actions"><button class="primary" :disabled="busy || !lines.length" @click="doImport">{{ t('confirmImport') }}</button></div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.dlg { background: var(--glass-strong); backdrop-filter: var(--glass-blur); border: 1px solid var(--glass-border); color: var(--fg); border-radius: 18px; padding: 18px; width: min(520px, 92vw); max-height: 84vh; overflow: auto; box-shadow: var(--glass-shadow); }
.set-head { display: flex; align-items: center; margin-bottom: 12px; }
.fld { display: block; font-size: 12px; color: var(--fg-dim); margin: 10px 0 4px; }
.wide, .row input, select { width: 100%; }
.row { display: flex; gap: 12px; }
.row > div { flex: 1; min-width: 0; }
textarea { resize: vertical; font-family: inherit; border: 1px solid var(--border); border-radius: 6px; padding: 8px; background: var(--card); color: var(--fg); }
.preview { max-height: 160px; overflow: auto; border: 1px solid var(--border); border-radius: 8px; margin: 8px 0; padding: 6px; font-size: 12px; }
.preview-line { padding: 2px 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.set-actions { display: flex; justify-content: flex-end; margin-top: 14px; }
.msg { white-space: pre-wrap; word-break: break-all; font-size: 12px; color: var(--fg-dim); }
</style>
