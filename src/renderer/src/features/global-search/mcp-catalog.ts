import type { ExternalMcpServer } from '@shared/ipc/agent'
import type { McpCategory, McpListing, McpTemplate } from '@shared/mcp-directory'

function local(spec: string, required?: string[], python = false): McpTemplate {
  return {
    transport: 'stdio',
    command: python ? 'uvx' : 'npx',
    args: python ? [spec] : ['-y', spec],
    fields: required,
    required,
  }
}
function http(url: string, required?: string[]): McpTemplate {
  return { transport: 'http', url, fields: required, required }
}
function pick(
  id: string,
  label: string,
  category: McpCategory,
  repo: string,
  description: string,
  options: McpTemplate[],
  license?: string,
  access?: string,
): McpListing {
  return { id, label, category, repo, description, source: 'curated', options, license, access }
}
const reference = 'modelcontextprotocol/servers'
const oauth = '需 OAuth 登录，当前暂不支持'
const py = (spec: string) => local(spec, undefined, true)
export const curated: McpListing[] = [
  pick(
    'playwright',
    'Playwright',
    '浏览器',
    'microsoft/playwright-mcp',
    '浏览器自动化、网页快照、元素操作与端到端验证。',
    [local('@playwright/mcp@0.0.88')],
    'Apache-2.0',
    '可读取和操作浏览器页面，请核对登录状态。',
  ),
  pick(
    'context7',
    'Context7',
    '文档',
    'upstash/context7',
    '查询开源库最新版本的官方文档与代码示例。',
    [
      { ...http('https://mcp.context7.com/mcp'), fields: ['Authorization'] },
      { ...local('@upstash/context7-mcp@4.9.19'), fields: ['CONTEXT7_API_KEY'] },
    ],
    'MIT',
    '查询会发送到远程文档服务，请勿包含敏感信息。',
  ),
  pick(
    'github',
    'GitHub',
    '开发',
    'github/github-mcp-server',
    '搜索代码，查看仓库、议题、拉取请求与提交记录。',
    [http('https://api.githubcopilot.com/mcp/', ['Authorization'])],
    'MIT',
    '使用 GitHub 个人访问令牌。建议只授予目标仓库的只读权限。',
  ),
  pick(
    'filesystem',
    'Filesystem',
    '开发',
    reference,
    '在明确授权的本地目录中搜索、读取、比较与写入文件。',
    [{ ...local('@modelcontextprotocol/server-filesystem@2.5.0'), needsPath: true }],
    undefined,
    '在参数末尾追加允许读写的目录绝对路径，每行一个。',
  ),
  pick(
    'amap-maps',
    '高德地图 MCP',
    '国内服务',
    '',
    '国内地址解析、周边 POI 检索、路线规划与城市天气。',
    [local('@amap/amap-maps-mcp-server@0.0.8', ['AMAP_MAPS_API_KEY'])],
    undefined,
    '位置和查询内容将发送给高德地图。需申请 Web 服务密钥。',
  ),
  pick(
    'fetch',
    'Fetch 网页抓取',
    '浏览器',
    reference,
    '抓取公开网页并转换为 Markdown，适合文档摘录与调研。',
    [py('mcp-server-fetch==2026.12.18')],
    'MIT',
    '可从本机网络访问 URL，请核对目标地址。',
  ),
  pick(
    'postgres',
    'DBHub · PostgreSQL / MySQL',
    '数据',
    'bytebase/dbhub',
    '连接 PostgreSQL、MySQL 和 SQLite，查看表结构与执行 SQL。',
    [local('@bytebase/dbhub@2.4.0', ['DSN'])],
    'MIT',
    '请为数据库单独配置只读账号。连接串填入 DSN。',
  ),
  pick('notion', 'Notion', '文档', '', '搜索与读写 Notion 工作区页面、知识库与数据库。', [
    { ...http('https://mcp.notion.com/mcp'), blocked: oauth },
  ]),
  pick(
    'git',
    'Git 本地仓库',
    '开发',
    reference,
    '查看 Git 历史、分支状态、文件差异与暂存区变更。',
    [py('mcp-server-git==2026.12.18')],
    'MIT',
    '可改变本地仓库和提交记录，请先核对范围。',
  ),
  pick(
    'microsoft-learn',
    'Microsoft Learn',
    '文档',
    'MicrosoftDocs/mcp',
    '查找微软官方文档和代码示例，无需密钥。',
    [http('https://learn.microsoft.com/api/mcp')],
    undefined,
    '搜索词发送至 Microsoft Learn。',
  ),
  pick(
    'chrome',
    'Chrome DevTools',
    '浏览器',
    'ChromeDevTools/chrome-devtools-mcp',
    '调试网页、查看网络请求、分析页面性能。',
    [local('chrome-devtools-mcp@1.17.0')],
    'BSD-3-Clause',
  ),
  pick(
    'sequential-thinking',
    'Sequential Thinking',
    '开发',
    reference,
    '分步组织、修订和检查复杂任务。',
    [local('@modelcontextprotocol/server-sequential-thinking@2.2.2')],
  ),
  pick('memory', 'Memory', '数据', reference, '在本地知识图谱中保存实体和关系。', [
    local('@modelcontextprotocol/server-memory@2.2.4'),
  ]),
  pick(
    'time',
    'Time',
    '其他',
    reference,
    '查询时间并在不同时区之间转换。',
    [py('mcp-server-time==2026.12.18')],
    'MIT',
  ),
  pick(
    'brave-search',
    'Brave Search',
    '浏览器',
    'brave/brave-search-mcp-server',
    '搜索网页、新闻、图片与视频。',
    [local('@brave/brave-search-mcp-server@2.2.0', ['BRAVE_API_KEY'])],
    'MIT',
  ),
  pick(
    'mongodb',
    'MongoDB',
    '数据',
    'mongodb-js/mongodb-mcp-server',
    '检查集合、执行查询和聚合。',
    [local('mongodb-mcp-server@3.6.0', ['MDB_MCP_CONNECTION_STRING'])],
    'Apache-2.0',
    '请使用只读连接串，避免对生产集合进行写操作。',
  ),
  pick(
    'supabase',
    'Supabase',
    '数据',
    'supabase/mcp',
    '查看项目、表结构、日志和数据库迁移。',
    [local('@supabase/mcp-server-supabase@0.23.0', ['SUPABASE_ACCESS_TOKEN'])],
    'Apache-2.0',
  ),
  pick(
    'firecrawl',
    'Firecrawl',
    '浏览器',
    'firecrawl/firecrawl-mcp-server',
    '抓取网页、批量提取结构化数据并生成站点地图。',
    [local('firecrawl-mcp@3.47.0', ['FIRECRAWL_API_KEY'])],
    'MIT',
  ),
  pick(
    'tavily',
    'Tavily',
    '浏览器',
    'tavily-ai/tavily-mcp',
    '联网搜索和提取网页正文。',
    [local('tavily-mcp@0.2.22', ['TAVILY_API_KEY'])],
    'MIT',
  ),
  pick(
    'chart',
    'AntV Chart',
    '国内服务',
    'antvis/mcp-server-chart',
    '将数据转换为统计图表。',
    [local('@antv/mcp-server-chart@0.9.10')],
    'MIT',
    '图表数据可能发送至远程渲染服务。',
  ),
  pick(
    'edgeone-pages',
    'EdgeOne Pages',
    '国内服务',
    'TencentEdgeOne/edgeone-pages-mcp',
    '部署静态 HTML 页面并生成公开链接。',
    [local('edgeone-pages-mcp@0.0.16')],
    'MIT',
    '会上传和公开页面内容，发布前请确认。',
  ),
  pick(
    'postman',
    'Postman',
    '开发',
    'postmanlabs/postman-mcp-server',
    '管理 API 集合、工作区和环境。',
    [local('@postman/postman-mcp-server@2.15.0', ['POSTMAN_API_KEY'])],
    'Apache-2.0',
  ),
  pick(
    'stripe',
    'Stripe',
    '开发',
    'stripe/ai',
    '查询客户、商品和支付记录。',
    [local('@stripe/mcp@0.3.4', ['STRIPE_SECRET_KEY'])],
    'MIT',
    '建议使用受限的测试密钥。',
  ),
  pick(
    'markitdown',
    'MarkItDown',
    '文档',
    'microsoft/markitdown',
    '将 Office 文档、PDF 等转换为 Markdown。',
    [py('markitdown-mcp==0.0.1a9')],
    'MIT',
  ),
  pick('deepwiki', 'DeepWiki', '文档', '', '查询公开 GitHub 仓库的知识库与技术文档。', [
    http('https://mcp.deepwiki.com/mcp'),
  ]),
  pick('linear', 'Linear', '开发', '', '检索任务、项目与进度。', [
    { ...http('https://mcp.linear.app/mcp'), blocked: oauth },
  ]),
  pick('figma-mcp', 'Figma', '开发', '', '获取设计稿上下文与组件信息。', [
    { ...http('https://mcp.figma.com/mcp'), blocked: oauth },
  ]),
  pick(
    'qdrant',
    'Qdrant',
    '数据',
    'qdrant/mcp-server-qdrant',
    '保存向量并执行语义检索。',
    [
      {
        ...py('mcp-server-qdrant==0.9.0'),
        fields: ['QDRANT_URL', 'QDRANT_API_KEY', 'COLLECTION_NAME'],
        required: ['QDRANT_URL', 'COLLECTION_NAME'],
      },
    ],
    'Apache-2.0',
  ),
  pick('everything', 'Everything', '开发', reference, '用于测试 MCP 工具、资源与提示词。', [
    local('@modelcontextprotocol/server-everything@2.5.0'),
  ]),
  {
    ...pick(
      'sqlite',
      'SQLite',
      '数据',
      'modelcontextprotocol/servers-archived',
      '本地数据库参考实现，仅供查看源码。',
      [py('mcp-server-sqlite==2025.4.25')],
    ),
    archived: true,
  },
]

