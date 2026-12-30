<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { store, actions, sortTodos } from './store'
import type { SortMode } from './store'
import type { Todo, FocusTimerState, CountdownTimerState } from './types'
import { t } from './i18n'
import * as api from './api'
import { timerStore, initTimerSync, disposeTimerSync } from './utils/timerSync'
import { formatClock, timerRemainingRatio } from './utils/timer'
import { updateStore, updateAvailable, dismissUpdate, initUpdateCheck } from './utils/update'
import { shiftDate as shiftDateStr, weekDates, weekdayName } from './utils/date'
import Settings from './windows/Settings.vue'
import Pomodoro from './windows/Pomodoro.vue'
import Countdown from './windows/Countdown.vue'
import TodoDetail from './windows/TodoDetail.vue'
import DataDialogs from './windows/DataDialogs.vue'
import AppIcon from './components/AppIcon.vue'
import ConfirmDialog from './components/ConfirmDialog.vue'

const selectedDate = ref(store.today)
const winWidth = ref(typeof window === 'undefined' ? 400 : window.innerWidth)
const detailTodo = ref<Todo | null>(null)
const pendingNewId = ref<string | null>(null)
const draggingId = ref<string | null>(null)
const sortMode = ref<SortMode>('time')
const expanded = ref<Set<string>>(new Set())
const subParentId = ref<string | null>(null)
const subTitle = ref('')
const subSubmitting = ref(false)
const subError = ref('')
const subInput = ref<HTMLInputElement | HTMLInputElement[] | null>(null)
const inboxAdding = ref(false)
const inboxTitle = ref('')
const inboxInput = ref<HTMLInputElement | null>(null)
const targetDates = reactive<Record<string, string>>({})
/** 每个待办的排期弹层：null 表示全部关闭，避免多行日期框互相干扰 */
const scheduleOpen = ref<string | null>(null)

function targetDateFor(todo: Todo): string {
  if (!targetDates[todo.id]) targetDates[todo.id] = selectedDate.value
  return targetDates[todo.id]
}

async function scheduleInbox(todo: Todo) {
  const date = targetDates[todo.id] || selectedDate.value
  await actions.moveTodo(todo, date)
  delete targetDates[todo.id]
  scheduleOpen.value = null
}

/** 点击「排到」才弹出日期插件；同一次只展开一条 */
async function openSchedule(todo: Todo) {
  scheduleOpen.value = scheduleOpen.value === todo.id ? null : todo.id
  if (scheduleOpen.value !== todo.id) return
  await nextTick()
  document.querySelector<HTMLInputElement>(`.date-pop[data-todo="${todo.id}"] input[type="date"]`)?.showPicker?.()
}

function cancelSchedule() {
  scheduleOpen.value = null
}

function focusSubInput() {
  const el = (Array.isArray(subInput.value) ? subInput.value[0] : subInput.value) as HTMLInputElement | undefined
  if (!el) return
  el.focus?.()
  // 列表刷新后的下一帧再兜底聚焦一次，避免快速连续添加时焦点掉到 body
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      if (!el.isConnected) return
      const active = document.activeElement
      if (!active || active === document.body) el.focus()
    })
  }
}
const pendingDelete = ref<Todo | null>(null)
const dataMode = ref<'export' | 'import' | null>(null)
const showInbox = ref(false)
const showSettings = ref(false)
const showPomodoro = ref(false)
const showCountdown = ref(false)

watch(
  () => store.today,
  (today, prev) => {
    if (selectedDate.value === prev) selectedDate.value = today
  },
)

const todos = computed(() =>
  sortTodos(
    store.todos.filter((x) => x.date === selectedDate.value && !x.parentId && (store.settings.showCompleted || !x.done)),
    store.settings.doneAtBottom,
    sortMode.value,
  ),
)
const inboxTodos = computed(() =>
  sortTodos(
    store.todos.filter((x) => x.date === null && !x.parentId && (store.settings.showCompleted || !x.done)),
    store.settings.doneAtBottom,
  ),
)
/** 日期条天数随容器实际宽度变化：宽窗口显示更长跨度，不出现滚动条 */
const stripEl = ref<HTMLElement | null>(null)
const stripWidth = ref(0)
let stripObserver: ResizeObserver | null = null

