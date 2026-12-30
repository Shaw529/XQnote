<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    /** 剩余比例 0..1 */
    progress: number
    size?: number
    stroke?: number
    color?: string
    track?: string
  }>(),
  { size: 140, stroke: 10, color: 'currentColor', track: 'rgba(255, 255, 255, 0.14)' },
)

const center = computed(() => props.size / 2)
const radius = computed(() => (props.size - props.stroke) / 2)
const circumference = computed(() => 2 * Math.PI * radius.value)
const dash = computed(() => {
  const ratio = Math.min(1, Math.max(0, Number.isFinite(props.progress) ? props.progress : 0))
  return ratio * circumference.value
})
const linecap = computed(() => (dash.value > 0.5 ? 'round' : 'butt'))
</script>

<template>
  <div class="timer-ring" :style="{ width: `${size}px`, height: `${size}px` }">
    <svg :width="size" :height="size" :viewBox="`0 0 ${size} ${size}`" aria-hidden="true">
      <circle
        :cx="center"
        :cy="center"
        :r="radius"
        fill="none"
        :stroke="track"
        :stroke-width="stroke"
      />
      <circle
        class="timer-ring-arc"
        :cx="center"
        :cy="center"
        :r="radius"
        fill="none"
        :stroke="color"
        :stroke-width="stroke"
        :stroke-linecap="linecap"
        :stroke-dasharray="`${dash} ${Math.max(0, circumference - dash)}`"
        :transform="`rotate(-90 ${center} ${center})`"
      />
    </svg>
    <div class="timer-ring-center">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.timer-ring {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
}
.timer-ring svg {
  display: block;
  overflow: visible;
}
.timer-ring-arc {
  transition: stroke-dasharray 0.35s linear, stroke 0.25s ease;
}
.timer-ring-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
  .timer-ring-arc {
    transition: none;
  }
}
</style>
