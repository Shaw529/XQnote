/** 内置常用 OpenAI 兼容模型供应商预设 */
export interface AiProvider {
  id: string
  name: string
  baseUrl: string
  models: string[]
}

export const CUSTOM_PROVIDER = 'custom'

export const AI_PROVIDERS: AiProvider[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'o3-mini'],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek 深度求索',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'moonshot',
    name: 'Moonshot Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k'],
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4-flash', 'glm-4-air', 'glm-4-plus'],
  },
  {
    id: 'qwen',
    name: '阿里云百炼 Qwen',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-turbo', 'qwen-plus', 'qwen-max'],
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-7B-Instruct'],
  },
  {
    id: 'ollama',
    name: 'Ollama 本地',
    baseUrl: 'http://localhost:11434/v1',
    models: ['qwen2.5:7b', 'llama3.1:8b'],
  },
]

/** 根据已保存的 Base URL 反查预设供应商，找不到则为自定义 */
export function providerFromBaseUrl(baseUrl?: string): AiProvider | null {
  if (!baseUrl) return null
  const normalized = baseUrl.trim().replace(/\/+$/, '')
  return AI_PROVIDERS.find((p) => p.baseUrl.replace(/\/+$/, '') === normalized) ?? null
}

export function modelsFor(providerId: string): string[] {
  if (providerId === CUSTOM_PROVIDER) return []
  return AI_PROVIDERS.find((p) => p.id === providerId)?.models ?? []
}
