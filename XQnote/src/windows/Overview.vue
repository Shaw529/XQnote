<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { store, actions } from '../store'
import type { Todo } from '../types'
import { t } from '../i18n'
import { monthGrid, shiftMonth, weekdayName } from '../utils/date'
import { holidayOf } from '../utils/holidays'
import * as api from '../api'
import AppIcon from '../components/AppIcon.vue'
import ConfirmDialog from '../components/ConfirmDialog.vue'

defineEmits<{ (e: 'close'): void }>()

const currentMonth = ref(store.today.slice(0, 7))
const selected = ref<Set<string>>(new Set())
const activeId = ref<string | null>(null)
const menu = ref<{ x: number; y: number; id: string } | null>(null)
const message = ref('')
const pendingTodo = ref<Todo | null>(null)
const confirmBatch = ref(false)

const confirmOpen = computed(() => pendingTodo.value !== null || confirmBatch.value)
const confirmMessage = computed(() =>
  pendingTodo.value
    ? t('deleteConfirm', { title: pendingTodo.value.title })
    : t('deleteConfirm', { title: `${selected.value.size} 项` }),
)

const cells = computed(() => monthGrid(currentMonth.value))
/** 月历行数随月份变化（5/6 周），网格行高据此均分并铺满窗口 */
const calendarRows = computed(() => Math.ceil(cells.value.length / 7))
const monthTodos = computed(() => store.todos.filter((x) => x.date?.startsWith(currentMonth.value) && !x.parentId))
const activeTodo = computed(() => store.todos.find((x) => x.id === activeId.value) ?? null)

function todosOn(date: string): Todo[] {
  return store.todos.filter((x) => x.date === date && !x.parentId)
}

/** 每格缩略显示，最多 3 条，其余折叠为 +N，避免把月历撑大 */
const MAX_PER_DAY = 3
function shownTodos(date: string): Todo[] {
  return todosOn(date).slice(0, MAX_PER_DAY)
}
function hiddenCount(date: string): number {
  return Math.max(0, todosOn(date).length - MAX_PER_DAY)
}

function monthLabel(m: string): string {
  const [y, mm] = m.split('-')
  return `${y}年${Number(mm)}月`
}

function toggle(todo: Todo) {
  activeId.value = todo.id
  void actions.toggleDone(todo)
}

function toggleSelected(id: string) {
  const set = new Set(selected.value)
  if (set.has(id)) set.delete(id)
  else set.add(id)
  selected.value = set
}

function toggleSelectAll() {
  const all = monthTodos.value
  selected.value = selected.value.size === all.length ? new Set() : new Set(all.map((x) => x.id))
}

async function batch(done: boolean) {
  const list = monthTodos.value.filter((x) => selected.value.has(x.id) && x.done !== done)
  await actions.batchDone(list, done)
  selected.value = new Set()
}

function askBatchDelete() {
  if (!selected.value.size) return
  confirmBatch.value = true
}

async function performDelete() {
  const todo = pendingTodo.value
  pendingTodo.value = null
  if (todo) {
    await actions.remove(todo)
    return
  }
  const list = monthTodos.value.filter((x) => selected.value.has(x.id))
  for (const item of list) await actions.remove(item)
  selected.value = new Set()
  confirmBatch.value = false
}

async function completeAll(date: string) {
  await actions.batchDone(todosOn(date).filter((x) => !x.done), true)
}

async function exportMonth() {
  const from = `${currentMonth.value}-01`
  const to = `${currentMonth.value}-${String(cells.value.filter((c) => c.day).length).padStart(2, '0')}`
  try {
    const path = await api.exportTodos('md', from, to)
    message.value = t('exportDone', { path })
  } catch (e) {
    message.value = String(e)
  }
}

function openMenu(e: MouseEvent, todo: Todo) {
  menu.value = { x: e.clientX, y: e.clientY, id: todo.id }
}

async function menuAction(kind: 'done' | 'undone' | 'delete') {
  const todo = store.todos.find((x) => x.id === menu.value?.id)
  menu.value = null
  if (!todo) return
  if (kind === 'delete') pendingTodo.value = todo
  else if (todo.done !== (kind === 'done')) await actions.toggleDone(todo)
}

