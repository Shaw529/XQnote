import { beforeEach, describe, expect, it } from 'vitest'
import { aiChatStream, aiListModels, dataDir, deleteTodo, loadAll, saveSettings, saveTodo, testAiConnection } from './api'
import { defaultSettings, makeTodo } from './types'

describe('浏览器预览降级（无 Tauri IPC）', () => {
  beforeEach(() => localStorage.clear())

  it('设置保存后可从本地存储读回，不再抛出 invoke 错误', async () => {
    const settings = { ...defaultSettings(), theme: 'dark' as const, language: 'en' as const }
    await saveSettings(settings)
    const data = await loadAll()
    expect(data.settings.theme).toBe('dark')
    expect(data.settings.language).toBe('en')
    expect(await dataDir()).toContain('浏览器预览')
  })

  it('预览环境的 AI 连通性测试给出明确提示而非 invoke 崩溃', async () => {
    await expect(testAiConnection('openai', 'https://api.deepseek.com/v1', 'sk-test', 'deepseek-chat', 's1'))
      .rejects.toThrow('浏览器预览模式不支持连通性测试')
  })

  it('预览环境的模型加载给出明确提示而非 invoke 崩溃', async () => {
    await expect(aiListModels('openai', 'https://api.example.com/v1', 'sk-test', 's1'))
      .rejects.toThrow('浏览器预览模式不支持加载模型')
  })

  it('预览环境的 AI 对话给出明确提示而非 invoke 崩溃', async () => {
    await expect(aiChatStream('openai', [], 'https://api.example.com/v1', 'sk-test', 'gpt-4o-mini', 's1', () => {}))
      .rejects.toThrow('浏览器预览模式不支持 AI 对话')
  })

  it('待办在预览环境可新增并删除', async () => {
    const todo = makeTodo({ title: '预览待办', date: '2026-11-30' })
    await saveTodo(todo)
    expect((await loadAll()).todos).toHaveLength(1)

    const child = makeTodo({ title: '子项', parentId: todo.id })
    await saveTodo(child)
    await deleteTodo(todo.id, todo.date)
    const data = await loadAll()
    expect(data.todos.map((t) => t.title)).toEqual([])
  })
})
