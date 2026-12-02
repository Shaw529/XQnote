<script setup lang="ts">
import { ref, watch } from 'vue'
import { COLORS, REPEATS } from '../types'
import type { Todo, Repeat } from '../types'
import { t } from '../i18n'
import AppIcon from '../components/AppIcon.vue'

const props = defineProps<{ todo: Todo }>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'save', todo: Todo): void
  (e: 'delete', todo: Todo): void
}>()

const draft = ref<Todo>({ ...props.todo })
watch(
  () => props.todo,
  (v) => (draft.value = { ...v }),
)

const repeatLabels: Record<Repeat, string> = {
  none: t('repeatNone'),
  daily: t('repeatDaily'),
  weekly: t('repeatWeekly'),
  monthly: t('repeatMonthly'),
}

function save() {
  const title = draft.value.title.trim()
  if (!title) return
  draft.value.title = title
  emit('save', draft.value)
}
</script>

<template>
  <div class="overlay-mask" @click.self="emit('close')">
    <div class="detail">
      <div class="set-head">
        <b>{{ t('edit') }}</b>
        <div class="spacer" />
        <button class="icon-btn" :aria-label="t('close')" @click="emit('close')"><AppIcon name="x" /></button>
      </div>
      <label class="fld">{{ t('title') }}</label>
      <input v-model="draft.title" class="wide" />
      <label class="fld">{{ t('description') }}</label>
      <textarea v-model="draft.description" class="wide" rows="5" />
      <div class="row">
        <div>
          <label class="fld">{{ t('today') }}</label>
          <input v-model="draft.date" type="date" />
        </div>
        <div>
          <label class="fld">{{ t('time') }}</label>
          <input v-model="draft.time" type="time" />
        </div>
      </div>
      <label class="fld">{{ t('repeat') }}</label>
      <select v-model="draft.repeat" class="wide">
        <option v-for="r in REPEATS" :key="r" :value="r">{{ repeatLabels[r] }}</option>
      </select>
      <label class="fld">{{ t('color') }}</label>
      <div class="color-row">
        <span
          v-for="c in COLORS"
          :key="c"
          class="color-dot"
          :class="{ selected: draft.color === c }"
          :style="{ background: c }"
          @click="draft.color = draft.color === c ? null : c"
        />
        <span class="color-dot none" :class="{ selected: !draft.color }" role="button" :aria-label="t('none')" @click="draft.color = null">
          <AppIcon name="x" :size="11" />
        </span>
      </div>
      <div class="set-actions">
        <button class="danger" @click="emit('delete', draft)">{{ t('delete') }}</button>
        <button @click="emit('close')">{{ t('cancel') }}</button>
        <button class="primary" @click="save">{{ t('save') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.detail {
  background: var(--glass-strong);
  backdrop-filter: var(--glass-blur);
  border: 1px solid var(--glass-border);
  color: var(--fg);
  border-radius: 18px;
  padding: 18px;
  width: min(440px, 92vw);
  max-height: 88vh;
  overflow: auto;
  box-shadow: var(--glass-shadow);
}
.set-head { display: flex; align-items: center; margin-bottom: 12px; }
.fld { display: block; font-size: 12px; color: var(--fg-dim); margin: 10px 0 4px; }
.wide { width: 100%; }
.row { display: flex; gap: 12px; }
.row > div { flex: 1; min-width: 0; }
textarea { resize: vertical; font-family: inherit; border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; background: var(--card); color: var(--fg); }
.color-row { display: flex; gap: 8px; align-items: center; }
.color-dot { width: 18px; height: 18px; border-radius: 50%; cursor: pointer; border: 2px solid transparent; }
.color-dot.selected { border-color: var(--fg); }
.color-dot.none { border: 1px dashed var(--fg-dim); line-height: 14px; text-align: center; font-size: 10px; color: var(--fg-dim); }
.set-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 16px; }
button.danger { color: var(--danger); }
</style>
