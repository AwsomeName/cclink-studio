import { describe, it, expect } from 'vitest'
import { parseSource, externalUrl } from './search-model'
import {
  searchSettings,
  settingRoute,
  settingTarget,
} from '../../components/settings/settings-search'
import { configuredServer, curated, presetRoute, resolvePreset, personalEntry } from './mcp-catalog'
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
    const entry = curated.find((row) => row.id === 'github')!
    const fake = {
      name: 'github',
      transport: 'http',
      url: 'https://example.com/',
    } as ExternalMcpServer
    const actual = { ...fake, name: 'other', url: entry.options[0].url }
    expect(configuredServer(entry, [fake, actual])).toBe(actual)
  })

  it('每次只预填所选传输，用户自己的副本按 serverId 管理', () => {
    const item = curated.find((i) => i.id === 'context7')!
    const remote = presetRoute(item, item.options[0])
    const local = presetRoute(item, item.options[1])
    expect(resolvePreset(remote.slice(4))).toBeUndefined()
    expect(resolvePreset(local.slice(4))).toMatchObject({
      suggestedName: 'context7',
      options: [{ command: 'npx' }],
    })
    const server: ExternalMcpServer = {
      name: 'docs',
      serverId: 'a',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@upstash/context7-mcp@1.0.0'],
      enabled: false,
      credentialConfigured: false,
      credentialMissing: false,
      envKeys: [],
      headerNames: [],
    }
    const copy = { ...server, serverId: 'b', name: 'copy' }
    expect(configuredServer(item, [server])).toBe(server)
    expect(configuredServer(personalEntry(copy), [server, copy])).toBe(copy)
    expect(
      configuredServer(item, [{ ...server, args: ['@upstash/context7-mcp-other'] }]),
    ).toBeUndefined()
  })
  it('精选条目都有可核对的地址或固定版本号，OAuth 与归档项不提供直接安装', () => {
    expect(new Set(curated.map((item) => item.id)).size).toBe(curated.length)
    for (const item of curated) {
      for (const option of item.options) {
        if (option.transport === 'stdio') expect(option.args?.at(-1)).toMatch(/(?:@|==)\d+\.\d+/)
        else expect(option.url).toMatch(/^https:\/\//)
      }
    }
    expect(curated.find((i) => i.id === 'sqlite')?.archived).toBe(true)
    expect(curated.find((i) => i.id === 'notion')?.options[0].blocked).toContain('OAuth')
  })
})
