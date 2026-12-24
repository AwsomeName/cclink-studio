import { useEffect, useRef, useState } from 'react'
import {
  categories,
  type McpListing,
  type McpTemplate,
  type McpCategory,
  type DirectoryPage,
} from '@shared/mcp-directory'
import type { ExternalMcpServer } from '@shared/ipc/agent'
import { isStandardProject, useWorkspaceStore } from '../../stores/workspace-store'
import {
  configuredServer,
  curated,
  personalEntry,
  presetRoute,
  sameConnection,
} from './mcp-catalog'
import { skillCatalog } from '@shared/skills/catalog'
import { uniqueServers, useOnlineDirectory } from './online-directory'
import { runSource } from './online-search'
import { matches, type DirectorySource } from './search-model'
import {
  patchFilter,
  updateSearch,
  useScene,
  type DirectoryProvider,
  type MarketFilter,
  type MarketView,
} from './search-store'
import { marketIcons } from './mcp-icons'
import './mcp-market.css'

const views: MarketView[] = ['精选', '全部', '已添加']
const empty: DirectoryPage = { total: 0, items: [] }
const unfiltered: MarketFilter = {}
function applies(entry: McpListing, query: string, category?: McpCategory, oss?: boolean) {
  return (
    (!category || category === entry.category) &&
    (!oss || !!entry.license) &&
    matches(
      query,
      entry.label,
      entry.id,
      entry.repo,
      entry.category,
      entry.description,
      ...entry.options.flatMap((o) => o.args ?? []),
    )
  )
}
function missing(o: McpTemplate, runners?: string[]) {
  return o.command && ['npx', 'uvx'].includes(o.command) && runners && !runners.includes(o.command)
    ? '缺依赖 ' + o.command
    : ''
}
function serverState(s: ExternalMcpServer) {
  return s.credentialMissing ? '凭证缺失' : s.enabled ? '本项目已启用' : '已配置 · 本项目关闭'
}
export function marketBadge(entry: McpListing, servers?: ExternalMcpServer[], runners?: string[]) {
  const server = servers && configuredServer(entry, servers)
  if (server) return serverState(server)
  if (entry.archived) return '已归档'
  if (!entry.options.length) return '手动配置'
  if (entry.options.every((o) => !!o.blocked))
    return entry.options[0].blocked?.includes('OAuth') ? 'OAuth 暂不可接' : '手动配置'
  if (entry.options.every((o) => o.blocked || missing(o, runners)))
    return missing(entry.options.find((o) => !o.blocked)!, runners)
  return servers ? '未配置' : '状态未知'
}