const visibleDays = computed(() => {
  const width = stripWidth.value > 0 ? stripWidth.value : winWidth.value
  const usable = width - 76 - 28 // 两侧箭头 + 内边距
  return Math.max(3, Math.min(21, Math.floor(usable / 56)))
})
const strip = computed(() => {
  const n = visibleDays.value
  const before = Math.floor((n - 1) / 2)
  return weekDates(selectedDate.value, before, n - 1 - before)
})
const dayTodos = computed(() => store.todos.filter((x) => x.date === selectedDate.value && !x.parentId))
const dayDone = computed(() => dayTodos.value.filter((x) => x.done).length)
const dayPending = computed(() => Math.max(0, dayTodos.value.length - dayDone.value))
const allTotal = computed(() => store.todos.length)

/** ---- 顶部快捷卡：实时展示专注 / 倒计时（状态来自 Rust 计时引擎） ---- */
const DEFAULT_FOCUS_TIMER: FocusTimerState = {
  phase: 'work', workMinutes: 25, breakMinutes: 5,
  remainingSecs: 25 * 60, totalSecs: 25 * 60, running: false, started: false,
}
const DEFAULT_COUNTDOWN_TIMER: CountdownTimerState = {
  name: '', repeat: 'none', targetMs: 0,
  remainingSecs: 0, totalSecs: 0, running: false, finished: false, started: false,
}
const timerSnapshot = computed(() => timerStore.snapshot)
const focusTimer = computed<FocusTimerState>(() => timerSnapshot.value?.focus ?? DEFAULT_FOCUS_TIMER)
const countdownTimer = computed<CountdownTimerState>(() => timerSnapshot.value?.countdown ?? DEFAULT_COUNTDOWN_TIMER)

const focusCardLive = computed(() => focusTimer.value.started)
const focusCardRunning = computed(() => focusCardLive.value && focusTimer.value.running)
const focusCardTime = computed(() =>
  formatClock(focusCardLive.value ? focusTimer.value.remainingSecs : focusTimer.value.workMinutes * 60),
)
const focusCardLabel = computed(() => {
  if (!focusCardLive.value) return t('startFocus')
  return focusTimer.value.phase === 'break' ? t('break') : t('work')
})
const focusCardSub = computed(() => {
  if (!focusCardLive.value) return t('timerFocusPreset', { min: focusTimer.value.workMinutes })
  return focusCardRunning.value ? t('timerRunning') : t('timerPaused')
})
const focusCardPercent = computed(() => {
  if (!focusCardLive.value) return 100
  return timerRemainingRatio(focusTimer.value.remainingSecs, focusTimer.value.totalSecs) * 100
})

const countdownCardLive = computed(() => countdownTimer.value.started)
const countdownCardRunning = computed(() => countdownCardLive.value && countdownTimer.value.running)
const countdownCardTime = computed(() =>
  countdownCardLive.value ? formatClock(countdownTimer.value.remainingSecs) : '--:--',
)
const countdownCardLabel = computed(() => {
  if (!countdownCardLive.value) return t('countdown')
  return countdownTimer.value.name.trim() || t('countdown')
})
const countdownCardSub = computed(() => {
  if (!countdownCardLive.value) return t('countdownHint')
  if (countdownTimer.value.finished) return t('timerFinished')
  return countdownCardRunning.value ? t('timerRunning') : t('timerPaused')
})
const countdownCardPercent = computed(() => {
  if (!countdownCardLive.value) return 0
  return timerRemainingRatio(countdownTimer.value.remainingSecs, countdownTimer.value.totalSecs) * 100
})

/** 日期条指示灯：该日期仍有未完成时显示 */
function hasUnfinished(date: string): boolean {
  return store.todos.some((t) => t.date === date && !t.done)
}

function shortDate(d: string): string {
  if (d === store.today) return t('today')
  const [m, day] = d.slice(5).split('-').map(Number)
  return `${m}/${day}`
}

function repeatShort(r: Todo['repeat']): string {
  return { none: '', daily: t('repeatDaily'), weekly: t('repeatWeekly'), monthly: t('repeatMonthly') }[r]
}

function shift(days: number) {
  selectedDate.value = shiftDateStr(selectedDate.value, days)
}

/** 统计卡一键回到今日待办：日期条与列表同时回到今天 */
function backToToday() {
  selectedDate.value = store.today
}

function openDetail(todo: Todo) {
  if (store.settings.clickToComplete) void actions.toggleDone(todo)
  else detailTodo.value = todo
}

