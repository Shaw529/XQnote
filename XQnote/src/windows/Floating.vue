<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { store, actions, applyTheme } from '../store'
import { t } from '../i18n'
import { showFloatingMenu, showMainWindow } from '../api'
import { normalizeFloatingStyle, type FloatingStyle } from '../types'
import AppIcon from '../components/AppIcon.vue'

defineEmits<{ (e: 'close'): void }>()

const todayTodos = computed(() => store.todos.filter((x) => !x.parentId && x.date === store.today))
const pending = computed(() => todayTodos.value.filter((x) => !x.done).length)
const doneCount = computed(() => todayTodos.value.filter((x) => x.done).length)
const totalCount = computed(() => todayTodos.value.length)
const completionRatio = computed(() => (totalCount.value ? doneCount.value / totalCount.value : 0))
const completionPercent = computed(() => Math.round(completionRatio.value * 100))
const remainingRatio = computed(() => (totalCount.value ? pending.value / totalCount.value : 0))
const allDone = computed(() => totalCount.value > 0 && pending.value === 0)

const liveOpacity = ref<number | null>(null)
const liveStyle = ref<FloatingStyle | null>(null)
const currentStyle = computed(() => normalizeFloatingStyle(liveStyle.value ?? store.settings.floatingStyle))
const currentOpacity = computed(() => liveOpacity.value ?? store.settings.floatingOpacity)
let unlistenOpacity: (() => void) | null = null
let unlistenStyle: (() => void) | null = null
let unlistenMenu: (() => void) | null = null

const bubbleAria = computed(() =>
  t('bubbleHintCounts', { pending: pending.value, done: doneCount.value }),
)
const bubbleTitle = computed(() => `${bubbleAria.value} · ${t('floatingMenuHint')}`)
const bubbleStyle = computed<Record<string, string | number>>(() => ({
  opacity: currentOpacity.value,
  '--bubble-progress': `${completionPercent.value}%`,
  '--bubble-complete': `${completionRatio.value * 360}deg`,
}))

/* ---- rings：外环完成率、内环待办剩余量 ---- */
const RING_OUTER = 35
const RING_INNER = 28.5
const RING_OUTER_LEN = 2 * Math.PI * RING_OUTER
const RING_INNER_LEN = 2 * Math.PI * RING_INNER
const outerOffset = computed(() => RING_OUTER_LEN * (1 - completionRatio.value))
const innerOffset = computed(() => RING_INNER_LEN * (1 - remainingRatio.value))

/* ---- orbit：外围小点均匀分布在轨道上，最多 8 个，多出折叠 ---- */
const ORBIT_MAX_DOTS = 8
const orbitDots = computed(() => {
  const items = todayTodos.value.slice(0, ORBIT_MAX_DOTS)
  const n = items.length
  return items.map((item, index) => {
    const angle = (-90 + (360 / n) * index) * (Math.PI / 180)
    return {
      id: item.id,
      cx: 44 + Math.cos(angle) * 38,
      cy: 44 + Math.sin(angle) * 38,
      done: item.done,
    }
  })
})
const orbitExtra = computed(() => Math.max(0, totalCount.value - ORBIT_MAX_DOTS))

/* ---- glyph：5×7 LED 点阵显示待办数字（>99 显示 99+） ---- */
const GLYPH_FONT: Record<string, string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
}
const glyphText = computed(() => (pending.value > 99 ? '99+' : String(pending.value)))
const glyphCells = computed(() => {
  const chars = glyphText.value.split('')
  const gap = 1
  const cols = chars.length * 5 + (chars.length - 1) * gap
  const spacing = cols > 11 ? 3.45 : 4.2
  const radius = cols > 11 ? 1.25 : 1.55
  const totalWidth = (cols - 1) * spacing
  const totalHeight = 6 * spacing
  const startX = (64 - totalWidth) / 2
  const startY = (24 - totalHeight) / 2
  const cells: { cx: number; cy: number; r: number; on: boolean }[] = []
  chars.forEach((char, charIndex) => {
    const pattern = GLYPH_FONT[char] ?? GLYPH_FONT['0']
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 5; col++) {
        const cx = startX + (charIndex * (5 + gap) + col) * spacing
        const cy = startY + row * spacing
        cells.push({ cx, cy, r: radius, on: pattern[row][col] === '1' })
      }
    }
  })
  return cells
})
const glyphMeter = computed(() => {
  if (!totalCount.value || !doneCount.value) return 0
  return Math.max(1, Math.round((doneCount.value / totalCount.value) * 5))
})