export function useMarket(
  source: DirectorySource,
  enabled: boolean,
  /** 仅选中这一来源时显示完整筛选栏。 */
  full: boolean,
  q: string,
  servers: ExternalMcpServer[] | undefined,
  installed: (id: string) => boolean,
) {
  const active = enabled && source === 'mcp'
  const isSkills = source === 'skills'
  const online = useOnlineDirectory(source, q)
  const saved = useScene().filters[source]
  // 筛选栏隐藏时不应用筛选，但保留选择，回到单来源后恢复。
  const { view: picked, oss = false, category } = (enabled && full && saved) || unfiltered
  const view: MarketView = picked ?? (online.searched || online.loading ? '全部' : '精选')
  const setView = (value: MarketView) => patchFilter(source, { view: value })
  const setOss = (value: boolean) => patchFilter(source, { oss: value })
  const setCategory = (value?: McpCategory) => patchFilter(source, { category: value })
  const [page, setPage] = useState(empty)
  const [revision, setRevision] = useState(0)
  const [updating, setUpdating] = useState(false)
  const [warning, setWarning] = useState('')
  const [loading, setLoading] = useState(false)
  const [paging, setPaging] = useState(false)
  const request = useRef(0)

  async function refresh() {
    setUpdating(true)
    try {
      const result = await window.cclinkStudio.agent.mcpDirectory({ kind: 'refresh' })
      setWarning(result.warning ?? '')
      if (result.updated) setRevision((n) => n + 1)
    } catch {
      setWarning('无法更新，使用本地目录')
    } finally {
      setUpdating(false)
    }
  }
  useEffect(() => {
    if (!active) return
    const n = ++request.current
    setPage((prev) => ({ ...empty, runners: prev.runners, updated: prev.updated }))
    setLoading(true)
    setPaging(false)
    const id = setTimeout(() => {
      window.cclinkStudio.agent
        .mcpDirectory({ kind: 'local', query: q, category, offset: 0 })
        .then(
          (p) => {
            if (n === request.current) setPage(p)
          },
          () => {
            if (n === request.current) setWarning('本地索引当前不可用')
          },
        )
        .finally(() => {
          if (n === request.current) setLoading(false)
        })
    }, 90)
    return () => {
      clearTimeout(id)
      request.current++
    }
  }, [active, q, category, revision])
  async function more() {
    const n = request.current
    setPaging(true)
    try {
      const next = await window.cclinkStudio.agent.mcpDirectory({
        kind: 'local',
        query: q,
        category,
        offset: page.items.length,
      })
      if (n === request.current) setPage({ ...next, items: [...page.items, ...next.items] })
    } catch {
      if (n === request.current) setWarning('加载失败，请重试')
    } finally {
      if (n === request.current) setPaging(false)
    }
  }
  function search(kind?: DirectoryProvider) {
    if (!q || online.loading) return
    void runSource(source, kind)
  }
  const bundled =
    enabled && isSkills
      ? skillCatalog.filter((item) =>
          matches(q, item.label, item.skillId, item.description, item.tools, 'CCLink Studio'),
        )
      : []
  const installedSkills = bundled.filter((item) => installed(item.skillId))
  const community = oss ? [] : online.skills
  const picks = active ? curated.filter((i) => applies(i, q, category, oss)) : []
  const added = active
    ? (servers ?? []).map(personalEntry).filter((i) => applies(i, q, category, oss))
    : []
  const onlineRows = online.servers.filter((i) => applies(i, '', category, oss))
  const localRows = oss ? [] : page.items
  // A live registry entry can have additional transports or a newer version.
  // Keep the curated preset intact in 精选 but show the live record in 全部.
  const distinctPicks = picks.filter(
    (pick) =>
      !onlineRows.some(
        (row) =>
          row.repo &&
          row.repo === pick.repo &&
          pick.options.some((a) => row.options.some((b) => sameConnection(a, b))),
      ),
  )
  const snapshotRows = localRows.filter(
    (i) => !picks.some((p) => p.options.some((a) => i.options.some((b) => sameConnection(a, b)))),
  )
  const all = uniqueServers(onlineRows, distinctPicks, snapshotRows)
  const counts = isSkills
    ? {
        精选: bundled.length,
        全部: bundled.length + community.length,
        已添加: installedSkills.length,
      }
    : {
        精选: picks.length,
        全部: all.length + (oss ? 0 : page.total - page.items.length),
        已添加: added.length,
      }
  return {
    isSkills,
    active,
    online,
    search,
    refresh,
    updating,
    bundled: view === '已添加' ? installedSkills : bundled,
    community: view === '全部' ? community : [],
    entries: view === '精选' ? picks : view === '已添加' ? added : all,
    counts,
    view,
    setView,
    oss,
    setOss,
    category,
    setCategory,
    loading,
    paging,
    more,
    runners: page.runners,
    hasMore: active && view === '全部' && !oss && page.total > page.items.length,
    snapshot: updating
      ? '正在检查目录更新…'
      : warning ||
        (page.updated
          ? '本地目录 · ' + page.updated.slice(0, 10)
          : online.searched
            ? ''
            : '内置精选'),
  }
}

