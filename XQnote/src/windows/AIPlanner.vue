<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { actions, store } from '../store'
import { lang, t } from '../i18n'
import * as api from '../api'
import AppIcon from '../components/AppIcon.vue'
import {
  buildPlanPrompt,
  isValidDate,
  MAX_PLAN_DAYS,
  MAX_PLAN_PER_DAY,
  parsePlanResponse,
  planEndDate,
  planTasksToTodos,
  PlanParseError,
  type PlanSubtask,
  type PlanTask,
} from '../utils/aiPlan'
import { diffDays, isHm, weekdayName } from '../utils/date'

const props = defineProps<{
  configured: boolean
  sessionId: string
}>()

const emit = defineEmits<{ (e: 'open-config'): void }>()

const goal = ref('')
const startDate = ref(store.today)
const deadline = ref('')
const maxPerDay = ref<number | ''>(5)
const referenceExisting = ref(false)

const generating = ref(false)
const submitting = ref(false)
const draft = ref<PlanTask[]>([])
const dropped = ref(0)
const error = ref('')
const notice = ref('')
const success = ref('')

let localSeq = 0
function draftId(prefix: 'p' | 'c'): string {
  localSeq += 1
  return `${prefix}-${Date.now().toString(36)}-${localSeq}`
}

const maxDeadline = computed(() => planEndDate(startDate.value) || undefined)
const endDate = computed(() => planEndDate(startDate.value, deadline.value || null))

const formError = computed(() => {
  const start = startDate.value
  if (!start || !isValidDate(start)) return t('planGoalRequired')
  if (start < store.today) return t('planStartPast')
  if (deadline.value) {
    if (!isValidDate(deadline.value)) return t('planDeadlineOrder')
    if (deadline.value < start) return t('planDeadlineOrder')
    if (diffDays(start, deadline.value) > MAX_PLAN_DAYS - 1) {
      return t('planRangeTooLong', { days: MAX_PLAN_DAYS })
    }
  }
  const perDay = maxPerDay.value
  if (
    perDay !== '' &&
    (typeof perDay !== 'number' || !Number.isInteger(perDay) || perDay < 1 || perDay > MAX_PLAN_PER_DAY)
  ) {
    return t('planMaxInvalid', { max: MAX_PLAN_PER_DAY })
  }
  return ''
})

const rangeSummary = computed(() => {
  const from = startDate.value
  const to = endDate.value
  if (!from || !to || !isValidDate(from) || !isValidDate(to)) return ''
  return t('planRangeSummary', { from, to, days: diffDays(from, to) + 1 })
})

const canGenerate = computed(
  () =>
    props.configured &&
    !generating.value &&
    !submitting.value &&
    !!goal.value.trim() &&
    !!startDate.value &&
    !formError.value,
)

const hasDraft = computed(() => draft.value.length > 0)

const stats = computed(() => {
  const parents = draft.value.length
  const children = draft.value.reduce((sum, task) => sum + task.children.length, 0)
  const days = new Set(draft.value.filter((task) => isValidDate(task.date)).map((task) => task.date)).size
  return { total: parents + children, parents, children, days }
})

interface DraftGroup {
  key: string
  date: string
  label: string
  tasks: PlanTask[]
}