/** 收集箱行内连续添加：Enter 立即保存，可继续输入下一条 */
async function startInboxAdd() {
  inboxAdding.value = true
  inboxTitle.value = ''
  await nextTick()
  inboxInput.value?.focus()
}

async function submitInboxAdd() {
  const title = inboxTitle.value.trim()
  if (!title) return
  await actions.addTodo(title, null)
  inboxTitle.value = ''
  await nextTick()
  inboxInput.value?.focus()
}

function cancelInboxAdd() {
  inboxAdding.value = false
  inboxTitle.value = ''
}

/** 点击「＋」直接创建待办并打开详情填写 */
async function quickAdd(date: string | null = selectedDate.value) {
  const todo = await actions.addTodo(t('newTodoTitle'), date)
  pendingNewId.value = todo.id
  detailTodo.value = todo
}

async function saveDetail(draft: Todo) {
  const todo = detailTodo.value!
  if (!draft.title.trim()) {
    await actions.remove(todo)
    pendingNewId.value = null
    detailTodo.value = null
    return
  }
  Object.assign(todo, draft)
  await actions.update(todo)
  pendingNewId.value = null
  detailTodo.value = null
}

/** 取消新建时移除占位待办，避免留下空条目 */
function closeDetail() {
  const todo = detailTodo.value
  if (todo && pendingNewId.value === todo.id) {
    const untouched =
      todo.title === t('newTodoTitle') &&
      !todo.description &&
      !todo.time &&
      todo.repeat === 'none' &&
      !todo.color
    if (untouched) void actions.remove(todo)
  }
  pendingNewId.value = null
  detailTodo.value = null
}

function handleSettingsAction(action: string) {
  showSettings.value = false
  if (action === 'pomodoro') showPomodoro.value = true
  else if (action === 'export' || action === 'import') dataMode.value = action
}

function openOverviewWindow() {
  void api.showOverviewWindow()
}

/** 标题栏唯一入口：唤起独立 AI 周报对话窗口（关闭后仍从这里再打开） */
function openAIWindow() {
  void api.showAIWindow()
}

/** 底部按钮唤起独立密码箱窗口（不再在主窗口内开弹层） */
function openVaultWindow() {
  void api.showVaultWindow()
}

function requestDelete(todo: Todo) {
  pendingDelete.value = todo
}

async function confirmDelete() {
  const todo = pendingDelete.value
  pendingDelete.value = null
  if (!todo) return
  await actions.remove(todo)
  if (detailTodo.value?.id === todo.id) {
    detailTodo.value = null
    pendingNewId.value = null
  }
}

function childrenOf(id: string): Todo[] {
  return store.todos.filter((x) => x.parentId === id)
}

function toggleChildren(id: string) {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}

function showChildren(parentId: string) {
  if (expanded.value.has(parentId)) return
  const next = new Set(expanded.value)
  next.add(parentId)
  expanded.value = next
}

/** 行内表单：与主待办输入框同风格 */
async function startAddChild(parent: Todo) {
  subParentId.value = parent.id
  subTitle.value = ''
  subError.value = ''
  showChildren(parent.id)
  await nextTick()
  focusSubInput()
}

function cancelAddChild() {
  subParentId.value = null
  subTitle.value = ''
  subError.value = ''
}

/** 输入法组合期间（中文候选框）的 Enter 只用于上屏，不能当成提交 */
function onSubEnter(e: KeyboardEvent, parent: Todo) {
  if (e.isComposing || e.keyCode === 229) return
  e.preventDefault()
  void addChild(parent)
}

/** 行内表单提交：提交前立即清空输入框，保留焦点以便连续添加多条 */
async function addChild(parent: Todo, presetTitle?: string) {
  if (subSubmitting.value) return
  const fromComposer = presetTitle === undefined
  const title = (presetTitle ?? subTitle.value).trim()
  if (!title) return

  subSubmitting.value = true
  subError.value = ''
  // 必须在 await 之前清空：等待 IPC 期间用户继续输入的内容不能被旧请求返回时清掉
  if (fromComposer) subTitle.value = ''
  try {
    await actions.addSubTodo(parent, title)
    showChildren(parent.id)
  } catch (err) {
    if (fromComposer && subParentId.value === parent.id) {
      if (!subTitle.value) subTitle.value = title
      const msg = err instanceof Error ? err.message : String(err)
      subError.value = t('addChildFailed', { msg })
    }
    return
  } finally {
    subSubmitting.value = false
  }

  if (fromComposer && subParentId.value === parent.id) {
    await nextTick()
    focusSubInput()
  }
}