export type Market = ReturnType<typeof useMarket>
export function MarketBar({
  market: m,
  focus,
  manage,
  context,
}: {
  context: string
  market: Market
  focus: () => void
  manage: () => void
}) {
  const change = () => {
    updateSearch({ index: 0 })
    focus()
  }
  return (
    <>
      <div className="mm-tools">
        <div className="mm-row">
          <div className="mm-tabs">
            {views.map((v) => (
              <button
                key={v}
                aria-pressed={m.view === v}
                onClick={() => {
                  m.setView(v)
                  change()
                }}
              >
                {m.isSkills && v === '已添加' ? '已安装' : v}{' '}
                <small>{m.counts[v].toLocaleString()}</small>
              </button>
            ))}
          </div>
          <label title="仅显示已知开源许可证的条目">
            <input
              type="checkbox"
              checked={m.oss}
              onChange={(e) => {
                m.setOss(e.target.checked)
                change()
              }}
            />
            仅开源
          </label>
          <span role="status" className={m.online.failed ? 'mm-warning' : undefined}>
            {m.online.status}
          </span>
          {m.online.failed && (
            <button
              className="gs-link"
              disabled={m.online.loading}
              onClick={() => {
                m.search()
                focus()
              }}
            >
              重试
            </button>
          )}
        </div>
        {m.active && (
          <div className="mm-row">
            {(['全部分类', ...categories] as const).map((c) => (
              <button
                key={c}
                aria-pressed={(m.category ?? '全部分类') === c}
                onClick={() => {
                  m.setCategory(c === '全部分类' ? undefined : c)
                  change()
                }}
              >
                {c}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="gs-heading mm-heading">
        {m.isSkills && <span>{context}</span>}
        <span>共 {m.counts[m.view].toLocaleString()} 项</span>
        {m.view === '精选' && m.counts['全部'] > m.counts['精选'] && (
          <button
            className="gs-link"
            onClick={() => {
              m.setView('全部')
              change()
            }}
          >
            查看全部结果
          </button>
        )}
        {m.view === '全部' &&
          m.oss &&
          (m.online.skills.length > 0 || m.online.servers.some((s) => !s.license)) && (
            <span className="mm-warning">已隐藏许可未核实的结果</span>
          )}
        {m.active && (
          <>
            <span role="status">{m.snapshot}</span>
            <button
              className="gs-link"
              title="更新本地 MCP 目录缓存，不发送搜索词"
              disabled={m.updating}
              onClick={() => void m.refresh()}
            >
              更新目录
            </button>
            <button className="gs-link" onClick={manage}>
              管理外部 MCP
            </button>
          </>
        )}
      </div>
    </>
  )
}
export function MarketIcon({ entry }: { entry: McpListing }) {
  return (
    marketIcons[entry.id] ??
    marketIcons[
      {
        开发: 'git',
        数据: 'postgres',
        文档: 'context7',
        浏览器: 'fetch',
        国内服务: 'amap-maps',
        其他: 'memory',
      }[entry.category]
    ]
  )
}
export function TransportLabels({ entry }: { entry: McpListing }) {
  return (
    <>
      {Array.from(new Set(entry.options.map((o) => o.transport))).map((t) => (
        <code key={t} className={'mm-' + t}>
          {t === 'stdio' ? t : t.toUpperCase()}
        </code>
      ))}
      {entry.options.some((o) => o.required?.length) && (
        <code className="mm-key">
          {entry.options.some((o) => o.required?.some((k) => /key|token|authorization/i.test(k)))
            ? '需密钥'
            : '需参数'}
        </code>
      )}
      {(entry.source === 'github' || entry.source === 'registry') && (
        <code>{entry.license || '未知许可'}</code>
      )}
    </>
  )
}
export function CopyValue({ value, label }: { value: string; label: string }) {
  const [copy, setCopy] = useState('')
  return (
    <button
      className="gs-link"
      onClick={() =>
        void navigator.clipboard.writeText(value).then(
          () => setCopy('已复制'),
          () => setCopy('复制失败'),
        )
      }
    >
      {copy || label}
    </button>
  )
}
export function MarketDetail({
  entry,
  servers,
  runners,
  open,
  settings,
  toggle,
  busy,
}: {
  entry: McpListing
  servers?: ExternalMcpServer[]
  runners?: string[]
  open: (url: string) => void
  settings: (route: string) => void
  toggle: (s: ExternalMcpServer) => void
  busy: boolean
}) {
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      entry.options.findIndex(
        (option) => servers && configuredServer({ ...entry, options: [option] }, servers),
      ),
    ),
  )
  const project = useWorkspaceStore(isStandardProject)
  const option = entry.options[index]
  const existing =
    servers && configuredServer({ ...entry, options: option ? [option] : [] }, servers)
  const preview =
    option?.url || [option?.command, ...(option?.args ?? [])].filter(Boolean).join(' ')
  const blocked = entry.archived
    ? '此实现已归档，仅供查阅'
    : !option
      ? '没有可直接使用的连接模板，请查阅来源并手动配置'
      : option.blocked || missing(option, runners)
  const label = {
    curated: 'Studio 精选',
    official: 'MCP 官方目录',
    github: 'GitHub MCP 目录',
    registry: 'MCP Registry',
    configured: '本机配置',
  }[entry.source]
  return (
    <>
      <p>
        来源　{label}{' '}
        {entry.repo && (
          <button className="gs-link" onClick={() => open('https://github.com/' + entry.repo)}>
            {entry.repo} ↗
          </button>
        )}{' '}
        {!entry.repo && (entry.source === 'registry' || entry.source === 'github') && (
          <button
            className="gs-link"
            onClick={() =>
              open(
                (entry.source === 'registry'
                  ? 'https://registry.modelcontextprotocol.io'
                  : 'https://api.mcp.github.com') +
                  '/v0.1/servers?version=latest&search=' +
                  encodeURIComponent(entry.id),
              )
            }
          >
            核对来源 ↗
          </button>
        )}
        {entry.version && ' · ' + entry.version} · {entry.license || '开源许可未核实'}
      </p>
      <p>
        权限　
        {entry.access ??
          (option?.transport === 'stdio'
            ? '在本机运行第三方代码，可访问本机文件与网络。'
            : '工具参数将发送到第三方服务，请核对地址与访问范围。')}
      </p>
      {entry.options.length > 1 && (
        <div className="mm-row">
          连接方式{' '}
          {entry.options.map((o, i) => (
            <button
              key={i}
              aria-pressed={i === index}
              onClick={() => {
                setIndex(i)
              }}
            >
              {o.command || o.transport.toUpperCase()}{' '}
              {entry.options.filter((a) => a.transport === o.transport).length > 1 ? i + 1 : ''}
            </button>
          ))}
        </div>
      )}
      {preview && (
        <pre>
          <CopyValue key={index} value={preview} label="复制" />
          {option.transport === 'stdio' ? 'stdio' : option.transport.toUpperCase()}　{preview}
        </pre>
      )}
      {option?.fields?.length ? (
        <p>
          {option.transport === 'stdio' ? '环境变量' : '请求头'}　
          {option.fields
            .map((k) => k + (option.required?.includes(k) ? '（必填）' : '（可选）'))
            .join('、')}
        </p>
      ) : null}
      {blocked && <p className="mm-warning">{blocked}</p>}
      <p>
        配置全局共享，开关按本地项目保存。新配置默认关闭。启用后，本机 Codex 和本机 Claude
        的普通对话从下一轮开始连接。
      </p>
      {existing ? (
        <>
          <button
            className="gs-primary"
            disabled={busy || !project || (!existing.enabled && !!blocked)}
            onClick={() => toggle(existing)}
          >
            {existing.enabled ? '在本项目停用' : '在本项目启用'}
          </button>
          <button
            className="gs-link"
            onClick={() => settings(presetRoute(entry, option, existing))}
          >
            管理配置 · {existing.name}
          </button>
          <p>
            {project ? serverState(existing) : '请先切换到普通本地项目'} {existing.runtimeStatus}
          </p>
        </>
      ) : !blocked ? (
        <button
          className="gs-primary"
          disabled={!servers || busy}
          onClick={() => settings(presetRoute(entry, option))}
        >
          去配置
        </button>
      ) : (
        <button className="gs-link" onClick={() => settings('search:externalMcp')}>
          管理外部 MCP
        </button>
      )}
    </>
  )
}