/* ---- pixel：原创像素小生物 ---- */
const PIXEL_ROWS = [
  '....BB....BB....',
  '...BBBB..BBBB...',
  '...BBBBBBBBBB...',
  '..BBBBBBBBBBBB..',
  '..BBBBBBBBBBBB..',
  '.BBBBBBBBBBBBBB.',
  '.BBBBBBBBBBBBBB.',
  '.BBBBBBBBBBBBBB.',
  '.BBBBBBBBBBBBBB.',
  '..BBBBBBBBBBBB..',
  '..BBBBBBBBBBBB..',
  '...BBBBBBBBBB...',
  '....BBBBBBBB....',
  '.....BB..BB.....',
  '....BBB..BBB....',
  '................',
]
const pixelCells = computed(() => {
  const cells: { x: number; y: number; ear: boolean }[] = []
  PIXEL_ROWS.forEach((row, y) => {
    ;[...row].forEach((cell, x) => {
      if (cell === 'B') cells.push({ x, y, ear: y <= 2 })
    })
  })
  return cells
})
const pixelMood = computed(() => {
  if (allDone.value) return 'happy'
  if (pending.value === 0) return 'sleepy'
  return 'awake'
})

async function focusMain() {
  try {
    await showMainWindow()
  } catch { /* 浏览器预览环境忽略 */ }
}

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

type FloatingMenuEvent =
  | { action: 'style'; value: FloatingStyle }
  | { action: 'opacity'; value: number }
  | { action: 'onTop' }

async function onContextMenu() {
  try {
    await showFloatingMenu({
      style: currentStyle.value,
      onTop: store.settings.floatingOnTop,
      opacity: currentOpacity.value,
    })
  } catch { /* 浏览器预览环境忽略 */ }
}

/** 原生右键菜单的勾选项：先更新浮窗视觉，再持久化并广播给其他窗口 */
async function applyFloatingMenuEvent(payload: FloatingMenuEvent) {
  if (payload.action === 'style') {
    const next = normalizeFloatingStyle(payload.value)
    store.settings.floatingStyle = next
    liveStyle.value = next
  } else if (payload.action === 'opacity') {
    const value = Number(payload.value)
    if (!Number.isFinite(value)) return
    const next = Math.min(1, Math.max(0.3, value))
    store.settings.floatingOpacity = next
    liveOpacity.value = next
  } else if (payload.action === 'onTop') {
    store.settings.floatingOnTop = !store.settings.floatingOnTop
  } else {
    return
  }
  try {
    await actions.updateSettings()
  } catch { /* 保存失败时保留当前会话内的视觉变更 */ }
}

onMounted(async () => {
  applyTheme()
  if (!store.loaded) void actions.init()
  syncWindow()
  document.documentElement.style.background = 'transparent'
  document.body.style.background = 'transparent'
  try {
    const { listen } = await import('@tauri-apps/api/event')
    unlistenOpacity = await listen<number>('xqnote:floating-opacity', (e) => {
      liveOpacity.value = e.payload
    })
    unlistenStyle = await listen<FloatingStyle>('xqnote:floating-style', (e) => {
      liveStyle.value = normalizeFloatingStyle(e.payload)
    })
    unlistenMenu = await listen<FloatingMenuEvent>('xqnote:floating-menu', (e) => {
      void applyFloatingMenuEvent(e.payload)
    })
  } catch { /* 浏览器预览环境忽略 */ }
})

onUnmounted(() => {
  unlistenOpacity?.()
  unlistenStyle?.()
  unlistenMenu?.()
  document.documentElement.style.background = ''
  document.body.style.background = ''
})
</script>