/** 拖拽改期：放到日期按钮 / 收集箱 */
async function dropOnDate(e: DragEvent, date: string | null) {
  const id = e.dataTransfer?.getData('text/plain') || draggingId.value
  draggingId.value = null
  if (!id) return
  const todo = store.todos.find((x) => x.id === id)
  if (todo && todo.date !== date) await actions.moveTodo(todo, date)
}

/** 拖拽排序：交换两项创建时间（排序键），完成项仍置底 */
async function dropOnItem(e: DragEvent, target: Todo) {
  e.stopPropagation()
  const id = e.dataTransfer?.getData('text/plain') || draggingId.value
  draggingId.value = null
  if (!id || id === target.id) return
  const dragged = store.todos.find((x) => x.id === id)
  if (!dragged || dragged.parentId !== target.parentId) return
  const a = dragged.createdAt
  dragged.createdAt = target.createdAt
  target.createdAt = a
  await actions.update(dragged)
  await actions.update(target)
}

function onResize() {
  winWidth.value = window.innerWidth
}

/** 无边框标题栏：最小化 */
async function minimizeWindow() {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    await getCurrentWindow().minimize()
  } catch { /* 浏览器预览无窗口对象 */ }
}

/** 无边框标题栏：关闭 = 收进托盘（托盘左键或快捷键可再唤起） */
async function closeWindow() {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    await getCurrentWindow().hide()
  } catch { /* 浏览器预览无窗口对象 */ }
}

/** 双击标题栏空白处最大化由 Tauri 内置拖拽脚本负责（internal_toggle_maximize，
 *  已含于 core:window:default）；此处自定义会与之双重切换互相抵消，故不实现。 */

function onQuickAddEvent() {
  void quickAdd()
}

function onOpenSettingsEvent() {
  showSettings.value = true
}

function onKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    showInbox.value = false
    void quickAdd()
  }
  if (e.key === 'Escape') {
    if (scheduleOpen.value) cancelSchedule()
    if (subParentId.value) cancelAddChild()
    if (inboxAdding.value) cancelInboxAdd()
    if (detailTodo.value) closeDetail()
    dataMode.value = null
    showCountdown.value = false
    showPomodoro.value = false
  }
}

function openUpdateDownload() {
  const url = updateStore.info?.downloadUrl || updateStore.info?.releaseUrl
  if (url) void api.openExternalUrl(url).catch(() => undefined)
}

onMounted(() => {
  void initTimerSync()
  initUpdateCheck()
  window.addEventListener('xqnote:quick-add', onQuickAddEvent)
  window.addEventListener('xqnote:open-settings', onOpenSettingsEvent)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('resize', onResize)
  if (stripEl.value && typeof ResizeObserver !== 'undefined') {
    stripObserver = new ResizeObserver(() => {
      stripWidth.value = stripEl.value?.clientWidth ?? 0
    })
    stripObserver.observe(stripEl.value)
    stripWidth.value = stripEl.value.clientWidth
  }
})
onUnmounted(() => {
  window.removeEventListener('xqnote:quick-add', onQuickAddEvent)
  window.removeEventListener('xqnote:open-settings', onOpenSettingsEvent)
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('resize', onResize)
  stripObserver?.disconnect()
  stripObserver = null
  disposeTimerSync()
})
</script>

