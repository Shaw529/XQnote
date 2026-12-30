<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { applyTheme } from '../store'
import { t } from '../i18n'
import * as api from '../api'
import { timerStore, initTimerSync, applyTimerSnapshot } from '../utils/timerSync'
import { formatClock, timerRemainingRatio } from '../utils/timer'
import type { FocusPhase, TimerStateSnapshot } from '../types'
import AppIcon from '../components/AppIcon.vue'
import TimerRing from '../components/TimerRing.vue'

const emit = defineEmits<{ (e: 'close'): void }>()

const workMinutes = ref(25)
const breakMinutes = ref(5)
const busy = ref(false)
const error = ref('')

const focus = computed(() => timerStore.snapshot?.focus ?? null)
const live = computed(() => Boolean(focus.value?.started))
const phase = computed<FocusPhase>(() => (focus.value?.started ? focus.value.phase : 'work'))
const running = computed(() => Boolean(focus.value?.started && focus.value.running))
const remaining = computed(() => (live.value && focus.value ? focus.value.remainingSecs : workMinutes.value * 60))
const total = computed(() => (live.value && focus.value ? focus.value.totalSecs : Math.max(1, workMinutes.value * 60)))
const ratio = computed(() => timerRemainingRatio(remaining.value, total.value))
const timeText = computed(() => formatClock(remaining.value))
const phaseLabel = computed(() => {
  if (!live.value) return t('pomodoro')
  return phase.value === 'break' ? t('break') : t('work')
})
const stateText = computed(() => (running.value ? t('timerRunning') : t('timerPaused')))

// 仅在未开始（配置模式）时同步引擎里的默认时长：首次加载 / 重置后回填
watch(
  () => [focus.value?.started, focus.value?.workMinutes, focus.value?.breakMinutes] as const,
  () => {
    const f = focus.value
    if (!f || f.started) return
    if (f.workMinutes >= 1 && f.workMinutes <= 180) workMinutes.value = f.workMinutes
    if (f.breakMinutes >= 1 && f.breakMinutes <= 60) breakMinutes.value = f.breakMinutes
  },
  { immediate: true },
)

function clampDraft() {
  const w = Number(workMinutes.value)
  const b = Number(breakMinutes.value)
  workMinutes.value = Number.isFinite(w) ? Math.min(180, Math.max(1, Math.round(w))) : 25
  breakMinutes.value = Number.isFinite(b) ? Math.min(60, Math.max(1, Math.round(b))) : 5
}

async function run(action: () => Promise<TimerStateSnapshot>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    applyTimerSnapshot(await action())
  } catch {
    error.value = t('timerActionFailed')
  } finally {
    busy.value = false
  }
}

function startFocus() {
  clampDraft()
  void run(() => api.timerFocusStart(workMinutes.value, breakMinutes.value))
}
function toggleFocus() {
  void run(() => api.timerFocusToggle())
}
function resetFocus() {
  void run(() => api.timerFocusReset())
}

onMounted(() => {
  applyTheme()
  void initTimerSync()
})
</script>

<template>
  <div class="overlay-mask" @click.self="emit('close')">
    <section
      class="timer-dialog pd-dialog"
      :class="[`phase-${phase}`, { 'is-live': live, 'is-paused': live && !running }]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pd-title"
      @keydown.esc.stop="emit('close')"
    >
      <header class="td-head">
        <div class="td-title">
          <span class="td-badge"><AppIcon name="timer" :size="15" /></span>
          <b id="pd-title">{{ t('pomodoro') }}</b>
        </div>
        <button class="icon-btn td-close" type="button" :aria-label="t('close')" @click="emit('close')">
          <AppIcon name="x" :size="16" />
        </button>
      </header>

      <div class="td-stage">
        <TimerRing :progress="ratio" :size="176" :stroke="12" color="currentColor" track="var(--td-track)">
          <span class="td-time">{{ timeText }}</span>
          <span class="td-phase">{{ phaseLabel }}</span>
        </TimerRing>
      </div>

      <div class="td-status" :class="{ live }">
        <span class="td-dot" aria-hidden="true" />
        <span>{{ live ? `${phaseLabel} · ${stateText}` : t('pomodoroHint') }}</span>
      </div>

      <div v-if="!live" class="pd-durations">
        <label class="duration-chip">
          <span>{{ t('focusMinutes') }}</span>
          <input v-model.number="workMinutes" type="number" min="1" max="180" inputmode="numeric" />
        </label>
        <label class="duration-chip">
          <span>{{ t('breakMinutes') }}</span>
          <input v-model.number="breakMinutes" type="number" min="1" max="60" inputmode="numeric" />
        </label>
      </div>

      <div class="td-actions">
        <template v-if="!live">
          <button class="primary td-main-btn" type="button" :disabled="busy" @click="startFocus">
            <AppIcon name="play" :size="16" />
            <span>{{ t('startFocus') }}</span>
          </button>
        </template>
        <template v-else>
          <button class="primary td-main-btn" type="button" :disabled="busy" @click="toggleFocus">
            <AppIcon :name="running ? 'pause' : 'play'" :size="16" />
            <span>{{ running ? t('pause') : t('continueTimer') }}</span>
          </button>
          <button class="td-ghost" type="button" :disabled="busy" @click="resetFocus">
            <AppIcon name="reset" :size="15" />
            <span>{{ t('reset') }}</span>
          </button>
        </template>
      </div>

      <p v-if="error" class="td-error" role="alert">{{ error }}</p>
    </section>
  </div>
</template>

<style scoped>
.pd-dialog {
  --td-accent: var(--accent);
  --td-track: color-mix(in srgb, var(--accent) 12%, transparent);
}
.pd-dialog.phase-break { --td-accent: #16a34a; }
.pd-dialog.is-paused { --td-accent: var(--fg-dim); }
</style>
