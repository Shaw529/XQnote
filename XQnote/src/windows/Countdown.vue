<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { applyTheme } from '../store'
import { t } from '../i18n'
import * as api from '../api'
import { REPEATS } from '../types'
import type { Repeat, TimerStateSnapshot } from '../types'
import { timerStore, initTimerSync, applyTimerSnapshot } from '../utils/timerSync'
import { formatClock, timerRemainingRatio } from '../utils/timer'
import AppIcon from '../components/AppIcon.vue'
import TimerRing from '../components/TimerRing.vue'

const emit = defineEmits<{ (e: 'close'): void }>()

function defaultTarget(): string {
  const d = new Date(Date.now() + 10 * 60 * 1000)
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 16)
}

const name = ref('')
const target = ref(defaultTarget())
const repeat = ref<Repeat>('none')
const busy = ref(false)
const error = ref('')

const countdown = computed(() => timerStore.snapshot?.countdown ?? null)
const live = computed(() => Boolean(countdown.value?.started))
const finished = computed(() => Boolean(live.value && countdown.value?.finished))
const running = computed(() => Boolean(live.value && countdown.value?.running))
const remaining = computed(() => (live.value && countdown.value ? countdown.value.remainingSecs : 0))
const ratio = computed(() => {
  if (!live.value || !countdown.value) return 1
  if (finished.value) return 0
  return timerRemainingRatio(countdown.value.remainingSecs, countdown.value.totalSecs)
})
const display = computed(() => formatClock(remaining.value, true))
const liveLabel = computed(() => countdown.value?.name.trim() || t('countdown'))
const stateText = computed(() => {
  if (finished.value) return t('timerFinished')
  return running.value ? t('timerRunning') : t('timerPaused')
})
const liveRepeat = computed<Repeat>(() => {
  const r = countdown.value?.repeat
  return r === 'daily' || r === 'weekly' || r === 'monthly' ? r : 'none'
})

const repeatLabels = computed<Record<Repeat, string>>(() => ({
  none: t('repeatNone'),
  daily: t('repeatDaily'),
  weekly: t('repeatWeekly'),
  monthly: t('repeatMonthly'),
}))

function pad(n: number): string {
  return String(n).padStart(2, '0')
}
const targetLabel = computed(() => {
  const ms = countdown.value?.targetMs ?? 0
  if (!live.value || !ms) return ''
  const d = new Date(ms)
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
})

// 结束后回到配置模式时，若草稿目标已过期则刷新为 10 分钟后
watch(live, (nowLive) => {
  if (nowLive) return
  const ms = new Date(target.value).getTime()
  if (!Number.isFinite(ms) || ms <= Date.now()) target.value = defaultTarget()
  error.value = ''
})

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

function startCountdown() {
  if (busy.value) return
  error.value = ''
  const ms = new Date(target.value).getTime()
  if (!target.value || !Number.isFinite(ms)) {
    error.value = t('countdownInvalid')
    return
  }
  if (ms <= Date.now()) {
    error.value = t('countdownFuture')
    return
  }
  void run(() => api.timerCountdownStart(name.value.trim(), ms, repeat.value))
}
function toggleCountdown() {
  void run(() => api.timerCountdownToggle())
}
function stopCountdown() {
  void run(() => api.timerCountdownStop())
}

onMounted(() => {
  applyTheme()
  void initTimerSync()
})
</script>

<template>
  <div class="overlay-mask" @click.self="emit('close')">
    <section
      class="timer-dialog cd-dialog"
      :class="{ 'is-live': live, 'is-paused': live && !running && !finished, 'is-finished': finished }"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cd-title"
      @keydown.esc.stop="emit('close')"
    >
      <header class="td-head">
        <div class="td-title">
          <span class="td-badge"><AppIcon name="clock" :size="15" /></span>
          <b id="cd-title">{{ t('countdown') }}</b>
        </div>
        <button class="icon-btn td-close" type="button" :aria-label="t('close')" @click="emit('close')">
          <AppIcon name="x" :size="16" />
        </button>
      </header>

      <div class="td-stage">
        <TimerRing :progress="ratio" :size="164" :stroke="11" color="currentColor" track="var(--td-track)">
          <template v-if="live">
            <span class="td-time cd-time">{{ display }}</span>
            <span class="td-phase">{{ liveLabel }}</span>
          </template>
          <template v-else>
            <AppIcon name="clock" :size="30" />
            <span class="td-phase">{{ t('countdown') }}</span>
          </template>
        </TimerRing>
      </div>

      <template v-if="live">
        <div class="td-status" :class="{ live: running || finished }">
          <span class="td-dot" aria-hidden="true" />
          <span>{{ stateText }}</span>
        </div>
        <div class="cd-meta">
          <span v-if="countdown?.name.trim()" class="cd-tag">{{ countdown.name.trim() }}</span>
          <span class="cd-tag">{{ t('countdownTime') }} · {{ targetLabel }}</span>
          <span v-if="liveRepeat !== 'none'" class="cd-tag repeat">{{ repeatLabels[liveRepeat] }}</span>
        </div>
        <div class="td-actions">
          <button
            v-if="finished"
            class="primary td-main-btn"
            type="button"
            :disabled="busy"
            @click="stopCountdown"
          >
            <AppIcon name="check" :size="16" />
            <span>{{ t('close') }}</span>
          </button>
          <template v-else>
            <button class="primary td-main-btn" type="button" :disabled="busy" @click="toggleCountdown">
              <AppIcon :name="running ? 'pause' : 'play'" :size="16" />
              <span>{{ running ? t('pause') : t('continueTimer') }}</span>
            </button>
            <button class="td-ghost" type="button" :disabled="busy" @click="stopCountdown">
              <AppIcon name="square" :size="14" />
              <span>{{ t('reset') }}</span>
            </button>
          </template>
        </div>
      </template>

      <template v-else>
        <div class="cd-form">
          <label class="cd-field">
            <span class="fld">{{ t('countdownName') }}</span>
            <input v-model="name" class="wide" :placeholder="t('countdownEnd')" @keydown.enter="startCountdown" />
          </label>
          <div class="cd-row">
            <label class="cd-field">
              <span class="fld">{{ t('countdownTime') }}</span>
              <input v-model="target" type="datetime-local" />
            </label>
            <label class="cd-field">
              <span class="fld">{{ t('repeat') }}</span>
              <select v-model="repeat">
                <option v-for="r in REPEATS" :key="r" :value="r">{{ repeatLabels[r] }}</option>
              </select>
            </label>
          </div>
        </div>
        <div class="td-actions">
          <button class="primary td-main-btn" type="button" :disabled="busy" @click="startCountdown">
            <AppIcon name="play" :size="16" />
            <span>{{ t('countdownStart') }}</span>
          </button>
        </div>
      </template>

      <p v-if="error" class="td-error" role="alert">{{ error }}</p>
    </section>
  </div>
</template>

<style scoped>
.cd-dialog {
  --td-accent: #d97706;
  --td-track: color-mix(in srgb, #f59e0b 14%, transparent);
}
:global(:root[data-theme="dark"]) .cd-dialog { --td-accent: #fbbf24; }
.cd-dialog.is-paused { --td-accent: var(--fg-dim); }
.cd-dialog.is-finished { --td-accent: #f97316; }
.cd-time { font-size: 30px; }
</style>
