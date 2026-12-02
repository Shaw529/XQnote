<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { applyTheme } from '../store'
import { t } from '../i18n'
import * as api from '../api'
import { playReminderSound } from '../utils/sound'
import AppIcon from '../components/AppIcon.vue'

defineEmits<{ (e: 'close'): void }>()

type Phase = 'work' | 'break'
const workMinutes = ref(25)
const breakMinutes = ref(5)
const phase = ref<Phase>('work')
const remaining = ref(workMinutes.value * 60)
const running = ref(false)
let timer: number | null = null

const mmss = computed(() => {
  const m = Math.floor(remaining.value / 60)
  const s = remaining.value % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
})
const label = computed(() => (phase.value === 'work' ? t('work') : t('break')))
const emoji = computed(() => {
  if (!running.value) return '⏸️'
  const total = (phase.value === 'work' ? workMinutes.value : breakMinutes.value) * 60
  const ratio = remaining.value / total
  return ratio > 0.6 ? '😄' : ratio > 0.3 ? '🙂' : ratio > 0.1 ? '😮' : '😵'
})

function resetTimer(p: Phase = 'work') {
  phase.value = p
  remaining.value = (p === 'work' ? workMinutes.value : breakMinutes.value) * 60
}

watch([workMinutes, breakMinutes], () => {
  if (!running.value) resetTimer(phase.value)
})

function tick() {
  if (remaining.value > 0) remaining.value--
  if (remaining.value > 0) return
  const finished = phase.value
  playReminderSound()
  void api.notify(t('pomodoro'), finished === 'work' ? t('break') : t('work'))
  resetTimer(finished === 'work' ? 'break' : 'work')
}

function toggle() {
  running.value = !running.value
}
function reset() {
  running.value = false
  resetTimer('work')
}

onMounted(() => {
  applyTheme()
  timer = window.setInterval(() => {
    if (running.value) tick()
  }, 1000)
})
onUnmounted(() => {
  if (timer) window.clearInterval(timer)
})
</script>

<template>
  <div class="overlay-mask" @click.self="$emit('close')">
    <div class="pomodoro">
      <div class="pd-head"><b>{{ t('pomodoro') }}</b><div class="spacer" /><button class="icon-btn" :aria-label="t('close')" @click="$emit('close')"><AppIcon name="x" /></button></div>
      <div class="pd-emoji">{{ emoji }}</div>
      <div class="pd-phase" :class="phase">{{ label }}</div>
      <div class="pd-clock">{{ mmss }}</div>
      <div class="pd-durations">
        <label>{{ t('focusMinutes') }} <input v-model.number="workMinutes" type="number" min="1" max="180" /></label>
        <label>{{ t('breakMinutes') }} <input v-model.number="breakMinutes" type="number" min="1" max="60" /></label>
      </div>
      <div class="pd-controls">
        <button class="primary" @click="toggle">{{ running ? t('pause') : t('start') }}</button>
        <button @click="reset">{{ t('reset') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pomodoro { background: var(--glass-strong); backdrop-filter: var(--glass-blur); border: 1px solid var(--glass-border); color: var(--fg); border-radius: 20px; padding: 22px; width: min(360px, 92vw); text-align: center; box-shadow: var(--glass-shadow); }
.pd-head { display: flex; align-items: center; margin-bottom: 6px; }
.pd-emoji { font-size: 36px; transition: transform .3s ease; }
.pd-phase { font-size: 13px; color: var(--fg-dim); }
.pd-phase.work { color: var(--accent); }
.pd-phase.break { color: #4fc47f; }
.pd-clock { font-size: 56px; font-weight: 700; font-variant-numeric: tabular-nums; margin: 6px 0 12px; }
.pd-durations { display: flex; gap: 10px; justify-content: center; font-size: 12px; color: var(--fg-dim); margin-bottom: 14px; }
.pd-durations input { width: 54px; padding: 3px 5px; margin-left: 4px; }
.pd-controls { display: flex; gap: 8px; justify-content: center; }
</style>
