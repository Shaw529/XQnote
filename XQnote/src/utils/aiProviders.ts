import type { AiProtocol } from '../types'

/** 内置常用供应商预设；模型列表以接口实时加载为准，这里的 models 仅作离线兜底 */
export interface AiProvider {
  id: string
  name: string
  protocol: AiProtocol
  baseUrl: string
  models: string[]
}

export const CUSTOM_PROVIDER = 'custom'

export const AI_PROTOCOLS: { id: AiProtocol; name: string; defaultBaseUrl: string }[] = [
  { id: 'openai', name: 'OpenAI 兼容', defaultBaseUrl: 'https://api.openai.com/v1' },
  { id: 'anthropic', name: 'Anthropic Claude', defaultBaseUrl: 'https://api.anthropic.com' },
  { id: 'gemini', name: 'Google Gemini', defaultBaseUrl: 'https://generativelanguage.googleapis.com' },
  { id: 'ollama', name: 'Ollama 本地', defaultBaseUrl: 'http://localhost:11434' },
]

export const AI_PROVIDERS: AiProvider[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'o3-mini'],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek 深度求索',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'moonshot',
    name: 'Moonshot Kimi',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'],
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4-flash', 'glm-4-air', 'glm-4-plus'],
  },
  {
    id: 'qwen',
    name: '阿里云百炼 Qwen',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-turbo', 'qwen-plus', 'qwen-max'],
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-7B-Instruct'],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: [],
  },
  {
    id: 'opencode-go',
    name: 'OpenCode Go',
    protocol: 'openai',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    models: [],
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    models: [],
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    models: [],
  },
  {
    id: 'ollama',
    name: 'Ollama 本地',
    protocol: 'ollama',
    baseUrl: 'http://localhost:11434',
    models: ['qwen2.5:7b', 'llama3.1:8b'],
  },
]

export function providersForProtocol(protocol: AiProtocol): AiProvider[] {
  return AI_PROVIDERS.filter((p) => p.protocol === protocol)
}

/** 根据已保存的 Base URL 反查预设供应商，找不到则为自定义 */
export function providerFromBaseUrl(baseUrl?: string, protocol?: AiProtocol): AiProvider | null {
  if (!baseUrl) return null
  const normalized = baseUrl.trim().replace(/\/+$/, '')
  return (
    AI_PROVIDERS.find(
      (p) =>
        (!protocol || p.protocol === protocol) &&
        p.baseUrl.replace(/\/+$/, '') === normalized,
    ) ?? null
  )
}

export function modelsFor(providerId: string): string[] {
  if (providerId === CUSTOM_PROVIDER) return []
  return AI_PROVIDERS.find((p) => p.id === providerId)?.models ?? []
}

export function defaultBaseUrl(protocol: AiProtocol): string {
  return AI_PROTOCOLS.find((p) => p.id === protocol)?.defaultBaseUrl ?? ''
}