<template>
  <div
    class="float-bubble"
    :class="['style-' + currentStyle, { 'all-done': allDone, 'has-pending': pending > 0, 'is-empty': totalCount === 0 }]"
    :data-style="currentStyle"
    :style="bubbleStyle"
    role="button"
    tabindex="0"
    :aria-label="bubbleAria"
    :title="bubbleTitle"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @click="onActivate"
    @contextmenu.prevent.stop="onContextMenu"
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

    <!-- 1. 灵动胶囊：参考 Live Activities / 灵动岛 -->
    <template v-if="currentStyle === 'dynamic'">
      <span class="capsule-dot" aria-hidden="true" />
      <b class="bubble-pending">{{ pending }}</b>
      <span class="capsule-progress" aria-hidden="true"><i /></span>
      <span class="bubble-done"><AppIcon name="check" :size="10" />{{ doneCount }} {{ t('doneLabel') }}</span>
    </template>

    <!-- 2. 活动圆环：参考 Apple Watch 活动圆环 -->
    <template v-else-if="currentStyle === 'rings'">
      <svg class="rings-svg" viewBox="0 0 84 84" aria-hidden="true">
        <circle class="rings-track" cx="42" cy="42" :r="RING_OUTER" />
        <circle
          class="rings-outer"
          cx="42"
          cy="42"
          :r="RING_OUTER"
          :stroke-dasharray="RING_OUTER_LEN"
          :stroke-dashoffset="outerOffset"
        />
        <circle class="rings-inner-track" cx="42" cy="42" :r="RING_INNER" />
        <circle
          class="rings-inner"
          cx="42"
          cy="42"
          :r="RING_INNER"
          :stroke-dasharray="RING_INNER_LEN"
          :stroke-dashoffset="innerOffset"
        />
      </svg>
      <div class="rings-center">
        <b class="bubble-pending">{{ pending }}</b>
        <span class="bubble-label">{{ t('pendingLabel') }}</span>
      </div>
      <span class="bubble-done">{{ doneCount }} {{ t('doneLabel') }}</span>
    </template>

    <!-- 3. 桌面小组件：参考系统桌面 Widget -->
    <template v-else-if="currentStyle === 'widget'">
      <div class="widget-body">
        <div class="widget-top">
          <span class="widget-kicker">{{ t('today') }}</span>
          <span class="widget-ring" aria-hidden="true" />
        </div>
        <b class="bubble-pending">{{ pending }}</b>
        <div class="widget-bottom">
          <span class="bubble-label">{{ t('pendingLabel') }}</span>
          <span class="bubble-done"><AppIcon name="check" :size="9" />{{ doneCount }} {{ t('doneLabel') }}</span>
        </div>
        <span class="widget-bar" aria-hidden="true"><i /></span>
      </div>
    </template>

    <!-- 4. 星轨：参考太阳系仪 / 轨道可视化 -->
    <template v-else-if="currentStyle === 'orbit'">
      <svg class="orbit-svg" viewBox="0 0 88 88" aria-hidden="true">
        <circle class="orbit-track-2" cx="44" cy="44" r="30" />
        <circle class="orbit-track" cx="44" cy="44" r="38" />
        <g class="orbit-spin">
          <circle
            v-for="dot in orbitDots"
            :key="dot.id"
            class="orbit-dot"
            :class="dot.done ? 'done' : 'pending'"
            :cx="dot.cx"
            :cy="dot.cy"
            r="2.8"
          />
        </g>
      </svg>
      <div class="orbit-center">
        <b class="bubble-pending">{{ pending }}</b>
        <span class="bubble-label">{{ t('pendingLabel') }}</span>
        <span class="bubble-done">{{ doneCount }} {{ t('doneLabel') }}</span>
      </div>
      <span v-if="orbitExtra" class="orbit-extra">+{{ orbitExtra }}</span>
    </template>

    <!-- 5. 点阵徽章：参考 Nothing Glyph / LED 点阵 -->
    <template v-else-if="currentStyle === 'glyph'">
      <div class="glyph-body">
        <svg class="glyph-svg" viewBox="0 0 64 24" aria-hidden="true">
          <circle
            v-for="(cell, index) in glyphCells"
            :key="index"
            class="led"
            :class="{ on: cell.on }"
            :cx="cell.cx"
            :cy="cell.cy"
            :r="cell.r"
          />
        </svg>
        <div class="glyph-foot">
          <span v-if="allDone" class="glyph-check" aria-hidden="true">
            <AppIcon name="check" :size="11" />
          </span>
          <span v-else class="glyph-meter" aria-hidden="true">
            <i v-for="n in 5" :key="n" :class="{ on: n <= glyphMeter }" />
          </span>
          <span class="bubble-done glyph-done">{{ doneCount }} {{ t('doneLabel') }}</span>
        </div>
        <b class="bubble-pending sr-only">{{ pending }}</b>
      </div>
    </template>

    <!-- 6. 像素搭子：原创像素小生物（原创角色，参考拓麻歌子机制） -->
    <template v-else>
      <div class="pixel-body">
        <svg class="pixel-pet" :class="'mood-' + pixelMood" viewBox="0 0 16 16" aria-hidden="true">
          <rect
            v-for="(cell, index) in pixelCells"
            :key="index"
            class="pixel-cell"
            :class="{ ear: cell.ear }"
            :x="cell.x"
            :y="cell.y"
            width="1"
            height="1"
          />
          <!-- 小腿/脚底阴影 -->
          <rect class="pixel-shadow" x="4.5" y="14.5" width="7" height="0.7" rx="0.35" />
          <!-- 腮红 -->
          <rect class="pixel-cheek" x="3" y="9" width="2" height="1" rx="0.5" />
          <rect class="pixel-cheek" x="11" y="9" width="2" height="1" rx="0.5" />
          <!-- 开心：弯弯的笑眼 + 笑嘴 + 小星星 -->
          <g v-if="pixelMood === 'happy'" class="pixel-face">
            <path d="M4.5 7 L5.5 6.1 L6.5 7" fill="none" stroke="currentColor" stroke-width="0.9" stroke-linecap="round" />
            <path d="M9.5 7 L10.5 6.1 L11.5 7" fill="none" stroke="currentColor" stroke-width="0.9" stroke-linecap="round" />
            <path d="M6.4 9.4 Q8 11 9.6 9.4" fill="none" stroke="currentColor" stroke-width="0.8" stroke-linecap="round" />
          </g>
          <!-- 瞌睡：闭眼横线 + 小呼噜 -->
          <g v-else-if="pixelMood === 'sleepy'" class="pixel-face">
            <rect x="4.2" y="6.6" width="2.6" height="0.8" rx="0.4" />
            <rect x="9.2" y="6.6" width="2.6" height="0.8" rx="0.4" />
            <rect x="7.2" y="9.2" width="1.6" height="0.7" rx="0.35" />
            <text class="pixel-zzz" x="12.2" y="4.6" font-size="3.2" font-weight="700">z</text>
            <text class="pixel-zzz small" x="13.6" y="2.8" font-size="2.2" font-weight="700">z</text>
          </g>
          <!-- 认真：睁眼 + 小胡子/小嘴 -->
          <g v-else class="pixel-face">
            <g class="pixel-eyes-open">
              <rect x="4.3" y="5.8" width="2.4" height="2.4" rx="0.5" />
              <rect x="9.3" y="5.8" width="2.4" height="2.4" rx="0.5" />
            </g>
            <rect class="pixel-glint" x="4.8" y="6.2" width="0.8" height="0.8" />
            <rect class="pixel-glint" x="9.8" y="6.2" width="0.8" height="0.8" />
            <rect x="7.2" y="9.1" width="1.6" height="0.8" rx="0.4" />
          </g>
          <!-- 完成时的小星星 -->
          <g v-if="allDone" class="pixel-sparkles">
            <rect class="pixel-sparkle" x="1.5" y="3.2" width="1" height="1" />
            <rect class="pixel-sparkle" x="1.9" y="2.8" width="0.2" height="1.8" />
            <rect class="pixel-sparkle" x="1.1" y="3.6" width="1.8" height="0.2" />
            <rect class="pixel-sparkle" x="13.4" y="5.8" width="0.8" height="0.8" />
            <rect class="pixel-sparkle" x="12.6" y="9.2" width="0.7" height="0.7" />
          </g>
        </svg>
        <div class="pixel-label">
          <span class="pixel-stat">
            <span class="pixel-key">{{ t('pendingLabel') }}</span>
            <b class="bubble-pending">{{ pending }}</b>
          </span>
          <span class="pixel-sep" aria-hidden="true">/</span>
          <span class="pixel-stat">
            <span class="pixel-key">{{ t('doneLabel') }}</span>
            <span class="bubble-done">{{ doneCount }}</span>
          </span>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.float-bubble {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  color: var(--fg);
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  outline: none;
  transition: opacity 0.12s linear, transform 0.18s ease, box-shadow 0.18s ease, width 0.18s ease, background-color 0.2s ease;
}
.float-bubble:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.bubble-pending,
.bubble-label,
.bubble-done {
  position: relative;
  z-index: 2;
}
.sr-only {
  position: absolute !important;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.bubble-close {
  position: absolute;
  z-index: 8;
  top: 0;
  right: 0;
  width: 18px;
  height: 18px;
  min-width: 18px;
  min-height: 18px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 50%;
  background: rgba(12, 18, 24, 0.78);
  color: #fff;
  opacity: 0;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.3);
  transform: translate(30%, -30%);
  transition: opacity 0.15s ease, background-color 0.15s ease, transform 0.15s ease;
}
.float-bubble:hover .bubble-close,
.float-bubble:focus-within .bubble-close {
  opacity: 1;
}
.bubble-close:hover {
  background: #e5484d;
  transform: translate(30%, -30%) scale(1.08);
}

