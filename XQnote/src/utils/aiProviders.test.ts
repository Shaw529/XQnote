import { describe, expect, it } from 'vitest'
import { AI_PROVIDERS, CUSTOM_PROVIDER, modelsFor, providerFromBaseUrl } from './aiProviders'

describe('AI 供应商预设', () => {
  it('内置常见 OpenAI 兼容供应商', () => {
    const ids = AI_PROVIDERS.map((p) => p.id)
    expect(ids).toEqual(expect.arrayContaining(['openai', 'deepseek', 'moonshot', 'zhipu', 'qwen', 'siliconflow', 'ollama']))
    for (const p of AI_PROVIDERS) {
      expect(p.baseUrl).toMatch(/^https?:\/\//)
      expect(p.models.length).toBeGreaterThan(0)
    }
  })

  it('根据 Base URL 反查供应商（忽略末尾斜杠）', () => {
    expect(providerFromBaseUrl('https://api.deepseek.com/v1')?.id).toBe('deepseek')
    expect(providerFromBaseUrl('https://api.deepseek.com/v1/')?.id).toBe('deepseek')
    expect(providerFromBaseUrl('https://unknown.example/v1')).toBeNull()
    expect(providerFromBaseUrl(undefined)).toBeNull()
  })

  it('返回对应推荐模型，自定义供应商无预设模型', () => {
    expect(modelsFor('deepseek')).toContain('deepseek-chat')
    expect(modelsFor('openai')).toContain('gpt-4o-mini')
    expect(modelsFor(CUSTOM_PROVIDER)).toEqual([])
    expect(modelsFor('not-exist')).toEqual([])
  })
})
