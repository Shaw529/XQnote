/** AI 周报默认提示词模板，用户可在设置中修改 */
export const DEFAULT_WEEKLY_PROMPT = `请根据以下本周已完成待办，用中文生成一份简洁的周报总结，包含完成事项、收获与下周建议：

{items}

时间范围：{from} ~ {to}`

export const PROMPT_VARIABLES = ['{items}', '{from}', '{to}'] as const

export interface WeeklyPromptContext {
  items: string
  from: string
  to: string
}

/** 用上下文替换模板变量；空模板回退到默认值 */
export function buildWeeklyPrompt(template: string | undefined, ctx: WeeklyPromptContext): string {
  let result = template?.trim() ? template : DEFAULT_WEEKLY_PROMPT
  for (const key of PROMPT_VARIABLES) {
    const value = key === '{items}' ? ctx.items : key === '{from}' ? ctx.from : ctx.to
    result = result.split(key).join(value)
  }
  return result
}