function packageName(args?: string[]) {
  const spec = args?.[args[0] === '-y' ? 1 : 0]
  return spec?.replace(/(?:@|==)[^/]+$/, '')
}
export function sameConnection(a: McpTemplate, b: McpTemplate) {
  if (a.transport !== b.transport) return false
  if (a.transport !== 'stdio')
    return !!a.url && a.url.replace(/\/$/, '') === b.url?.replace(/\/$/, '')
  return (
    !!a.command &&
    b.command === a.command &&
    !!packageName(a.args) &&
    packageName(a.args) === packageName(b.args)
  )
}
export function configuredServer(entry: McpListing, servers: ExternalMcpServer[]) {
  return servers.find((s) =>
    entry.serverId
      ? s.serverId === entry.serverId
      : entry.options.some((option) => sameConnection(option, s)),
  )
}
export function personalEntry(s: ExternalMcpServer): McpListing {
  const known = curated.find((entry) => configuredServer(entry, [s]))
  return {
    ...(known ?? { category: '其他', repo: '' }),
    source: 'configured',
    id: 'configured-' + s.serverId,
    serverId: s.serverId,
    label: s.name,
    description: known?.description ?? '自定义配置 · ' + (s.command || s.url || s.transport),
    options: [
      {
        transport: s.transport,
        command: s.command,
        args: s.args,
        url: s.url,
        fields: [...s.envKeys, ...s.headerNames],
      },
    ],
  }
}

// Settings routes contain only a short opaque key. Keep at most one transient
// selection, never credentials or a second copy of persisted server state.
type Preset = McpListing & { suggestedName?: string }
let selection: Preset | undefined
export function resolvePreset(id: string) {
  return selection?.id === id ? selection : (curated.find((i) => i.id === id) as Preset | undefined)
}
let serial = 0
export function presetRoute(entry: McpListing, option: McpTemplate, existing?: ExternalMcpServer) {
  const id = 'draft-' + ++serial
  const suggestedName = entry.id
    .split('/')
    .pop()!
    .replace(/[^a-z0-9_-]+/gi, '-')
    .slice(0, 48)
  const reserved = ['__proto__', 'prototype', 'constructor'].includes(suggestedName)
  selection = {
    ...entry,
    id,
    suggestedName: reserved ? 'mcp-' + suggestedName : suggestedName,
    serverId: existing?.serverId,
    options: [option],
  }
  return 'mcp:' + id
}
