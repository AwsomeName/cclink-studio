import { describe, it, expect } from 'vitest'
import { parseSource, externalUrl } from './search-model'
import {
  searchSettings,
  settingRoute,
  settingTarget,
} from '../../components/settings/settings-search'
import { configuredServer, mcpCatalog } from './mcp-catalog'
import type { ExternalMcpServer } from '@shared/ipc/agent'

describe('Studio 全局搜索', () => {
  it('等待前缀后的空格，保留关键词，外部查询不解释 URL 参数', () => {
    expect(parseSource('@github')).toBeUndefined()
    expect(parseSource('@skill 代码审查')).toEqual({ source: 'skills', query: '代码审查' })
    expect(parseSource('@s unknown')).toBeUndefined()
    expect(externalUrl('local', 'test')).toBeUndefined()
    expect(externalUrl('google', '  ')).toBeUndefined()
    for (const source of ['google', 'github', 'arxiv'] as const) {
      const query = 'a &repo=/#? 中文'
      const url = new URL(externalUrl(source, query)!)
      expect(url.searchParams.get(source === 'arxiv' ? 'query' : 'q')).toBe(query)
      expect(url.searchParams.has('repo')).toBe(false)
    }
  })
  it('中文与键名指向同一设置，服务商或分区定位可往返', () => {
    for (const [label, key] of [
      ['字体大小', 'editorFontSize'],
      ['搜索引擎', 'browserSearchEngine'],
      ['自动保存', 'markdownAutoSave'],
      ['外部 MCP', 'externalMcp'],
    ]) {
      expect(searchSettings(label)[0].key).toBe(key)
      expect(searchSettings(key)[0]).toEqual(searchSettings(label)[0])
    }
    for (const query of ['', 'github', '模型', '时区'])
      for (const item of searchSettings(query)) expect(settingTarget(settingRoute(item))).toBe(item)
  })
  it('按服务来源识别 MCP，忽略同名的其他配置', () => {
    const entry = mcpCatalog.find((row) => row.id === 'github')!
    const fake = {
      name: 'github',
      transport: 'http',
      url: 'https://example.com/',
    } as ExternalMcpServer
    const actual = { ...fake, name: 'other', url: entry.url }
    expect(configuredServer(entry, [fake, actual])).toBe(actual)
  })
})
