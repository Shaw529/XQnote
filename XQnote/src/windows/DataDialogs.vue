<script setup lang="ts">
import { computed, ref } from 'vue'
import { store, actions } from '../store'
import * as api from '../api'
import type { ExportFormat } from '../api'
import { t } from '../i18n'
import { shiftDate } from '../utils/date'
import { detectFormat, parseTodoText, parsedToTodo } from '../utils/import'
import type { ImportFormat, ParsedLine } from '../utils/import'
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
const fileName = ref('')
const fallback = ref<'today' | 'inbox'>('today')
const skipDuplicates = ref(true)
const summary = ref('')
const importError = ref('')
const dragging = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
const PREVIEW_LIMIT = 50

const lines = computed<ParsedLine[]>(() => parseTodoText(raw.value, fileName.value))
const format = computed<ImportFormat>(() => detectFormat(raw.value, fileName.value))
const formatKey = computed(() => {
  switch (format.value) {
    case 'md': return 'formatMd'
    case 'csv': return 'formatCsv'
    case 'html': return 'formatHtml'
    case 'txt': return 'formatTxt'
    default: return 'formatPlain'
  }
})
const previews = computed<Todo[]>(() =>
  lines.value
    .slice(0, PREVIEW_LIMIT)
    .map((l) => parsedToTodo(l, fallback.value === 'today' ? store.today : null)),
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

async function loadFile(file: File) {
  try {
    raw.value = await file.text()
    fileName.value = file.name
    summary.value = ''
    importError.value = ''
  } catch (e) {
    importError.value = String(e)
  }
}

function chooseFile() {
  fileInput.value?.click()
}

function onFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) void loadFile(file)
  input.value = ''
}

function onDrop(e: DragEvent) {
  dragging.value = false
  const file = e.dataTransfer?.files?.[0]
  if (file) void loadFile(file)
}

async function doImport() {
  if (!lines.value.length) return
  busy.value = true
  importError.value = ''
  summary.value = ''
  try {
    const result = await actions.importItems(
      lines.value,
      fallback.value === 'today' ? store.today : null,
      { skipDuplicates: skipDuplicates.value },
    )
    summary.value = t('importSummary', { created: result.created.length, skipped: result.skipped })
    raw.value = ''
    fileName.value = ''
    emit('imported', result.created.length)
  } catch (e) {
    importError.value = String(e)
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
        <div class="file-row">
          <button class="mini" type="button" @click="chooseFile"><AppIcon name="upload" :size="15" /> {{ t('chooseFile') }}</button>
          <span v-if="fileName" class="file-name">{{ fileName }}</span>
          <input
            ref="fileInput"
            class="file-hidden"
            type="file"
            accept=".md,.markdown,.csv,.txt,.html,.htm,text/*"
            @change="onFileChange"
          />
        </div>
        <div
          class="drop-zone"
          :class="{ active: dragging }"
          @dragenter.prevent="dragging = true"
          @dragover.prevent="dragging = true"
          @dragleave.prevent="dragging = false"
          @drop.prevent="onDrop"
        >
          <textarea v-model="raw" rows="8" class="wide" :placeholder="t('dropHint')" />
        </div>
        <div class="import-meta">
          <span class="badge">{{ t(formatKey) }}</span>
          <span class="hint">{{ t('importPreview', { count: lines.length }) }}</span>
        </div>
        <div class="row import-options">
          <div>
            <label class="fld">{{ t('undatedTo') }}</label>
            <select v-model="fallback">
              <option value="today">{{ t('fallbackToday') }}</option>
              <option value="inbox">{{ t('fallbackInbox') }}</option>
            </select>
          </div>
          <label class="check"><input v-model="skipDuplicates" type="checkbox" /> {{ t('skipDuplicates') }}</label>
        </div>
        <div class="preview">
          <div v-for="(p, i) in previews" :key="i" class="preview-line">
            <span class="preview-title">{{ p.title }}</span>
            <span class="preview-meta">{{ p.date || t('inbox') }}{{ p.time ? ` ${p.time}` : '' }}</span>
            <span v-if="p.description" class="preview-desc">{{ p.description }}</span>
          </div>
          <div v-if="!previews.length" class="empty small">—</div>
          <div v-if="lines.length > PREVIEW_LIMIT" class="hint">
            {{ t('previewMore', { shown: PREVIEW_LIMIT, total: lines.length }) }}
          </div>
        </div>
        <div class="set-actions"><button class="primary" :disabled="busy || !lines.length" @click="doImport">{{ t('confirmImport') }}</button></div>
        <div v-if="summary" class="msg">{{ summary }}</div>
        <div v-if="importError" class="msg error">{{ importError }}</div>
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
.preview-line { display: flex; flex-wrap: wrap; gap: 6px; align-items: baseline; padding: 2px 0; }
.preview-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 70%; }
.preview-meta { color: var(--fg-dim); font-size: 11px; }
.preview-desc { flex-basis: 100%; color: var(--fg-dim); padding-left: 10px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.set-actions { display: flex; justify-content: flex-end; margin-top: 14px; }
.msg { white-space: pre-wrap; word-break: break-all; font-size: 12px; color: var(--fg-dim); }
.msg.error { color: #e0526e; }
.file-row { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
.file-name { font-size: 12px; color: var(--fg-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-hidden { display: none; }
.drop-zone { position: relative; margin-top: 8px; }
.drop-zone.active textarea { border-color: var(--accent, #4f8cff); }
.import-meta { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.badge { font-size: 11px; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--border); color: var(--fg-dim); }
.import-options { align-items: flex-end; margin-top: 4px; }
.check { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--fg-dim); white-space: nowrap; padding-bottom: 6px; }
</style>
