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
import { matches } from './search-model'
import { updateSearch } from './search-store'
import { marketIcons } from './mcp-icons'
import './mcp-market.css'

type View = '精选' | '全部' | '已添加'
const views: View[] = ['精选', '全部', '已添加']
const empty: DirectoryPage = { total: 0, items: [] }
function union(first: McpListing[], second: McpListing[]) {
  const seen = new Set(first.map((i) => i.id))
  return first.concat(second.filter((i) => !seen.has(i.id)))
}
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

export function useMcpMarket(active: boolean, q: string, servers?: ExternalMcpServer[]) {
  const [view, setView] = useState<View>('精选')
  const [oss, setOss] = useState(false)
  const [category, setCategory] = useState<McpCategory>()
  const [page, setPage] = useState(empty)
  const [extra, setExtra] = useState(empty)
  const [revision, setRevision] = useState(0)
  const [updating, setUpdating] = useState(false)
  const [warning, setWarning] = useState('')
  const [online, setOnline] = useState('')
  const [loading, setLoading] = useState(false)
  const [paging, setPaging] = useState(false)
  const [searching, setSearching] = useState(false)
  const request = useRef(0)
  const token = useRef(0)
  useEffect(() => {
    if (!active) return
    let valid = true
    setUpdating(true)
    window.cclinkStudio.agent
      .mcpDirectory({ kind: 'refresh' })
      .then(
        (result) => {
          if (!valid) return
          setWarning(result.warning ?? '')
          if (result.updated) setRevision((n) => n + 1)
        },
        () => {
          if (valid) setWarning('无法更新，使用本地目录')
        },
      )
      .finally(() => {
        if (valid) setUpdating(false)
      })
    return () => {
      valid = false
    }
  }, [active])
  useEffect(() => {
    const n = ++token.current
    setExtra(empty)
    setOnline('')
    setSearching(false)
    return () => {
      if (n === token.current) token.current++
    }
  }, [active, q])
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
  async function github(cursor?: string) {
    const n = ++token.current
    setSearching(true)
    setOnline('正在查询 GitHub MCP 目录…')
    try {
      const next = await window.cclinkStudio.agent.mcpDirectory({
        kind: 'github',
        query: q,
        cursor,
      })
      if (n !== token.current) return
      setExtra({ ...next, items: union(cursor ? extra.items : [], next.items) })
      setOnline(next.items.length ? '已补充 GitHub 结果' : 'GitHub 目录无匹配项')
      if (!cursor) {
        setView('全部')
        setOss(false)
        updateSearch({ index: 0 })
      }
    } catch (e) {
      if (n === token.current)
        setOnline(
          String(e).includes('限流')
            ? 'GitHub 目录限流，请稍后重试'
            : 'GitHub 查询失败，已保留本地结果',
        )
    } finally {
      if (n === token.current) setSearching(false)
    }
  }
  const picks = active ? curated.filter((i) => applies(i, q, category, oss)) : []
  const saved = active
    ? (servers ?? []).map(personalEntry).filter((i) => applies(i, q, category, oss))
    : []
  const onlineRows = extra.items.filter((i) => applies(i, '', category, oss))
  const localRows = oss ? [] : page.items
  const combined = union(onlineRows, localRows).filter(
    (i) => !picks.some((p) => p.options.some((a) => i.options.some((b) => sameConnection(a, b)))),
  )
  const all = [...picks, ...combined]
  const counts = {
    精选: picks.length,
    全部: all.length + (oss ? 0 : page.total - page.items.length),
    已添加: saved.length,
  }
  return {
    entries: view === '精选' ? picks : view === '已添加' ? saved : all,
    counts,
    view,
    setView,
    oss,
    setOss,
    category,
    setCategory,
    github,
    searching,
    loading,
    paging,
    more,
    runners: page.runners,
    hasMore: view === '全部' && !oss && page.total > page.items.length,
    cursor: view === '全部' && !oss ? extra.cursor : undefined,
    status:
      online ||
      warning ||
      (updating
        ? '正在检查目录更新…'
        : page.updated
          ? '官方目录 · ' + page.updated.slice(0, 10)
          : '内置精选'),
  }
}

type Market = ReturnType<typeof useMcpMarket>
export function MarketBar({
  market: m,
  focus,
  manage,
}: {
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
                {v} <small>{m.counts[v].toLocaleString()}</small>
              </button>
            ))}
          </div>
          <label title="仅显示已核实开源许可证的服务">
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
          <button
            className="gs-link"
            title="向 GitHub MCP 目录发送搜索框中的关键词，显示全部来源"
            disabled={m.searching}
            onClick={() => {
              void m.github()
              focus()
            }}
          >
            补充搜索 GitHub MCP 目录
          </button>
        </div>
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
      </div>
      <div className="gs-heading mm-heading">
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
        <span role="status">{m.status}</span>
        <button className="gs-link" onClick={manage}>
          管理外部 MCP
        </button>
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
      {entry.source === 'github' && <code>GitHub 目录</code>}
    </>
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
  const [copy, setCopy] = useState('')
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
                setCopy('')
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
          <button
            className="gs-link"
            onClick={() =>
              void navigator.clipboard.writeText(preview).then(
                () => setCopy('已复制'),
                () => setCopy('复制失败'),
              )
            }
          >
            {copy || '复制'}
          </button>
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