function onKeydown(e: KeyboardEvent) {
  if (!(e.ctrlKey || e.metaKey)) return
  const key = e.key.toLowerCase()
  if (key === 'a') {
    e.preventDefault()
    selected.value = new Set(monthTodos.value.map((x) => x.id))
  } else if (key === 'c' && selected.value.size) {
    const text = monthTodos.value
      .filter((x) => selected.value.has(x.id))
      .map((x) => `- [${x.done ? 'x' : ' '}] ${x.title} (${x.date})`)
      .join('\n')
    void navigator.clipboard?.writeText(text)
  } else if (key === 'v') {
    void navigator.clipboard?.readText().then((text) => {
      const lines = text.split(/\r?\n/).map((l) => l.replace(/^- \[[ xX]\] /, '').replace(/\s*\([^)]*\)\s*$/, '')).filter(Boolean)
      void actions.importLines(lines.map((title) => ({ title, done: false, date: currentMonth.value + '-01', time: null })), null)
    })
  } else if (e.key === 'Delete' && selected.value.size) {
    askBatchDelete()
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <main class="overview-app">
    <header class="ov-head titlebar" data-tauri-drag-region>
      <button class="mini icon-btn" data-tauri-drag-region :title="t('monthPrev')" :aria-label="t('monthPrev')" @click="currentMonth = shiftMonth(currentMonth, -1)">
        <AppIcon name="chevronLeft" :size="16" />
      </button>
      <b data-tauri-drag-region>{{ monthLabel(currentMonth) }}</b>
      <button class="mini icon-btn" data-tauri-drag-region :title="t('monthNext')" :aria-label="t('monthNext')" @click="currentMonth = shiftMonth(currentMonth, 1)">
        <AppIcon name="chevronRight" :size="16" />
      </button>
      <div class="spacer" data-tauri-drag-region />
      <button class="mini" @click="exportMonth"><AppIcon name="download" :size="15" /> {{ t('exportMonth') }}</button>
      <button class="icon-btn" :aria-label="t('close')" :title="t('close')" @click="$emit('close')"><AppIcon name="x" /></button>
    </header>

    <div class="ov-batch">
      <button class="mini" @click="toggleSelectAll">{{ t('selectAll') }}</button>
      <button class="mini" @click="batch(true)">{{ t('batchDone') }}</button>
      <button class="mini" @click="batch(false)">{{ t('batchUndone') }}</button>
      <button class="mini danger" @click="askBatchDelete">{{ t('batchDelete') }}</button>
      <span v-if="message" class="hint msg">{{ message }}</span>
    </div>

    <div
      class="ov-grid"
      :style="{ gridTemplateRows: `auto repeat(${calendarRows}, minmax(48px, 1fr))` }"
    >
      <span v-for="w in ['日', '一', '二', '三', '四', '五', '六']" :key="w" class="ov-wd">{{ w }}</span>
      <div v-for="(c, i) in cells" :key="i" class="ov-cell" :class="{ blank: !c.day, today: c.date === store.today }">
        <template v-if="c.day">
          <div class="ov-day">
            {{ c.day }}
            <span class="ov-weekday">{{ weekdayName(c.date, store.settings.language) }}</span>
            <span v-if="holidayOf(c.date)" class="holiday">{{ holidayOf(c.date) }}</span>
            <button
              v-if="todosOn(c.date).some((x) => !x.done)"
              class="ov-done-all"
              :aria-label="t('completeAll')"
              :title="t('completeAll')"
              @click.stop="completeAll(c.date)"
            >
              <AppIcon name="check" :size="10" />
            </button>
          </div>
          <div
            v-for="todo in shownTodos(c.date)"
            :key="todo.id"
            class="ov-todo"
            :class="{ done: todo.done, active: activeId === todo.id }"
            :title="todo.title + (todo.description ? '\n' + todo.description : '')"
            @click="toggle(todo)"
            @contextmenu.prevent="openMenu($event, todo)"
          >
            <input type="checkbox" :checked="selected.has(todo.id)" @click.stop @change="toggleSelected(todo.id)" />
            <span class="dot" :style="{ background: todo.color || 'var(--accent)' }" />
            <span class="txt">{{ todo.title }}</span>
          </div>
          <span v-if="hiddenCount(c.date)" class="ov-more">+{{ hiddenCount(c.date) }}</span>
        </template>
      </div>
    </div>

    <div v-if="activeTodo" class="ov-detail">
      <b>{{ activeTodo.title }}</b>
      <span class="hint">{{ activeTodo.date }} {{ activeTodo.time || '' }}</span>
      <p>{{ activeTodo.description || '—' }}</p>
    </div>

      <div v-if="menu" class="ctx" :style="{ left: menu.x + 'px', top: menu.y + 'px' }" @click.self="menu = null">
        <button @click="menuAction('done')">{{ t('done') }}</button>
        <button @click="menuAction('undone')">{{ t('batchUndone') }}</button>
        <button class="danger" @click="menuAction('delete')">{{ t('delete') }}</button>
      </div>
      <ConfirmDialog
        v-if="confirmOpen"
        :message="confirmMessage"
        @confirm="performDelete"
        @cancel="pendingTodo = null; confirmBatch = false"
      />
    </main>
</template>

<style scoped>
.overview-app {
  display: flex;
  flex-direction: column;
  height: 100vh;
  padding: 0 16px 16px;
  overflow: hidden;
  color: var(--fg);
}
.ov-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  margin: 0 -16px 10px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--glass-border);
  background: var(--glass-bg);
  backdrop-filter: var(--glass-blur);
  user-select: none;
}
.ov-head b { font-size: 15px; }
.ov-batch { display: flex; align-items: center; gap: 8px; flex: none; margin-bottom: 10px; }
.mini { font-size: 12px; border: 1px solid var(--border); background: transparent; color: var(--fg); border-radius: 6px; cursor: pointer; padding: 2px 8px; }
.ov-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 3px; flex: 1; min-height: 0; overflow-y: auto; }
.ov-wd { text-align: center; font-size: 11px; color: var(--fg-dim); }
.ov-cell { border: 1px solid var(--border); border-radius: 6px; padding: 3px 4px; font-size: 11px; overflow: hidden; }
.ov-cell.blank { border: none; }
.ov-cell.today { border-color: var(--accent); }
.ov-day { color: var(--fg-dim); font-size: 10px; display: flex; gap: 4px; align-items: center; white-space: nowrap; overflow: hidden; }
.ov-weekday { font-size: 9px; color: var(--fg-dim); opacity: 0.85; }
.holiday { color: var(--danger); }
.ov-todo { display: flex; gap: 3px; align-items: center; cursor: pointer; overflow: hidden; white-space: nowrap; border-radius: 3px; padding: 0 2px; min-height: 14px; font-size: 10px; line-height: 14px; }
.ov-todo:hover, .ov-todo.active { background: var(--hover); }
.ov-todo .dot { width: 5px; height: 5px; border-radius: 50%; flex: none; }
.ov-todo .txt { overflow: hidden; text-overflow: ellipsis; flex: 1; }
.ov-todo.done .txt { text-decoration: line-through; color: var(--fg-dim); }
.ov-todo input[type="checkbox"] { width: 10px; height: 10px; margin: 0; accent-color: var(--accent); }
.ov-more { color: var(--fg-dim); font-size: 10px; padding-left: 3px; }
.ov-done-all { margin-left: auto; border: none; background: transparent; color: var(--accent); font-size: 10px; cursor: pointer; padding: 0 2px; min-height: 14px; min-width: 14px; }
.ov-detail { flex: none; margin-top: 10px; border-top: 1px solid var(--border); padding-top: 8px; font-size: 13px; }
.ov-detail .hint { margin-left: 8px; font-size: 11px; }
.ov-detail p { margin: 4px 0; color: var(--fg-dim); white-space: pre-wrap; }
.ctx { position: fixed; z-index: 200; background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 4px; display: flex; flex-direction: column; box-shadow: var(--glass-shadow); }
.ctx button { text-align: left; font-size: 12px; }
.msg { word-break: break-all; }
</style>