const groups = computed<DraftGroup[]>(() => {
  const map = new Map<string, PlanTask[]>()
  for (const task of draft.value) {
    const key = isValidDate(task.date) ? task.date : ''
    const list = map.get(key) ?? []
    list.push(task)
    map.set(key, list)
  }
  return [...map.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
    .map(([date, tasks]) => ({
      key: date || 'invalid',
      date,
      label: date ? `${date} · ${weekdayName(date, lang.value)}` : t('planInvalidDate'),
      tasks,
    }))
})

/** 某天已有未完成顶层待办数（用于草稿提示与可选的提示词参考） */
function existingUnfinishedCount(date: string): number {
  return store.todos.filter((todo) => !todo.parentId && !todo.done && todo.date === date).length
}

function existingCountsInRange(): Record<string, number> {
  const counts: Record<string, number> = {}
  const from = startDate.value
  const to = endDate.value
  if (!from || !to) return counts
  for (const todo of store.todos) {
    if (todo.parentId || todo.done || !todo.date) continue
    if (todo.date < from || todo.date > to) continue
    counts[todo.date] = (counts[todo.date] ?? 0) + 1
  }
  return counts
}

function generateErrorMessage(e: unknown): string {
  if (e instanceof PlanParseError) {
    return e.code === 'noValidTasks' || e.code === 'emptyResponse' ? t('planNoValid') : t('planParseInvalid')
  }
  return t('planGenerateFailed', { msg: e instanceof Error ? e.message : String(e) })
}

async function generatePlan() {
  if (!canGenerate.value) return
  generating.value = true
  error.value = ''
  notice.value = ''
  success.value = ''
  dropped.value = 0

  const start = startDate.value
  const end = endDate.value
  const max = maxPerDay.value === '' ? null : maxPerDay.value
  const prompt = buildPlanPrompt({
    goal: goal.value.trim(),
    startDate: start,
    deadline: deadline.value || undefined,
    maxPerDay: max,
    today: store.today,
    existingCounts: referenceExisting.value ? existingCountsInRange() : undefined,
    language: lang.value,
  })

  let raw = ''
  try {
    await api.aiChatStream(
      store.settings.aiProtocol ?? 'openai',
      [{ role: 'user', content: prompt }],
      (store.settings.aiBaseUrl ?? '').replace(/\/$/, ''),
      store.settings.aiApiKey ?? '',
      store.settings.aiModel ?? '',
      props.sessionId,
      (delta) => {
        raw += delta
      },
    )
    const parsed = parsePlanResponse(raw, { startDate: start, endDate: end, maxPerDay: max })
    draft.value = parsed.tasks
    dropped.value = parsed.dropped
    notice.value = parsed.dropped > 0 ? t('planDropped', { count: parsed.dropped }) : ''
  } catch (e) {
    error.value = generateErrorMessage(e)
  } finally {
    generating.value = false
  }
}

function addSubtask(taskId: string) {
  if (submitting.value) return
  const task = draft.value.find((item) => item.id === taskId)
  if (!task) return
  const id = draftId('c')
  task.children.push({ id, title: '', description: '' })
  void nextTick(() => {
    const inputs = document.querySelectorAll<HTMLInputElement>('.plan-sub-input')
    inputs[inputs.length - 1]?.focus()
  })
}

function removeTask(taskId: string) {
  if (submitting.value) return
  draft.value = draft.value.filter((task) => task.id !== taskId)
  error.value = ''
}

function removeSubtask(taskId: string, subId: string) {
  if (submitting.value) return
  const task = draft.value.find((item) => item.id === taskId)
  if (!task) return
  task.children = task.children.filter((child: PlanSubtask) => child.id !== subId)
  error.value = ''
}

function clearDraft() {
  if (submitting.value || generating.value) return
  draft.value = []
  dropped.value = 0
  notice.value = ''
  error.value = ''
  success.value = ''
}

function invalidDraft(): boolean {
  return draft.value.some(
    (task) =>
      !task.title.trim() ||
      !isValidDate(task.date) ||
      (!!task.time && !isHm(task.time)) ||
      task.children.some((child) => !child.title.trim()),
  )
}

async function confirmPlan() {
  if (submitting.value || generating.value || !hasDraft.value) return
  success.value = ''
  notice.value = ''
  if (invalidDraft()) {
    error.value = t('planInvalidDraft')
    return
  }
  submitting.value = true
  error.value = ''
  try {
    const created = await actions.importPlanTodos(planTasksToTodos(draft.value))
    draft.value = []
    dropped.value = 0
    success.value = t('planCreated', { count: created.length })
  } catch (e) {
    error.value = t('planCreateFailed', { msg: e instanceof Error ? e.message : String(e) })
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <section class="planner">
    <div class="planner-scroll">
      <div v-if="!configured" class="plan-need" role="status">
        <span>{{ t('planConfigNeed') }}</span>
        <button class="plan-config-btn" type="button" @click="emit('open-config')">{{ t('chatSettings') }}</button>
      </div>

      <section class="plan-form-card">
        <label class="plan-field">
          <span>{{ t('planGoal') }}</span>
          <textarea
            v-model="goal"
            class="plan-goal"
            rows="3"
            :placeholder="t('planGoalPlaceholder')"
            :disabled="generating || submitting"
            @input="error = ''"
          />
        </label>

        <div class="plan-fields">
          <label class="plan-field">
            <span>{{ t('planStartDate') }}</span>
            <input
              v-model="startDate"
              class="plan-start"
              type="date"
              :min="store.today"
              :disabled="generating || submitting"
            />
          </label>
          <label class="plan-field">
            <span>{{ t('planDeadline') }}</span>
            <input
              v-model="deadline"
              class="plan-deadline"
              type="date"
              :min="startDate || undefined"
              :max="maxDeadline"
              :disabled="generating || submitting"
            />
          </label>
          <label class="plan-field">
            <span>{{ t('planMaxPerDay') }}</span>
            <input
              v-model.number="maxPerDay"
              class="plan-max"
              type="number"
              min="1"
              :max="MAX_PLAN_PER_DAY"
              step="1"
              :placeholder="t('planMaxPerDayPlaceholder')"
              :disabled="generating || submitting"
            />
          </label>
        </div>

        <label class="plan-check">
          <input v-model="referenceExisting" type="checkbox" :disabled="generating || submitting" />
          <span>{{ t('planReferenceExisting') }}</span>
        </label>

        <p v-if="formError" class="plan-error" role="alert">{{ formError }}</p>
        <div class="plan-form-actions">
          <span v-if="rangeSummary" class="hint plan-range">{{ rangeSummary }}</span>
          <div class="spacer" />
          <button class="primary plan-generate" type="button" :disabled="!canGenerate" @click="generatePlan">
            <AppIcon name="sparkles" :size="15" />
            {{ generating ? t('planGenerating') : hasDraft ? t('planRegenerate') : t('planGenerate') }}
          </button>
        </div>
        <p v-if="generating" class="hint plan-generating" role="status">{{ t('planGenerating') }}</p>
      </section>

      <div v-if="error" class="plan-error-banner" role="alert">{{ error }}</div>
      <div v-if="success" class="plan-success-banner" role="status">{{ success }}</div>
      <div v-if="notice" class="plan-notice" role="status">{{ notice }}</div>

      <template v-if="hasDraft">
        <div class="plan-draft-head">
          <b>{{ t('planDraftTitle') }}</b>
          <span class="hint">{{ t('planSummary', stats) }}</span>
        </div>

        <section
          v-for="group in groups"
          :key="group.key"
          class="plan-day"
          :class="{ invalid: !group.date }"
        >
          <header class="plan-day-head">
            <b>{{ group.label }}</b>
            <span v-if="group.date === store.today" class="plan-today">{{ t('today') }}</span>
            <span v-if="group.date && existingUnfinishedCount(group.date)" class="plan-day-existing">
              {{ t('planDayExisting', { count: existingUnfinishedCount(group.date) }) }}
            </span>
          </header>

          <article v-for="task in group.tasks" :key="task.id" class="plan-task">
            <input
              v-model="task.title"
              class="plan-title-input"
              type="text"
              maxlength="120"
              :aria-label="t('title')"
              :placeholder="t('title')"
              :disabled="submitting"
              @input="error = ''"
            />
            <textarea
              v-model="task.description"
              class="plan-desc"
              rows="2"
              :aria-label="t('description')"
              :placeholder="t('description')"
              :disabled="submitting"
            />

            <div class="plan-task-meta">
              <label class="plan-meta-field">
                <AppIcon name="calendar" :size="14" />
                <input
                  v-model="task.date"
                  class="plan-date"
                  type="date"
                  :aria-label="t('planDate')"
                  :disabled="submitting"
                  @input="error = ''"
                />
              </label>
              <label class="plan-meta-field">
                <AppIcon name="clock" :size="14" />
                <input
                  v-model="task.time"
                  class="plan-time"
                  type="time"
                  :aria-label="t('time')"
                  :disabled="submitting"
                />
              </label>
              <div class="spacer" />
              <button
                class="plan-remove"
                type="button"
                :aria-label="t('planRemove')"
                :title="t('planRemove')"
                :disabled="submitting"
                @click="removeTask(task.id)"
              >
                <AppIcon name="trash" :size="15" />
              </button>
            </div>

            <div class="plan-subs">
              <div v-for="child in task.children" :key="child.id" class="plan-sub-row">
                <span class="plan-sub-bullet" aria-hidden="true">↳</span>
                <input
                  v-model="child.title"
                  class="plan-sub-input"
                  type="text"
                  maxlength="120"
                  :aria-label="t('child')"
                  :placeholder="t('child')"
                  :disabled="submitting"
                  @input="error = ''"
                />
                <button
                  class="plan-remove plan-remove-sub"
                  type="button"
                  :aria-label="t('planRemoveSub')"
                  :title="t('planRemoveSub')"
                  :disabled="submitting"
                  @click="removeSubtask(task.id, child.id)"
                >
                  <AppIcon name="x" :size="13" />
                </button>
              </div>
              <button class="plan-add-sub" type="button" :disabled="submitting" @click="addSubtask(task.id)">
                <AppIcon name="plus" :size="13" /> {{ t('planAddSubtask') }}
              </button>
            </div>
          </article>
        </section>
      </template>

      <div v-else-if="!generating" class="plan-empty">
        <AppIcon name="calendar" :size="28" />
        <p>{{ t('planEmpty') }}</p>
      </div>
    </div>

    <footer v-if="hasDraft" class="plan-footer">
      <span class="hint plan-footer-summary">{{ t('planSummary', stats) }}</span>
      <div class="spacer" />
      <button class="plan-clear" type="button" :disabled="submitting || generating" @click="clearDraft">
        {{ t('planClearDraft') }}
      </button>
      <button class="primary plan-confirm" type="button" :disabled="submitting || generating" @click="confirmPlan">
        <AppIcon name="check" :size="15" />
        {{ submitting ? t('planSubmitting') : t('planConfirm') }}
      </button>
    </footer>
  </section>
</template>

<style scoped>
.planner {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.planner-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.plan-form-card,
.plan-day {
  background: var(--glass-bg);
  backdrop-filter: var(--glass-blur);
  border: 1px solid var(--glass-border);
  border-radius: 14px;
  padding: 12px;
}
.plan-form-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.plan-day.invalid {
  border-color: color-mix(in srgb, var(--danger) 45%, transparent);
}
.plan-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--fg-muted);
}
.plan-field textarea,
.plan-field input,
.plan-title-input,
.plan-desc,
.plan-task-meta input,
.plan-sub-input {
  width: 100%;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--card);
  color: var(--fg);
  padding: 7px 9px;
  font: inherit;
  font-size: 13px;
  outline: none;
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}
.plan-field textarea:focus,
.plan-field input:focus,
.plan-title-input:focus,
.plan-desc:focus,
.plan-task-meta input:focus,
.plan-sub-input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent);
}
.plan-field input:disabled,
.plan-field textarea:disabled,
.plan-title-input:disabled,
.plan-desc:disabled,
.plan-task-meta input:disabled,
.plan-sub-input:disabled {
  opacity: 0.6;
}
.plan-goal {
  resize: vertical;
  min-height: 66px;
  line-height: 1.5;
}
.plan-fields {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.plan-fields .plan-field {
  flex: 1 1 130px;
}
.plan-check {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: var(--fg-muted);
  cursor: pointer;
}
.plan-check input {
  width: 14px;
  height: 14px;
  min-width: 0;
  margin: 0;
  accent-color: var(--accent);
}
.plan-form-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.plan-range {
  font-size: 12px;
}
.plan-generate {
  min-height: 32px;
  padding: 0 12px;
  font-size: 12px;
}
.plan-error {
  margin: 0;
  color: var(--danger);
  font-size: 12px;
}
.plan-error-banner,
.plan-success-banner,
.plan-notice {
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid;
  font-size: 12px;
  line-height: 1.5;
}
.plan-error-banner {
  color: var(--danger);
  border-color: color-mix(in srgb, var(--danger) 35%, transparent);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
}
.plan-success-banner {
  color: var(--accent-strong);
  border-color: color-mix(in srgb, var(--accent) 35%, transparent);
  background: var(--accent-soft);
}
.plan-notice {
  color: var(--fg-muted);
  background: var(--glass-bg);
  border-color: var(--glass-border);
}
.plan-need {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--danger) 30%, transparent);
  background: color-mix(in srgb, var(--danger) 8%, transparent);
  color: var(--fg-muted);
  font-size: 12px;
}
.plan-config-btn {
  min-height: 28px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--card);
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
}
.plan-config-btn:hover {
  border-color: var(--accent);
}
.plan-draft-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
  padding: 2px 4px;
}
.plan-draft-head b {
  font-size: 13px;
}
.plan-draft-head .hint {
  font-size: 12px;
}
.plan-day-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 8px;
  font-size: 13px;
}
.plan-today {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent-strong);
  font-size: 10px;
  line-height: 1.5;
}
.plan-day-existing {
  margin-left: auto;
  color: var(--fg-dim);
  font-size: 11px;
}
.plan-task {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.plan-task:first-of-type {
  margin-top: 0;
  padding-top: 0;
  border-top: none;
}
.plan-title-input {
  font-weight: 600;
}
.plan-desc {
  resize: vertical;
  min-height: 36px;
  font-size: 12px;
  color: var(--fg-muted);
}
.plan-task-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.plan-meta-field {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--fg-dim);
}
.plan-task-meta input {
  width: auto;
  min-height: 28px;
  padding: 4px 6px;
  font-size: 12px;
}
.plan-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  min-width: 28px;
  min-height: 28px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--fg-dim);
  cursor: pointer;
}
.plan-remove:hover:not(:disabled) {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
}
.plan-subs {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-left: 4px;
}
.plan-sub-row {
  display: flex;
  align-items: center;
  gap: 4px;
}
.plan-sub-bullet {
  flex: none;
  width: 12px;
  color: var(--fg-dim);
  font-size: 12px;
}
.plan-sub-input {
  min-height: 28px;
  padding: 5px 8px;
  font-size: 12px;
}
.plan-add-sub {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 4px;
  min-height: 28px;
  padding: 4px 2px;
  border: none;
  background: transparent;
  color: var(--accent);
  font-size: 12px;
  cursor: pointer;
}
.plan-add-sub:hover:not(:disabled) {
  text-decoration: underline;
}
.plan-footer {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border-top: 1px solid var(--glass-border);
  background: var(--glass-bg);
  backdrop-filter: var(--glass-blur);
}
.plan-footer-summary {
  font-size: 12px;
}
.plan-clear {
  min-height: 30px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: transparent;
  color: var(--fg-muted);
  font-size: 12px;
  cursor: pointer;
}
.plan-clear:hover:not(:disabled) {
  border-color: var(--fg-muted);
  color: var(--fg);
}
.plan-confirm {
  min-height: 34px;
  padding: 0 12px;
  font-size: 13px;
}
.plan-generate:disabled,
.plan-confirm:disabled,
.plan-clear:disabled,
.plan-add-sub:disabled,
.plan-remove:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.plan-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 34px 16px;
  color: var(--fg-dim);
  text-align: center;
  font-size: 13px;
}
.plan-empty p {
  max-width: 320px;
  margin: 0;
  line-height: 1.6;
}
@media (max-width: 480px) {
  .plan-footer-summary {
    width: 100%;
  }
  .plan-footer .spacer {
    display: none;
  }
}
</style>
