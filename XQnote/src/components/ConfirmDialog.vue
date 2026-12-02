<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import { t } from '../i18n'
import AppIcon from './AppIcon.vue'

defineProps<{ message: string }>()
const emit = defineEmits<{ (e: 'confirm'): void; (e: 'cancel'): void }>()

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('cancel')
  if (e.key === 'Enter') emit('confirm')
}

onMounted(() => window.addEventListener('keydown', onKey))
onUnmounted(() => window.removeEventListener('keydown', onKey))

</script>

<template>
  <div class="overlay-mask" @click.self="emit('cancel')">
    <div class="confirm" role="alertdialog" aria-modal="true">
      <div class="confirm-icon"><AppIcon name="trash" :size="22" /></div>
      <p class="confirm-message">{{ message }}</p>
      <div class="confirm-actions">
        <button @click="emit('cancel')">{{ t('cancel') }}</button>
        <button class="danger-solid" @click="emit('confirm')">{{ t('delete') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.confirm {
  background: var(--glass-strong);
  backdrop-filter: var(--glass-blur);
  border: 1px solid var(--glass-border);
  border-radius: 18px;
  padding: 22px;
  width: min(340px, 90vw);
  text-align: center;
  box-shadow: var(--glass-shadow);
}
.confirm-icon {
  width: 44px;
  height: 44px;
  margin: 0 auto 12px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--danger) 14%, transparent);
  color: var(--danger);
}
.confirm-message { margin: 0 0 20px; font-size: 14px; color: var(--fg); line-height: 1.6; }
.confirm-actions { display: flex; gap: 10px; justify-content: center; }
.confirm-actions button { min-width: 90px; }
button.danger-solid { background: var(--danger); color: #fff; font-weight: 600; }
button.danger-solid:hover { filter: brightness(1.08); }
</style>
