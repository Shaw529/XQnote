import { describe, expect, it } from 'vitest'
import {
  AI_PROVIDERS,
  CUSTOM_PROVIDER,
  defaultBaseUrl,
  modelsFor,
  providerFromBaseUrl,
  providersForProtocol,
} from './aiProviders'

describe('AI 供应商预设', () => {
  it('内置常见供应商且按协议归类', () => {
    const ids = AI_PROVIDERS.map((p) => p.id)
    expect(ids).toEqual(
      expect.arrayContaining(['openai', 'deepseek', 'moonshot', 'zhipu', 'qwen', 'siliconflow', 'anthropic', 'gemini', 'ollama']),
    )
    for (const p of AI_PROVIDERS) {
      expect(p.baseUrl).toMatch(/^https?:\/\//)
      expect(['openai', 'anthropic', 'gemini', 'ollama']).toContain(p.protocol)
    }
    expect(providersForProtocol('anthropic').map((p) => p.id)).toEqual(['anthropic'])
    expect(providersForProtocol('gemini').map((p) => p.id)).toEqual(['gemini'])
    expect(providersForProtocol('ollama').map((p) => p.id)).toEqual(['ollama'])
  })

  it('根据 Base URL 反查供应商（忽略末尾斜杠，可限定协议）', () => {
    expect(providerFromBaseUrl('https://api.deepseek.com/v1')?.id).toBe('deepseek')
    expect(providerFromBaseUrl('https://api.deepseek.com/v1/')?.id).toBe('deepseek')
    expect(providerFromBaseUrl('https://api.anthropic.com', 'anthropic')?.id).toBe('anthropic')
    expect(providerFromBaseUrl('https://api.anthropic.com', 'openai')).toBeNull()
    expect(providerFromBaseUrl('https://unknown.example/v1')).toBeNull()
    expect(providerFromBaseUrl(undefined)).toBeNull()
  })

  it('返回对应推荐模型，自定义供应商无预设模型', () => {
    expect(modelsFor('deepseek')).toContain('deepseek-chat')
    expect(modelsFor('openai')).toContain('gpt-4o-mini')
    expect(modelsFor(CUSTOM_PROVIDER)).toEqual([])
    expect(modelsFor('not-exist')).toEqual([])
  })

  it('各协议都有默认 Base URL', () => {
    expect(defaultBaseUrl('openai')).toContain('api.openai.com')
    expect(defaultBaseUrl('anthropic')).toBe('https://api.anthropic.com')
    expect(defaultBaseUrl('gemini')).toContain('generativelanguage')
    expect(defaultBaseUrl('ollama')).toContain('localhost:11434')
  })
})
