import type { ExternalMcpServer } from '@shared/ipc/agent'

export interface McpEntry {
  id: string
  label: string
  repo: string
  description: string
  access: string
  url?: string
  command?: string
  args?: string[]
  archived?: boolean
}

export const mcpCatalog: McpEntry[] = [
  {
    id: 'github',
    label: 'GitHub',
    repo: 'github/github-mcp-server',
    description: '搜索代码，查看仓库、议题与拉取请求。',
    access: '远程服务，需要 GitHub 授权。建议使用只读权限，写权限可修改仓库。',
    url: 'https://api.githubcopilot.com/mcp/',
  },
  {
    id: 'playwright',
    label: 'Playwright',
    repo: 'microsoft/playwright-mcp',
    description: '浏览器自动化、网页快照与测试。',
    access: '启动本地浏览器，可读取网页和操作已登录页面。运行前请核对包版本。',
    command: 'npx',
    args: ['@playwright/mcp@latest'],
  },
  {
    id: 'filesystem',
    label: 'Filesystem',
    repo: 'modelcontextprotocol/servers/tree/main/src/filesystem',
    description: '在指定目录中搜索、读取和写入文件。',
    access: '需自行在参数末尾添加允许读写的目录，每行一个。',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem'],
  },
  {
    id: 'context7',
    label: 'Context7',
    repo: 'upstash/context7',
    description: '查询开源库的文档与代码示例。',
    access: '查询会发送到远程文档服务，请勿包含敏感信息。',
    url: 'https://mcp.context7.com/mcp',
  },
  {
    id: 'git',
    label: 'Git',
    repo: 'modelcontextprotocol/servers/tree/main/src/git',
    description: '查看本地仓库历史、差异和提交。',
    access: '可改变 Git 工作区和提交记录。请先核对仓库范围。',
    command: 'uvx',
    args: ['mcp-server-git'],
  },
  {
    id: 'sqlite',
    label: 'SQLite',
    repo: 'modelcontextprotocol/servers-archived/tree/main/src/sqlite',
    description: '查询本地数据库。参考实现已归档。',
    access: '可能读写数据库。仅供查看源码。',
    archived: true,
    command: 'uvx',
    args: ['mcp-server-sqlite'],
  },
]

export function configuredServer(entry: McpEntry, servers: ExternalMcpServer[]) {
  return servers.find((server) => {
    if (entry.url)
      return (
        server.transport === 'http' &&
        server.url?.replace(/\/$/, '') === entry.url.replace(/\/$/, '')
      )
    if (server.transport !== 'stdio' || server.command !== entry.command) return false
    const packageName = entry.args?.find((arg) => !arg.startsWith('-'))?.replace(/@latest$/, '')
    const args = server.args ?? []
    const spec = args[args[0] === '-y' ? 1 : 0]
    return !!packageName && (spec === packageName || spec?.startsWith(packageName + '@'))
  })
}