/* ============ 1. 灵动胶囊 ============ */
.style-dynamic {
  width: 90px;
  height: 46px;
  margin: 25px auto;
  padding: 0 10px;
  gap: 6px;
  border-radius: 24px;
  background: linear-gradient(150deg, rgba(36, 41, 49, 0.97), rgba(11, 14, 19, 0.985));
  border: 1px solid rgba(255, 255, 255, 0.11);
  box-shadow: 0 9px 22px rgba(0, 0, 0, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.13), inset 0 -1px 0 rgba(0, 0, 0, 0.35);
  color: #f5f7fa;
}
.style-dynamic:hover {
  width: 94px;
  transform: translateY(-1px);
  box-shadow: 0 12px 26px rgba(0, 0, 0, 0.46), inset 0 1px 0 rgba(255, 255, 255, 0.2), inset 0 -1px 0 rgba(0, 0, 0, 0.35);
}
.style-dynamic:active {
  transform: translateY(0) scale(0.97);
}
.capsule-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #ffb020;
  box-shadow: 0 0 0 3px rgba(255, 176, 32, 0.14), 0 0 8px rgba(255, 176, 32, 0.55);
  transition: background-color 0.25s ease, box-shadow 0.25s ease;
}
.style-dynamic.all-done .capsule-dot {
  background: #30d158;
  box-shadow: 0 0 0 3px rgba(48, 209, 88, 0.14), 0 0 8px rgba(48, 209, 88, 0.55);
}
.style-dynamic.is-empty .capsule-dot {
  background: #6b7280;
  box-shadow: 0 0 0 3px rgba(107, 114, 128, 0.14);
}
.style-dynamic .bubble-pending {
  font-size: 19px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.03em;
  color: #fff;
}
.capsule-progress {
  flex: 1;
  min-width: 10px;
  height: 4px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.16);
  overflow: hidden;
}
.capsule-progress i {
  display: block;
  height: 100%;
  width: var(--bubble-progress);
  border-radius: inherit;
  background: linear-gradient(90deg, #ffb020, #ffd60a);
  transition: width 0.25s ease;
}
.style-dynamic.all-done .capsule-progress i {
  background: #30d158;
}
.style-dynamic .bubble-done {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 4px 6px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.1);
  color: #d8dde6;
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}
.style-dynamic.all-done .bubble-done {
  color: #7ee787;
  background: rgba(48, 209, 88, 0.16);
}

