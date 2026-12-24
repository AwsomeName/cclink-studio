import { describe, it, expect } from 'vitest'
import {
  parsePrefix,
  prefixCandidates,
  resultOrder,
  siteIds,
  siteUrl,
  sourceCategories,
  sourceIds,
} from './search-model'
import {
  searchSettings,
  settingRoute,
  settingTarget,
} from '../../components/settings/settings-search'
import { configuredServer, curated, presetRoute, resolvePreset, personalEntry } from './mcp-catalog'
import type { ExternalMcpServer } from '@shared/ipc/agent'

describe('Studio 全局搜索', () => {
  it('等待前缀后的空格，保留关键词，外部查询不解释 URL 参数', () => {
    expect(parsePrefix('@github')).toBeUndefined()
    expect(parsePrefix('@skill 代码审查')).toEqual({ source: 'skills', query: '代码审查' })
    expect(parsePrefix('@chiphub 带隙')).toEqual({ site: 'chiphub', query: '带隙' })
    expect(parsePrefix('@s unknown')).toBeUndefined()
    expect(siteUrl('google', '  ')).toBeUndefined()
    const parameters = { google: 'q', oshw: 'wd', snapeda: 'q', chiphub: 'file' }
    for (const site of siteIds) {
      const query = 'a &repo=/#? 中文'
      const url = new URL(siteUrl(site, query)!)
      expect(url.searchParams.get(parameters[site])).toBe(query)
      expect(url.searchParams.has('repo')).toBe(false)
      if (site === 'snapeda') expect(url.searchParams.get('search-type')).toBe('parts')
    }
  })
  it('只有未写完的前缀才显示候选', () => {
    expect(prefixCandidates('@g')).toEqual({ sites: ['google'], sources: ['github'] })
    // 别名未加空格就回车时应进入候选，不能当作关键词外发。
    expect(prefixCandidates('@snapmagic')).toEqual({ sites: ['snapeda'], sources: [] })
    expect(prefixCandidates('@files')).toEqual({ sites: [], sources: ['local'] })
    for (const value of ['ESP32', '@scope/package', '@google 芯片'])
      expect(prefixCandidates(value)).toEqual({ sites: [], sources: [] })
  })
  it('菜单与结果顺序覆盖全部来源', () => {
    const all = [...sourceIds].sort()
    expect([...resultOrder].sort()).toEqual(all)
    expect(sourceCategories.flatMap((item) => item.items).sort()).toEqual(all)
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
