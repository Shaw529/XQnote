<script setup lang="ts">
import { computed, onMounted, onUnmounted } from 'vue'
import { applyTheme } from '../store'
import { t } from '../i18n'
import * as api from '../api'
import { timerStore, initTimerSync, disposeTimerSync, applyTimerSnapshot } from '../utils/timerSync'
import { formatClock, timerRemainingRatio } from '../utils/timer'
import type { CountdownTimerState, FocusTimerState, TimerActive, TimerStyle } from '../types'
import AppIcon from '../components/AppIcon.vue'
import TimerRing from '../components/TimerRing.vue'

const fallbackFocus: FocusTimerState = {
  phase: 'work', workMinutes: 25, breakMinutes: 5,
  remainingSecs: 25 * 60, totalSecs: 25 * 60, running: false, started: false,
}
const fallbackCountdown: CountdownTimerState = {
  name: '', repeat: 'none', targetMs: 0,
  remainingSecs: 0, totalSecs: 0, running: false, finished: false, started: false,
}

const snapshot = computed(() => timerStore.snapshot)
const style = computed<TimerStyle>(() => (snapshot.value?.style === 'rings' ? 'rings' : 'capsule'))
const active = computed<TimerActive>(() => (snapshot.value?.active === 'countdown' ? 'countdown' : 'focus'))
const focus = computed(() => snapshot.value?.focus ?? fallbackFocus)
const countdown = computed(() => snapshot.value?.countdown ?? fallbackCountdown)

const isCountdown = computed(() => active.value === 'countdown')
const mode = computed(() => {
  if (isCountdown.value) return 'countdown'
  return focus.value.phase === 'break' ? 'break' : 'focus'
})
const running = computed(() => (isCountdown.value ? countdown.value.running : focus.value.running))
const finished = computed(() => (isCountdown.value ? countdown.value.finished : false))
const started = computed(() => (isCountdown.value ? countdown.value.started : focus.value.started))
const remaining = computed(() => (isCountdown.value ? countdown.value.remainingSecs : focus.value.remainingSecs))
const total = computed(() => (isCountdown.value ? countdown.value.totalSecs : focus.value.totalSecs))
const ratio = computed(() => (finished.value ? 0 : timerRemainingRatio(remaining.value, total.value)))
const timeText = computed(() => formatClock(remaining.value))
const label = computed(() => {
  if (isCountdown.value) return countdown.value.name.trim() || t('countdown')
  return focus.value.phase === 'break' ? t('break') : t('work')
})
const stateText = computed(() => {
  if (finished.value) return t('timerFinished')
  return running.value ? t('timerRunning') : t('timerPaused')
})
const ariaLabel = computed(() => `${label.value} ${timeText.value} ${stateText.value}`)

let downX = 0
let downY = 0
let dragging = false

function onPointerDown(e: PointerEvent) {
  if ((e.target as HTMLElement | null)?.closest('.tw-close')) return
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

async function toggleActive() {
  if (dragging) {
    dragging = false
    return
  }
  try {
    applyTimerSnapshot(await api.timerToggle())
  } catch { /* 无活动计时或预览环境忽略 */ }
}

async function hideWidget(e?: Event) {
  e?.stopPropagation()
  try {
    await api.timerHideWindow()
  } catch { /* 预览环境忽略 */ }
}

async function openMain() {
  try {
    await api.showMainWindow()
  } catch { /* 预览环境忽略 */ }
}

async function onContextMenu() {
  try {
    await api.showTimerMenu({
      style: style.value,
      active: active.value,
      running: running.value,
      finished: finished.value,
      started: started.value,
    })
  } catch { /* 预览环境忽略 */ }
}

onMounted(async () => {
  applyTheme()
  document.documentElement.style.background = 'transparent'
  document.body.style.background = 'transparent'
  await initTimerSync()
})

onUnmounted(() => {
  disposeTimerSync()
  document.documentElement.style.background = ''
  document.body.style.background = ''
})
</script>

<template>
  <div
    class="timer-widget"
    :class="[`style-${style}`, `mode-${mode}`, { 'is-paused': !running && !finished, 'is-finished': finished }]"
    role="button"
    tabindex="0"
    :aria-label="ariaLabel"
    :title="`${ariaLabel} · ${t('floatingMenuHint')}`"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @click="toggleActive"
    @dblclick.stop="openMain"
    @contextmenu.prevent="onContextMenu"
    @keydown.enter.prevent="toggleActive"
    @keydown.space.prevent="toggleActive"
  >
    <template v-if="style === 'capsule'">
      <div class="capsule">
        <span class="tw-dot" aria-hidden="true" />
        <span class="tw-time">{{ timeText }}</span>
        <span class="tw-meta">
          <span class="tw-label">{{ label }}</span>
          <span class="tw-state">{{ stateText }}</span>
        </span>
        <button
          class="tw-close"
          type="button"
          :aria-label="t('close')"
          :title="t('close')"
          @pointerdown.stop
          @click.stop="hideWidget"
        >
          <AppIcon name="x" :size="11" />
        </button>
        <span class="tw-bar" aria-hidden="true"><i :style="{ width: `${ratio * 100}%` }" /></span>
      </div>
    </template>

    <template v-else>
      <div class="rings-shell">
        <TimerRing
          :progress="ratio"
          :size="104"
          :stroke="8"
          color="currentColor"
          track="rgba(255, 255, 255, 0.10)"
        >
          <span class="tw-ring-time">{{ timeText }}</span>
          <span class="tw-ring-label">{{ label }}</span>
        </TimerRing>
        <button
          class="tw-close"
          type="button"
          :aria-label="t('close')"
          :title="t('close')"
          @pointerdown.stop
          @click.stop="hideWidget"
        >
          <AppIcon name="x" :size="10" />
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.timer-widget {
  --tw-accent: #2dd4bf;
  --tw-accent-2: #22d3ee;
  width: 100vw;
  height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  user-select: none;
  -webkit-user-select: none;
  cursor: default;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
  outline: none;
}
.timer-widget.mode-break {
  --tw-accent: #4ade80;
  --tw-accent-2: #34d399;
}
.timer-widget.mode-countdown {
  --tw-accent: #fbbf24;
  --tw-accent-2: #fb923c;
}
.timer-widget.is-paused {
  --tw-accent: #94a3b8;
  --tw-accent-2: #64748b;
}
.timer-widget.is-finished {
  --tw-accent: #fb923c;
  --tw-accent-2: #f97316;
}
.timer-widget:focus-visible .capsule,
.timer-widget:focus-visible .rings-shell {
  box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.35), 0 10px 28px rgba(0, 0, 0, 0.38);
}