/* ============ 2. 活动圆环 ============ */
.style-rings {
  width: 78px;
  height: 78px;
  margin: 9px auto;
  border-radius: 50%;
  background: radial-gradient(circle at 32% 24%, rgba(255, 255, 255, 0.3), transparent 40%), linear-gradient(150deg, rgba(34, 42, 52, 0.95), rgba(10, 14, 20, 0.98));
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.4), inset 0 1px 0 rgba(255, 255, 255, 0.15);
  color: #f5f7fa;
}
.style-rings:hover {
  transform: translateY(-2px) scale(1.04);
  box-shadow: 0 12px 24px rgba(0, 0, 0, 0.46), inset 0 1px 0 rgba(255, 255, 255, 0.22);
}
.style-rings:active {
  transform: scale(0.97);
}
.rings-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
}
.rings-track {
  fill: none;
  stroke: rgba(255, 255, 255, 0.14);
  stroke-width: 4.2;
}
.rings-outer {
  fill: none;
  stroke: #ffb020;
  stroke-width: 4.2;
  stroke-linecap: round;
  transform: rotate(-90deg);
  transform-origin: 42px 42px;
  transition: stroke-dashoffset 0.3s ease, stroke 0.25s ease;
}
.rings-inner-track {
  fill: none;
  stroke: rgba(255, 255, 255, 0.1);
  stroke-width: 3.4;
}
.rings-inner {
  fill: none;
  stroke: #5ac8fa;
  stroke-width: 3.4;
  stroke-linecap: round;
  transform: rotate(-90deg);
  transform-origin: 42px 42px;
  transition: stroke-dashoffset 0.3s ease, stroke 0.25s ease;
}
.style-rings.all-done .rings-outer,
.style-rings.all-done .rings-inner {
  stroke: #30d158;
}
.rings-center {
  position: relative;
  z-index: 2;
  width: 42px;
  height: 42px;
  border-radius: 50%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  background: radial-gradient(circle at 35% 28%, rgba(255, 255, 255, 0.14), rgba(0, 0, 0, 0.26));
  box-shadow: inset 0 1px 2px rgba(255, 255, 255, 0.14), 0 2px 6px rgba(0, 0, 0, 0.35);
}
.style-rings .bubble-pending {
  font-size: 22px;
  font-weight: 700;
  line-height: 1;
  color: #fff;
}
.style-rings .bubble-label {
  font-size: 8px;
  line-height: 1;
  color: rgba(255, 255, 255, 0.56);
}
.style-rings .bubble-done {
  position: absolute;
  left: 50%;
  bottom: 5px;
  z-index: 3;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 5px;
  border-radius: 8px;
  background: rgba(10, 14, 20, 0.9);
  border: 1px solid rgba(255, 255, 255, 0.15);
  color: #7ee787;
  font-size: 8px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}