<template>
  <main class="app">
    <header class="topbar titlebar" data-tauri-drag-region>
      <div class="brand" data-tauri-drag-region>XQnote</div>
      <div class="spacer" data-tauri-drag-region />
      <button class="icon-btn" :aria-label="t('weeklyReport')" :title="t('weeklyReport')" @click="openAIWindow">
        <AppIcon name="sparkles" :size="20" />
      </button>
      <button class="icon-btn" :aria-label="t('overview')" :title="t('overview')" @click="openOverviewWindow">
        <AppIcon name="calendar" :size="20" />
      </button>
      <button class="icon-btn" :aria-label="t('settings')" :title="t('settings')" @click="showSettings = !showSettings">
        <AppIcon name="settings" :size="20" />
      </button>
      <span class="win-divider" aria-hidden="true" />
      <button class="icon-btn win-btn" :aria-label="t('minimize')" :title="t('minimize')" @click="minimizeWindow">
        <AppIcon name="minus" :size="16" />
      </button>
      <button class="icon-btn win-btn win-close" :aria-label="t('close')" :title="t('close')" @click="closeWindow">
        <AppIcon name="x" :size="16" />
      </button>
    </header>

    <div v-if="updateAvailable" class="update-banner" role="status">
      <AppIcon name="sparkles" :size="15" />
      <span class="ub-text">{{ t('updateBanner', { version: updateStore.info?.latestVersion || '' }) }}</span>
      <button class="ub-action" @click="openUpdateDownload">{{ t('updateView') }}</button>
      <button class="ub-close" :aria-label="t('close')" :title="t('close')" @click="dismissUpdate"><AppIcon name="x" :size="13" /></button>
    </div>

    <section class="quick-bar">
      <button
        class="quick-card timer-quick focus-card"
        :class="{
          live: focusCardLive,
          running: focusCardRunning,
          break: focusCardLive && focusTimer.phase === 'break',
          paused: focusCardLive && !focusCardRunning,
        }"
        :title="`${focusCardLabel} · ${focusCardTime}`"
        @click="showPomodoro = true"
      >
        <span class="qc-head">
          <AppIcon name="timer" :size="14" />
          <span class="qc-label">{{ focusCardLabel }}</span>
          <i v-if="focusCardLive" class="qc-dot" aria-hidden="true" />
        </span>
        <b class="qc-time">{{ focusCardTime }}</b>
        <span class="qc-sub">{{ focusCardSub }}</span>
        <span v-if="focusCardLive" class="qc-bar" aria-hidden="true">
          <i :style="{ width: `${focusCardPercent}%` }" />
        </span>
      </button>
      <button
        class="quick-card timer-quick countdown-card"
        :class="{
          live: countdownCardLive,
          running: countdownCardRunning,
          finished: countdownCardLive && countdownTimer.finished,
          paused: countdownCardLive && !countdownCardRunning && !countdownTimer.finished,
        }"
        :title="`${countdownCardLabel} · ${countdownCardTime}`"
        @click="showCountdown = true"
      >
        <span class="qc-head">
          <AppIcon name="clock" :size="14" />
          <span class="qc-label">{{ countdownCardLabel }}</span>
          <i v-if="countdownCardLive" class="qc-dot" aria-hidden="true" />
        </span>
        <b class="qc-time">{{ countdownCardTime }}</b>
        <span class="qc-sub">{{ countdownCardSub }}</span>
        <span v-if="countdownCardLive" class="qc-bar" aria-hidden="true">
          <i :style="{ width: `${countdownCardPercent}%` }" />
        </span>
      </button>
      <button
        class="quick-card stat-card"
        :aria-label="t('backToday')"
        :title="t('backToday')"
        @click="backToToday"
      >
        <span class="qc-head">
          <span class="qc-label">{{ selectedDate === store.today ? t('todayDone') : t('backToday') }}</span>
        </span>
        <b class="qc-time qc-stat">{{ dayDone }}<small> / {{ dayTodos.length }}</small></b>
        <span class="qc-sub">{{ t('pendingLabel') }} {{ dayPending }}</span>
      </button>
    </section>

    <div ref="stripEl" class="date-strip">
      <button class="nav icon-btn" :aria-label="t('yesterday')" :title="t('yesterday')" @click="shift(-1)">
        <AppIcon name="chevronLeft" :size="18" />
      </button>
      <button
        v-for="d in strip"
        :key="d"
        class="date-cell"
        :class="{ selected: d === selectedDate, today: d === store.today }"
        :draggable="false"
        @click="selectedDate = d"
        @dragover.prevent
        @drop.prevent="dropOnDate($event, d)"
      >
        <small>{{ weekdayName(d, store.settings.language) }}</small>
        <span>{{ shortDate(d) }}</span>
        <i v-if="hasUnfinished(d)" class="due-dot" aria-hidden="true" />
      </button>
      <button class="nav icon-btn" :aria-label="t('tomorrow')" :title="t('tomorrow')" @click="shift(1)">
        <AppIcon name="chevronRight" :size="18" />
      </button>
    </div>

    <div class="list">
      <div v-if="!todos.length" class="empty">
        <p>{{ t('emptyDay') }}</p>
      </div>

      <template v-for="todo in todos" :key="todo.id">
        <div
          class="todo-item"
          :class="{ done: todo.done }"
          :style="{ '--todo-color': todo.color ?? 'transparent' }"
          draggable="true"
          @dragstart="draggingId = todo.id; $event.dataTransfer?.setData('text/plain', todo.id)"
          @dragover.prevent
          @drop.prevent="dropOnItem($event, todo)"
        >
          <input type="checkbox" :checked="todo.done" @change="actions.toggleDone(todo)" />
          <span class="title" @click="openDetail(todo)">{{ todo.title }}</span>
          <span class="child-ops">
            <button
              v-if="childrenOf(todo.id).length"
              class="child-toggle"
              :class="{ open: expanded.has(todo.id) }"
              :aria-label="t('child')"
              :aria-expanded="expanded.has(todo.id)"
              @click.stop="toggleChildren(todo.id)"
            >
              <AppIcon name="chevronRight" :size="13" /> {{ childrenOf(todo.id).length }}
            </button>
            <button class="op" :aria-label="t('addChild')" @click.stop="startAddChild(todo)"><AppIcon name="plusCircle" :size="16" /></button>
          </span>
          <span class="ops">
            <button v-if="todo.time" class="time-chip" :aria-label="t('time')" @click="openDetail(todo)">
              <AppIcon name="clock" :size="13" /> {{ todo.time }}
            </button>
            <span v-if="todo.repeat !== 'none'" class="repeat-chip">{{ repeatShort(todo.repeat) }}</span>
            <button class="op" :aria-label="t('edit')" @click="openDetail(todo)"><AppIcon name="pencil" :size="16" /></button>
            <button class="op" :aria-label="t('delete')" @click="requestDelete(todo)"><AppIcon name="trash" :size="16" /></button>
          </span>
        </div>
        <template v-if="expanded.has(todo.id)">
          <div v-for="child in childrenOf(todo.id)" :key="child.id" class="todo-item child" :class="{ done: child.done }">
            <input type="checkbox" :checked="child.done" @change="actions.toggleDone(child)" />
            <span class="title" @click="openDetail(child)">{{ child.title }}</span>
            <span class="ops"><button class="op" :aria-label="t('delete')" @click="requestDelete(child)"><AppIcon name="trash" :size="15" /></button></span>
          </div>
          <div v-if="subParentId === todo.id" class="sub-composer">
            <input
              ref="subInput"
              v-model="subTitle"
              :placeholder="t('childPlaceholder')"
              @keydown.enter="onSubEnter($event, todo)"
              @keydown.esc.stop="cancelAddChild"
              @input="subError = ''"
            />
            <span class="hint count-hint">{{ childrenOf(todo.id).length }} 条</span>
            <button
              class="sub-add-btn"
              :aria-label="t('addChildSubmit')"
              :disabled="subSubmitting || !subTitle.trim()"
              @click="addChild(todo)"
            >{{ t('add') }}</button>
            <button class="icon-btn" :aria-label="t('cancel')" @click="cancelAddChild"><AppIcon name="x" :size="15" /></button>
            <span v-if="subError" class="sub-error" role="alert">{{ subError }}</span>
          </div>
        </template>
      </template>

      <button class="add-row" :aria-label="t('addTodo')" @click="quickAdd()">
        <AppIcon name="plus" :size="20" />
        <span>{{ t('addTodo') }}</span>
      </button>
    </div>

    <footer class="bottombar">
      <button class="icon-btn" :aria-label="t('inbox')" :title="t('inbox')" @click="showInbox = !showInbox">
        <AppIcon name="inbox" :size="19" />
        <span v-if="inboxTodos.length" class="badge">{{ inboxTodos.length }}</span>
      </button>
      <button class="icon-btn" :aria-label="t('vault')" :title="t('vault')" @click="openVaultWindow">
        <AppIcon name="vault" :size="19" />
      </button>
      <button
        class="icon-btn"
        :aria-label="sortMode === 'time' ? t('sortByColor') : t('sortByTime')"
        :title="sortMode === 'time' ? t('sortByColor') : t('sortByTime')"
        :aria-pressed="sortMode === 'color'"
        @click="sortMode = sortMode === 'time' ? 'color' : 'time'"
      >
        <AppIcon name="palette" :size="19" />
      </button>
      <div class="spacer" />
      <span class="footer-stat">{{ t('todayShort') }} {{ dayTodos.length }} · {{ t('total') }} {{ allTotal }}</span>
    </footer>

    <div v-if="showInbox" class="drawer" @dragover.prevent @drop.prevent="dropOnDate($event, null)">
      <div class="drawer-head">
        <b>{{ t('inbox') }}</b>
        <span class="badge">{{ inboxTodos.length }}</span>
        <div class="spacer" />
        <button class="icon-btn" :aria-label="t('close')" @click="showInbox = false"><AppIcon name="x" /></button>
      </div>
      <p class="inbox-note"><AppIcon name="file" :size="14" /> {{ t('inboxNote') }}</p>
      <div v-if="!inboxTodos.length" class="empty small">{{ t('emptyInbox') }}</div>
      <div
        v-for="todo in inboxTodos"
        :key="todo.id"
        class="todo-item inbox-item"
        :class="{ 'schedule-open': scheduleOpen === todo.id }"
        :style="{ '--todo-color': todo.color ?? 'transparent' }"
      >
        <input type="checkbox" :checked="todo.done" @change="actions.toggleDone(todo)" />
        <div class="inbox-main">
          <span class="title" @click="openDetail(todo)">{{ todo.title }}</span>
          <span v-if="todo.description" class="inbox-desc">{{ todo.description }}</span>
          <span v-if="todo.time || todo.repeat !== 'none'" class="inbox-meta">
            <span v-if="todo.time"><AppIcon name="clock" :size="12" /> {{ todo.time }}</span>
            <span v-if="todo.repeat !== 'none'"><AppIcon name="reset" :size="12" /> {{ repeatShort(todo.repeat) }}</span>
          </span>
        </div>
        <div class="schedule-cell">
          <button class="schedule-btn" :aria-expanded="scheduleOpen === todo.id" @click="openSchedule(todo)">
            <AppIcon name="calendar" :size="14" /> {{ t('scheduleTo') }}
          </button>
          <div v-if="scheduleOpen === todo.id" class="date-pop" :data-todo="todo.id">
            <div class="date-pop-head">{{ t('scheduleTo') }}</div>
            <div class="date-quick">
              <button @click="targetDates[todo.id] = store.today">{{ t('today') }}</button>
              <button @click="targetDates[todo.id] = shiftDateStr(store.today, 1)">{{ t('tomorrow') }}</button>
            </div>
            <input
              type="date"
              :value="targetDateFor(todo)"
              :aria-label="t('scheduleTo')"
              @change="targetDates[todo.id] = ($event.target as HTMLInputElement).value"
            />
            <div class="date-pop-actions">
              <button @click="cancelSchedule">{{ t('cancel') }}</button>
              <button class="primary" @click="scheduleInbox(todo)">{{ t('scheduleTo') }}</button>
            </div>
          </div>
        </div>
        <button class="op" :aria-label="t('delete')" @click="requestDelete(todo)"><AppIcon name="trash" :size="16" /></button>
      </div>
      <button v-if="!inboxAdding" class="inbox-add" @click="startInboxAdd">
        <AppIcon name="plus" :size="16" /> {{ t('addInboxPlaceholder') }}
      </button>
      <div v-else class="inbox-composer">
        <input
          ref="inboxInput"
          v-model="inboxTitle"
          :placeholder="t('addInboxPlaceholder') + '，Enter 连续添加'"
          @keydown.enter.prevent="submitInboxAdd"
          @keydown.esc.stop="cancelInboxAdd"
        />
        <button class="icon-btn" :aria-label="t('cancel')" @click="cancelInboxAdd"><AppIcon name="x" :size="15" /></button>
      </div>
    </div>

    <TodoDetail v-if="detailTodo" :todo="detailTodo" @close="closeDetail" @save="saveDetail" @delete="requestDelete" />
    <Settings v-if="showSettings" @close="showSettings = false" @action="handleSettingsAction" />
    <Pomodoro v-if="showPomodoro" @close="showPomodoro = false" />
    <Countdown v-if="showCountdown" @close="showCountdown = false" />
    <DataDialogs v-if="dataMode" :mode="dataMode" @close="dataMode = null" @imported="showInbox = true" />
    <ConfirmDialog
      v-if="pendingDelete"
      :message="t('deleteConfirm', { title: pendingDelete.title })"
      @confirm="confirmDelete"
      @cancel="pendingDelete = null"
    />
  </main>
</template>

<style src="./styles.css"></style>
