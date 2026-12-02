<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import * as api from '../api'
import { REPEATS } from '../types'
import type { Repeat } from '../types'
import { t } from '../i18n'
import { nextDateTime } from '../utils/date'
import { playReminderSound } from '../utils/sound'
import AppIcon from '../components/AppIcon.vue'

const emit = defineEmits<{ (e: 'close'): void }>()

function defaultTarget(): string {
  const d = new Date(Date.now() + 10 * 60 * 1000)
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 16)
}

const name = ref('')
const target = ref(defaultTarget())
const repeat = ref<Repeat>('none')
const running = ref(false)
const remaining = ref(0)
let timer: number | null = null

const repeatLabels: Record<Repeat, string> = {
  none: t('repeatNone'), daily: t('repeatDaily'), weekly: t('repeatWeekly'), monthly: t('repeatMonthly'),
}

const display = computed(() => {
  const s = Math.max(0, remaining.value)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
})

function tick() {
  const ms = new Date(target.value).getTime() - Date.now()
  remaining.value = Math.ceil(ms / 1000)
  if (ms > 0) return
  playReminderSound()
  void api.notify(name.value || t('countdownEnd'), t('countdownEnd'))
  if (repeat.value === 'none') {
    running.value = false
    if (timer) window.clearInterval(timer)
    timer = null
  } else {
    target.value = nextDateTime(target.value, repeat.value)
    remaining.value = Math.ceil((new Date(target.value).getTime() - Date.now()) / 1000)
  }
}

function start() {
  if (running.value) {
    running.value = false
    if (timer) window.clearInterval(timer)
    timer = null
    return
  }
  if (!target.value || Number.isNaN(new Date(target.value).getTime())) return
  running.value = true
  tick()
  timer = window.setInterval(tick, 1000)
}

onUnmounted(() => {
  if (timer) window.clearInterval(timer)
})
</script>

<template>
  <div class="overlay-mask" @click.self="emit('close')">
    <div class="cd">
      <div class="set-head"><b>{{ t('countdown') }}</b><div class="spacer" /><button class="icon-btn" :aria-label="t('close')" @click="emit('close')"><AppIcon name="x" /></button></div>
      <label class="fld">{{ t('countdownName') }}</label>
      <input v-model="name" class="wide" :placeholder="t('countdownEnd')" />
      <div class="row">
        <div>
          <label class="fld">{{ t('countdownTime') }}</label>
          <input v-model="target" type="datetime-local" />
        </div>
        <div>
          <label class="fld">{{ t('repeat') }}</label>
          <select v-model="repeat"><option v-for="r in REPEATS" :key="r" :value="r">{{ repeatLabels[r] }}</option></select>
        </div>
      </div>
      <div v-if="running" class="cd-clock">{{ display }}</div>
      <div class="set-actions"><button class="primary" @click="start">{{ running ? t('pause') : t('countdownStart') }}</button></div>
    </div>
  </div>
</template>

<style scoped>
.cd { background: var(--glass-strong); backdrop-filter: var(--glass-blur); border: 1px solid var(--glass-border); color: var(--fg); border-radius: 18px; padding: 18px; width: min(420px, 92vw); box-shadow: var(--glass-shadow); }
.set-head { display: flex; align-items: center; margin-bottom: 10px; }
.fld { display: block; font-size: 12px; color: var(--fg-dim); margin: 8px 0 4px; }
.wide { width: 100%; }
.row { display: flex; gap: 12px; }
.row > div { flex: 1; min-width: 0; }
.row input, .row select { width: 100%; }
.cd-clock { font-size: 48px; font-weight: 700; text-align: center; font-variant-numeric: tabular-nums; margin: 14px 0; color: var(--accent); }
.set-actions { display: flex; justify-content: flex-end; margin-top: 14px; }
</style>