/* ============ 3. 桌面小组件 ============ */
.style-widget {
  width: 76px;
  height: 76px;
  margin: 10px auto;
  padding: 8px 8px 7px;
  border-radius: 20px;
  flex-direction: column;
  align-items: stretch;
  justify-content: center;
  background: linear-gradient(155deg, rgba(255, 255, 255, 0.22), rgba(255, 255, 255, 0.05) 44%, rgba(0, 0, 0, 0.15)), var(--glass-strong);
  border: 1px solid color-mix(in srgb, var(--accent) 26%, var(--glass-border));
  box-shadow: 0 8px 18px rgba(0, 0, 0, 0.3), inset 0 1px 0 rgba(255, 255, 255, 0.36);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: var(--fg);
}
.style-widget:hover {
  transform: translateY(-2px) scale(1.03);
  box-shadow: 0 12px 24px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.46);
}
.style-widget:active {
  transform: scale(0.97);
}
.widget-body {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
}
.widget-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  margin-bottom: 1px;
}
.widget-kicker {
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.04em;
  line-height: 1;
  color: var(--fg-muted);
}
.widget-ring {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  border: 1.5px solid var(--accent);
  opacity: 0.9;
  transition: background-color 0.25s ease, border-color 0.25s ease;
}
.style-widget.all-done .widget-ring {
  background: #30d158;
  border-color: #30d158;
}
.style-widget .bubble-pending {
  font-size: 28px;
  font-weight: 750;
  line-height: 0.95;
  letter-spacing: -0.04em;
  color: var(--fg);
  margin: 2px 0 4px;
}
.widget-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  width: 100%;
  margin-bottom: 5px;
}
.style-widget .bubble-label {
  font-size: 9px;
  font-weight: 500;
  line-height: 1;
  color: var(--fg-muted);
  white-space: nowrap;
}
.style-widget .bubble-done {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  color: var(--accent-strong, var(--accent));
  font-size: 9px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}
.style-widget.all-done .bubble-done {
  color: #30a45a;
}
.widget-bar {
  display: block;
  width: 100%;
  height: 3px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--fg) 12%, transparent);
  overflow: hidden;
}
.widget-bar i {
  display: block;
  height: 100%;
  width: var(--bubble-progress);
  border-radius: inherit;
  background: var(--accent);
  transition: width 0.25s ease;
}
.style-widget.all-done .widget-bar i {
  background: #30d158;
}