/* ---- 灵动胶囊 ---- */
.capsule {
  position: relative;
  width: 232px;
  height: 64px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 28px 4px 16px;
  border-radius: 22px;
  color: #f8fafc;
  background: linear-gradient(135deg, rgba(26, 34, 48, 0.96), rgba(13, 18, 28, 0.94));
  border: 1px solid rgba(255, 255, 255, 0.10);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.38), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  backdrop-filter: blur(18px) saturate(150%);
  -webkit-backdrop-filter: blur(18px) saturate(150%);
  overflow: hidden;
}
.tw-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex: none;
  background: var(--tw-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--tw-accent) 22%, transparent), 0 0 12px var(--tw-accent);
}
.timer-widget:not(.is-paused):not(.is-finished) .tw-dot {
  animation: tw-pulse 1.8s ease-in-out infinite;
}
.tw-time {
  flex: none;
  font-size: 24px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.01em;
  font-variant-numeric: tabular-nums;
  color: #ffffff;
}
.tw-meta {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.2;
}
.tw-label {
  font-size: 12px;
  font-weight: 600;
  color: rgba(248, 250, 252, 0.92);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tw-state {
  font-size: 10px;
  color: rgba(248, 250, 252, 0.55);
  white-space: nowrap;
}
.tw-close {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 18px;
  height: 18px;
  min-width: 18px;
  min-height: 18px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: rgba(248, 250, 252, 0.62);
  opacity: 0;
  transition: opacity 0.16s ease, background 0.16s ease, color 0.16s ease;
  cursor: pointer;
}
.timer-widget:hover .tw-close,
.tw-close:focus-visible {
  opacity: 1;
}
.tw-close:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #ffffff;
}
.tw-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 3px;
  background: rgba(255, 255, 255, 0.08);
}
.tw-bar i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--tw-accent), var(--tw-accent-2));
  transition: width 0.35s linear, background 0.25s ease;
}
.timer-widget:not(.is-paused):not(.is-finished) .capsule {
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.38),
    0 0 0 1px color-mix(in srgb, var(--tw-accent) 28%, transparent),
    inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

/* ---- 活动圆环 ---- */
.rings-shell {
  position: relative;
  width: 120px;
  height: 120px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--tw-accent);
  border-radius: 50%;
  background: radial-gradient(circle at 35% 25%, rgba(36, 46, 64, 0.96), rgba(12, 17, 26, 0.94));
  border: 1px solid rgba(255, 255, 255, 0.10);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  backdrop-filter: blur(16px) saturate(150%);
  -webkit-backdrop-filter: blur(16px) saturate(150%);
}
.tw-ring-time {
  font-size: 20px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.01em;
  font-variant-numeric: tabular-nums;
  color: #ffffff;
}
.tw-ring-label {
  margin-top: 4px;
  max-width: 58px;
  font-size: 9px;
  line-height: 1.2;
  color: rgba(248, 250, 252, 0.62);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.rings-shell .tw-close {
  top: 5px;
  right: 5px;
  background: rgba(15, 23, 42, 0.55);
}

@keyframes tw-pulse {
  0%, 100% { transform: scale(1); opacity: 1; }
  50% { transform: scale(0.82); opacity: 0.72; }
}

@media (prefers-reduced-motion: reduce) {
  .timer-widget,
  .timer-widget * {
    animation: none !important;
    transition: none !important;
  }
}
</style>
