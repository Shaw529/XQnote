/** 计时展示纯函数：主窗口卡片、弹层与计时浮窗共用 */

/** 秒数 -> mm:ss；超过 1 小时或 alwaysHours 时显示 h:mm:ss / hh:mm:ss */
export function formatClock(totalSecs: number, alwaysHours = false): string {
  const s = Math.max(0, Math.floor(Number.isFinite(totalSecs) ? totalSecs : 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(sec).padStart(2, '0')
  if (h > 0 || alwaysHours) return `${String(h).padStart(2, '0')}:${mm}:${ss}`
  return `${mm}:${ss}`
}

/** 剩余比例（0..1）：圆环与进度条按“剩余时间”收缩 */
export function timerRemainingRatio(remainingSecs: number, totalSecs: number): number {
  if (!Number.isFinite(remainingSecs) || !Number.isFinite(totalSecs) || totalSecs <= 0) return 0
  return Math.min(1, Math.max(0, remainingSecs / totalSecs))
}

/** 重复策略展示名 */
export function repeatLabelKey(repeat: string): string {
  switch (repeat) {
    case 'daily':
      return 'repeatDaily'
    case 'weekly':
      return 'repeatWeekly'
    case 'monthly':
      return 'repeatMonthly'
    default:
      return 'repeatNone'
  }
}