/* ============ 4. 星轨 ============ */
.style-orbit {
  width: 88px;
  height: 88px;
  margin: 4px auto;
  border-radius: 50%;
  background: transparent;
  color: #eaf2ff;
}
.style-orbit:hover {
  transform: scale(1.03);
}
.style-orbit:active {
  transform: scale(0.97);
}
.orbit-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  transition: filter 0.25s ease;
}
.orbit-track-2 {
  fill: none;
  stroke: rgba(160, 200, 255, 0.13);
  stroke-width: 1;
}
.orbit-track {
  fill: none;
  stroke: rgba(160, 200, 255, 0.3);
  stroke-width: 1.2;
  stroke-dasharray: 1.5 3.5;
  transition: stroke 0.25s ease;
}
.orbit-spin {
  transform-origin: 44px 44px;
  animation: orbit-spin 22s linear infinite;
}
.style-orbit:not(.has-pending) .orbit-spin {
  animation-play-state: paused;
}
.orbit-dot {
  stroke-width: 1;
  transition: fill 0.2s ease, stroke 0.2s ease;
}
.orbit-dot.pending {
  fill: #0d1726;
  stroke: #7dd3fc;
}
.orbit-dot.done {
  fill: #ffd60a;
  stroke: #ffd60a;
  filter: drop-shadow(0 0 2px rgba(255, 214, 10, 0.8));
}
.style-orbit.all-done .orbit-track {
  stroke: rgba(48, 209, 88, 0.75);
  stroke-dasharray: none;
}
.style-orbit.all-done .orbit-svg {
  filter: drop-shadow(0 0 5px rgba(48, 209, 88, 0.35));
}
.style-orbit.all-done .orbit-dot.done {
  fill: #30d158;
  stroke: #30d158;
  filter: drop-shadow(0 0 2px rgba(48, 209, 88, 0.8));
}
.orbit-center {
  position: relative;
  z-index: 2;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  background: radial-gradient(circle at 34% 26%, rgba(125, 211, 252, 0.38), rgba(15, 23, 42, 0.96) 58%, #050a12);
  border: 1px solid rgba(125, 211, 252, 0.4);
  box-shadow: 0 6px 14px rgba(0, 0, 0, 0.42), inset 0 1px 1px rgba(255, 255, 255, 0.25);
  transition: box-shadow 0.25s ease, border-color 0.25s ease;
}
.style-orbit.has-pending .orbit-center {
  box-shadow: 0 6px 14px rgba(0, 0, 0, 0.42), inset 0 1px 1px rgba(255, 255, 255, 0.25), 0 0 14px rgba(56, 189, 248, 0.22);
}
.style-orbit.all-done .orbit-center {
  border-color: rgba(48, 209, 88, 0.55);
  box-shadow: 0 6px 14px rgba(0, 0, 0, 0.42), inset 0 1px 1px rgba(255, 255, 255, 0.25), 0 0 14px rgba(48, 209, 88, 0.28);
}
.style-orbit .bubble-pending {
  font-size: 20px;
  font-weight: 700;
  line-height: 1;
  color: #fff;
}
.style-orbit .bubble-label {
  font-size: 8px;
  line-height: 1;
  color: rgba(226, 238, 255, 0.55);
}
.style-orbit .bubble-done {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  margin-top: 1px;
  color: #ffd60a;
  font-size: 8px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}
.style-orbit.all-done .bubble-done {
  color: #7ee787;
}
.orbit-extra {
  position: absolute;
  z-index: 3;
  right: 1px;
  bottom: 11px;
  min-width: 17px;
  height: 15px;
  padding: 0 4px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  background: rgba(13, 23, 38, 0.92);
  border: 1px solid rgba(125, 211, 252, 0.35);
  color: #bae6fd;
  font-size: 8px;
  font-weight: 600;
  line-height: 1;
}

/* ============ 5. 点阵徽章 ============ */
.style-glyph {
  width: 78px;
  height: 78px;
  margin: 9px auto;
  border-radius: 50%;
  background: radial-gradient(circle at 36% 28%, #2b2e34, #0c0d10 62%, #050607);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.12), inset 0 -2px 6px rgba(0, 0, 0, 0.5);
  color: #f4f4f5;
}
.style-glyph:hover {
  transform: translateY(-2px) scale(1.03);
  box-shadow: 0 12px 24px rgba(0, 0, 0, 0.54), inset 0 1px 0 rgba(255, 255, 255, 0.18), inset 0 -2px 6px rgba(0, 0, 0, 0.5), 0 0 16px rgba(255, 255, 255, 0.1);
}
.style-glyph:active {
  transform: scale(0.97);
}
.glyph-body {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: 100%;
  height: 100%;
}
.glyph-svg {
  width: 58px;
  height: 22px;
  overflow: visible;
}
.led {
  fill: rgba(255, 255, 255, 0.1);
}
.led.on {
  fill: #f5f5f7;
  filter: drop-shadow(0 0 1.5px rgba(255, 255, 255, 0.75));
}
.style-glyph.all-done .led.on {
  fill: #30d158;
  filter: drop-shadow(0 0 1.5px rgba(48, 209, 88, 0.75));
}
.glyph-foot {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  min-height: 17px;
}
.glyph-meter {
  display: flex;
  align-items: center;
  gap: 2px;
}
.glyph-meter i {
  display: block;
  width: 4px;
  height: 4px;
  border-radius: 1px;
  background: rgba(255, 255, 255, 0.14);
}
.glyph-meter i.on {
  background: #ffb020;
  box-shadow: 0 0 3px rgba(255, 176, 32, 0.6);
}
.style-glyph.all-done .glyph-meter i.on {
  background: #30d158;
}
.glyph-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 11px;
  color: #30d158;
}
.glyph-done {
  color: rgba(255, 255, 255, 0.58);
  font-size: 8px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}
.style-glyph.all-done .glyph-done {
  color: #7ee787;
}

/* ============ 6. 像素搭子 ============ */
.style-pixel {
  width: 88px;
  height: 88px;
  margin: 4px auto;
  border-radius: 26px;
  background: transparent;
  flex-direction: column;
  justify-content: center;
  gap: 1px;
  color: var(--fg);
}
.style-pixel::before {
  content: '';
  position: absolute;
  inset: 4px 4px 18px;
  border-radius: 50%;
  background: radial-gradient(circle, color-mix(in srgb, var(--accent) 16%, transparent), transparent 68%);
  opacity: 0.75;
  pointer-events: none;
  transition: background 0.3s ease, opacity 0.3s ease;
}
.style-pixel:hover::before {
  opacity: 1;
}
.style-pixel.all-done::before {
  background: radial-gradient(circle, rgba(48, 209, 88, 0.28), transparent 68%);
  opacity: 1;
}
.style-pixel:hover {
  transform: translateY(-1px);
}
.style-pixel:active {
  transform: scale(0.97);
}
.pixel-body {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0;
}
.pixel-pet {
  width: 58px;
  height: 58px;
  overflow: visible;
  shape-rendering: crispEdges;
  transform-origin: 50% 84%;
}
.pixel-cell {
  fill: #67d9bc;
}
.pixel-cell.ear {
  fill: #9cebd4;
}
.style-pixel:not(.has-pending):not(.all-done) .pixel-cell {
  fill: #8fa3b8;
  opacity: 0.76;
}
.style-pixel:not(.has-pending):not(.all-done) .pixel-cell.ear {
  fill: #a9bbcd;
}
.style-pixel.all-done .pixel-cell {
  fill: #55d98a;
}
.style-pixel.all-done .pixel-cell.ear {
  fill: #a7f3c8;
}
.pixel-shadow {
  fill: rgba(0, 0, 0, 0.22);
}
.pixel-face {
  fill: #143c35;
  color: #143c35;
}
.style-pixel:not(.has-pending):not(.all-done) .pixel-face {
  fill: #334155;
  color: #334155;
}
.pixel-glint {
  fill: #ffffff;
  opacity: 0.9;
}
.pixel-cheek {
  fill: #ff8fa3;
  opacity: 0.52;
}
.pixel-zzz {
  fill: #64748b;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  opacity: 0.75;
}
.pixel-zzz.small {
  opacity: 0.45;
}
.pixel-sparkle {
  fill: #ffd60a;
}
.pixel-label {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--glass-strong) 82%, transparent);
  border: 1px solid var(--glass-border);
  box-shadow: 0 3px 8px rgba(0, 0, 0, 0.18);
  font-size: 9px;
  line-height: 1.1;
  color: var(--fg-muted);
  white-space: nowrap;
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}
.pixel-stat {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.pixel-key {
  opacity: 0.85;
}
.style-pixel .bubble-pending {
  color: var(--fg);
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}
.style-pixel .bubble-done {
  color: var(--accent-strong, var(--accent));
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}
.style-pixel.all-done .bubble-done {
  color: #30a45a;
}
.pixel-sep {
  opacity: 0.4;
}

/* 像素搭子动画：悬停歪头/眨眼、待办呼吸、清空后跳一下、无待办打瞌睡 */
.style-pixel.has-pending:not(.all-done) .pixel-pet {
  animation: pet-breathe 3.4s ease-in-out infinite;
}
.style-pixel:not(.has-pending):not(.all-done) .pixel-pet {
  animation: pet-sleep 4.2s ease-in-out infinite;
}
.style-pixel.all-done .pixel-pet {
  animation: pet-hop 0.8s ease-out 1;
}
.style-pixel.has-pending:not(.all-done):hover .pixel-pet {
  animation: pet-tilt 0.9s ease-in-out infinite;
}
.style-pixel.has-pending:not(.all-done):hover .pixel-eyes-open {
  transform-box: fill-box;
  transform-origin: center;
  animation: pet-blink 1.8s ease-in-out infinite;
}

@keyframes orbit-spin {
  to { transform: rotate(360deg); }
}
@keyframes pet-breathe {
  0%, 100% { transform: translateY(0) scale(1); }
  50% { transform: translateY(-1px) scale(1.02, 0.98); }
}
@keyframes pet-sleep {
  0%, 100% { transform: translateY(0) rotate(0deg); opacity: 0.92; }
  50% { transform: translateY(1px) rotate(-1.5deg); opacity: 1; }
}
@keyframes pet-hop {
  0%, 100% { transform: translateY(0) rotate(0deg); }
  35% { transform: translateY(-5px) rotate(-3deg); }
  65% { transform: translateY(-2px) rotate(2deg); }
}
@keyframes pet-tilt {
  0%, 100% { transform: rotate(0deg); }
  50% { transform: rotate(-5deg) translateY(-1px); }
}
@keyframes pet-blink {
  0%, 86%, 100% { transform: scaleY(1); }
  90%, 96% { transform: scaleY(0.15); }
}

@media (prefers-reduced-motion: reduce) {
  .float-bubble,
  .float-bubble *,
  .float-bubble *::before,
  .float-bubble *::after {
    animation: none !important;
    transition: none !important;
  }
}
</style>
