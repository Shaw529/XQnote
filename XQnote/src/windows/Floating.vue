<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { store, actions, applyTheme } from '../store'
import { t } from '../i18n'
import { showMainWindow } from '../api'
import AppIcon from '../components/AppIcon.vue'

defineEmits<{ (e: 'close'): void }>()

/** 今日顶层待办：气泡只统计当天，不掺子待办 */
const todayTodos = computed(() => store.todos.filter((x) => !x.parentId && x.date === store.today))
const pending = computed(() => todayTodos.value.filter((x) => !x.done).length)
const doneCount = computed(() => todayTodos.value.filter((x) => x.done).length)

/** 设置页拖动透明度时的实时预览值；保存后仍以 store 为准 */
const liveOpacity = ref<number | null>(null)
let unlistenOpacity: (() => void) | null = null

async function focusMain() {
  // 走 Rust 托盘同一套逻辑：取消最小化 + 显示 + 聚焦，避免各窗口 API 权限差异
  try {
    await showMainWindow()
  } catch { /* 浏览器预览环境忽略 */ }
}

/** 拖拽与点击共存：按下记录起点，位移超过阈值才交给系统拖拽，否则视为点击打开主面板 */
let downX = 0
let downY = 0
let dragging = false

function onPointerDown(e: PointerEvent) {
  downX = e.clientX
  downY = e.clientY
  dragging = false
}

async function onPointerMove(e: PointerEvent) {
  if (dragging || !(e.buttons & 1)) return
  if (Math.hypot(e.clientX - downX, e.clientY - downY) < 6) return
  dragging = true
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    await getCurrentWindow().startDragging()
  } catch { /* 浏览器预览环境忽略 */ }
}

function onActivate() {
  if (dragging) return
  void focusMain()
}

function syncWindow() {
  void (async () => {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window')
      await getCurrentWindow().setAlwaysOnTop(store.settings.floatingOnTop)
    } catch { /* 浏览器预览环境忽略 */ }
  })()
}

watch(() => store.settings.floatingOnTop, syncWindow)

onMounted(async () => {
  applyTheme()
  if (!store.loaded) void actions.init()
  syncWindow()
  // 气泡窗口需要透明底，否则圆角外会露出窗口背景色
  document.documentElement.style.background = 'transparent'
  document.body.style.background = 'transparent'
  // 设置页拖动透明度时实时更新，无需等待保存与磁盘同步
  try {
    const { listen } = await import('@tauri-apps/api/event')
    unlistenOpacity = await listen<number>('xqnote:floating-opacity', (event) => {
      liveOpacity.value = event.payload
    })
  } catch { /* 浏览器预览环境忽略 */ }
})
onUnmounted(() => {
  unlistenOpacity?.()
  document.documentElement.style.background = ''
  document.body.style.background = ''
})
</script>

<template>
  <div
    class="float-bubble"
    :style="{ opacity: liveOpacity ?? store.settings.floatingOpacity }"
    role="button"
    tabindex="0"
    :aria-label="t('bubbleHint')"
    :title="t('bubbleHint')"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @click="onActivate"
    @keydown.enter.prevent="onActivate"
    @keydown.space.prevent="onActivate"
  >
    <button
      class="bubble-close"
      :aria-label="t('close')"
      :title="t('close')"
      @pointerdown.stop
      @click.stop="$emit('close')"
    >
      <AppIcon name="x" :size="11" />
    </button>
    <b class="bubble-pending">{{ pending }}</b>
    <span class="bubble-label">{{ t('pendingLabel') }}</span>
    <span class="bubble-done">
      <AppIcon name="check" :size="11" />
      {{ doneCount }}
      {{ t('doneLabel') }}
    </span>
  </div>
</template>

<style scoped>
.float-bubble {
  position: relative;
  width: 80px;
  height: 80px;
  margin: 8px auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0;
  border: 1px solid color-mix(in srgb, var(--accent) 32%, var(--glass-border));
  border-radius: 50%;
  /* 立体感：顶部高光 + 底部冷色反光 + 渐变球面 + 柔和投影与内阴影 */
  background:
    radial-gradient(circle at 30% 20%, rgba(255, 255, 255, 0.42), transparent 44%),
    radial-gradient(circle at 72% 82%, color-mix(in srgb, var(--accent) 26%, transparent), transparent 55%),
    linear-gradient(145deg, color-mix(in srgb, var(--glass-strong) 86%, white), var(--glass-strong) 55%, color-mix(in srgb, var(--glass-strong) 88%, black));
  box-shadow:
    0 10px 20px rgba(0, 0, 0, 0.3),
    inset 0 1px 1px rgba(255, 255, 255, 0.65),
    inset 0 -4px 10px rgba(0, 0, 0, 0.18);
  color: var(--fg);
  cursor: pointer;
  user-select: none;
  transition: transform 0.16s ease, box-shadow 0.16s ease, opacity 0.12s linear;
}
.float-bubble::before {
  content: '';
  position: absolute;
  inset: 3px;
  border-radius: 50%;
  background: linear-gradient(160deg, rgba(255, 255, 255, 0.22), transparent 46%);
  pointer-events: none;
}
.float-bubble::after {
  content: '';
  position: absolute;
  inset: 1px;
  border-radius: 50%;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 16%, transparent);
  pointer-events: none;
}
.float-bubble:hover {
  transform: translateY(-2px) scale(1.03);
  box-shadow:
    0 14px 26px rgba(0, 0, 0, 0.36),
    inset 0 1px 1px rgba(255, 255, 255, 0.75),
    inset 0 -4px 10px rgba(0, 0, 0, 0.16);
}
.float-bubble:active { transform: scale(0.96); }
/* 焦点反馈内收为圆形内部描边，不在圆球外产生任何方框 */
.float-bubble:focus-visible { outline: none; box-shadow: inset 0 0 0 2px var(--accent); }

.bubble-pending,
.bubble-label,
.bubble-done { position: relative; z-index: 1; }

.bubble-pending { font-size: 24px; font-weight: 700; line-height: 1.05; letter-spacing: -0.02em; }
.bubble-label { font-size: 10px; color: var(--fg-muted); line-height: 1.2; }
.bubble-done {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-top: 2px;
  font-size: 10px;
  line-height: 1;
  color: var(--accent);
  background: var(--accent-soft);
  border-radius: 8px;
  padding: 1px 6px;
}

.bubble-close {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 16px;
  height: 16px;
  min-width: 16px;
  min-height: 16px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--fg-dim);
  opacity: 0;
  transition: opacity 0.15s ease, background-color 0.15s ease;
}
.float-bubble:hover .bubble-close,
.float-bubble:focus-within .bubble-close { opacity: 1; }
.bubble-close:hover { background: var(--hover); color: #e5484d; }
</style>
