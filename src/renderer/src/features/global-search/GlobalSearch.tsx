import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { SymbolLibraryEntry } from '@shared/ipc/eda'
import type { McpListing, SkillListing } from '@shared/mcp-directory'
import { isOwnerConversationId } from '@shared/owner/profile'
import { appZoomPercent } from '@shared/settings-constants'
import { skillCatalog } from '@shared/skills/catalog'
import { SEARCH_NAMES } from '@shared/web-search/web-search-types'
import {
  IconArrowLeft,
  IconChevronRight,
  IconClose,
  IconConversation,
  IconCube,
  IconFile,
  IconFolder,
  IconGlobe,
  IconSearch,
  IconSettings,
  IconSparkle,
  IconTool,
} from '../../components/common/Icons'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import {
  searchSettings,
  settingRoute,
  type SettingHit,
} from '../../components/settings/settings-search'
import { useAgentStore } from '../../stores/agent-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { returnFromSettings } from '../../components/settings/settings-workspace-navigation'
import { useCommandStore } from '../../stores/command-store'
import { refreshMcp, toggleMcp, useMcpServers } from '../../stores/external-mcp-store'
import { useSettingsStore } from '../../stores/settings-store'
import { currentTabWorkspace } from '../../stores/tab-store'
import { useThemeStore } from '../../stores/theme-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { selectedProjectConversation } from '../agent-conversations/project-conversations'
import { useAgentSkills } from '../agent-skills/use-agent-skills'
import { SymbolSearchPreview, useSymbolSearch } from '../eda/global-symbol-search'
import { useCommandShortcutLabel } from '../shortcuts/use-command-shortcut-label'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import { GroupHead, GroupStatusLine, ProviderMenu, type GroupStatus } from './GroupHead'
import { useLocalResults } from './local-results'
import {
  CopyValue,
  MarketBar,
  marketBadge,
  MarketDetail,
  MarketIcon,
  TransportLabels,
  useMarket,
  type Market,
} from './mcp-market'
import { providerNames } from './online-directory'
import {
  chooseProvider,
  pendingSources,
  runSource,
  submitSearch,
  toggleSource,
} from './online-search'
import {
  isWebSource,
  parsePrefix,
  prefixCandidates,
  resultOrder,
  sites,
  siteUrl,
  sources,
  type SearchRow,
  type SiteId,
  type Source,
  type WebSource,
} from './search-model'
import {
  cancelPendingSearches,
  closeSearch,
  editQuery,
  patchScene,
  sceneKey,
  selectOnly,
  useScene,
  useSearchStore,
  visitSite,
} from './search-store'
import { CommunitySkillDetail, StudioSkillDetail } from './SkillDetails'
import { SourceBar } from './SourceBar'
import { usePerform } from './use-perform'
import { useSceneScroll } from './use-scene-scroll'
import './global-search.css'

// Leave room in the first viewport for adjacent sources. Single-source views are never truncated.
const GROUP_LIMIT = 2
const icons = {
  local: IconFolder,
  settings: IconSettings,
  mcp: IconTool,
  skills: IconSparkle,
  web: IconGlobe,
  github: IconGlobe,
  arxiv: IconFile,
  kicad: IconCube,
}

type Detail =
  | { kind: 'mcp'; item: McpListing }
  | { kind: 'skill'; item: (typeof skillCatalog)[number] }
  | { kind: 'community'; item: SkillListing }
  | { kind: 'symbol'; item: SymbolLibraryEntry }

interface ResultGroup {
  source: Source
  rows: SearchRow[]
  count: number
  detail?: string
  status?: GroupStatus
  menu?: ReactNode
  foot?: ReactNode
}

export function SearchEntry() {
  const shortcut = useCommandShortcutLabel('workbench.globalSearch')
  return (
    <button
      type="button"
      className="gs-entry"
      title="全局搜索"
      aria-label="全局搜索"
      onClick={() =>
        void useCommandStore
          .getState()
          .executeCommand('workbench.globalSearch', { source: 'toolbar' })
      }
    >
      <IconSearch size={14} />
      <span>全局搜索</span>
      {shortcut && <kbd>{shortcut}</kbd>}
    </button>
  )
}

export function GlobalSearch() {
  const open = useSearchStore((s) => s.open)
  const generation = useWorkspaceStore((s) => s.generation)
  const palette = useCommandStore((s) => s.paletteOpen)
  useFloatingSurfaceRegistration(open)
  useEffect(() => {
    if (palette) closeSearch()
  }, [palette])
  // 关闭浮层不影响已提交的查询，切换项目才作废。
  useEffect(() => cancelPendingSearches, [generation])
  return open ? <SearchDialog key={generation} /> : null
}

async function openUrl(initialUrl: string, title: string) {
  const pageState = useAppPageStore.getState()
  if (pageState.page === 'settings' || pageState.settingsIntent === 'settings') {
    const left = await returnFromSettings()
    if (!left) return
  } else {
    pageState.showWorkbench({ restoreWorkspace: false })
  }
  const workspace = currentTabWorkspace()
  const result = await openDefaultBrowserTab(workspace, {
    initialUrl,
    title,
    fromGlobalSearch: true,
  })
  if (!result.tabId) throw Error(result.error ?? '未打开网页')
}

function hostname(url: string) {
  return URL.canParse(url) ? new URL(url).hostname : url
}

function SearchDialog() {
  const scene = useScene()
  const { query, selected, site, all, active: activeId, expanded } = scene
  const input = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const previous = useRef(document.activeElement)
  const follow = useRef(false)
  const { busy, error, setError, perform } = usePerform()
  const [detail, setDetail] = useState<Detail>()
  const [menu, setMenu] = useState<'sources' | Source>()
  const [serverError, setServerError] = useState('')

  const servers = useMcpServers()
  const { skills, error: skillsError } = useAgentSkills()
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const chat = useAgentStore((s) => selectedProjectConversation(s, workspace))
  const target =
    workspace.kind === 'local' && chat && !isOwnerConversationId(chat.id) ? chat : undefined
  const settings = useSettingsStore((s) => s.settings)
  const theme = useThemeStore((s) => s.theme)

  const q = query.trim()
  const candidates = prefixCandidates(q)
  const picking = !site && candidates.sites.length + candidates.sources.length > 0
  const shows = (source: Source) => !site && !picking && selected.includes(source)
  const only = selected.length === 1 ? selected[0] : undefined
  const installed = (id: string) =>
    skills.some((item) => item.skillId === id && item.available && item.version === 1)
  const mounted = (id: string) =>
    !!target?.mountedSkills.some((item) => item.skillId === id && item.version === 1)

  const local = useLocalResults(shows('local'), q, all)
  const symbols = useSymbolSearch(shows('kicad') && !!q, q)
  const mcpMarket = useMarket('mcp', shows('mcp'), only === 'mcp', q, servers, installed)
  const skillMarket = useMarket('skills', shows('skills'), only === 'skills', q, servers, installed)
  const fullMarket =
    shows('mcp') && only === 'mcp'
      ? mcpMarket
      : shows('skills') && only === 'skills'
        ? skillMarket
        : undefined

  const focusInput = () => input.current?.focus()
  const dismiss = () => {
    closeSearch()
    if (previous.current instanceof HTMLElement) previous.current.focus()
  }
  const back = () => {
    setDetail(undefined)
    setError('')
    focusInput()
  }
  function escapeLayer() {
    if (menu) {
      setMenu(undefined)
      focusInput()
    } else if (detail) back()
    else if (site) {
      patchScene({ site: undefined })
      focusInput()
    } else dismiss()
  }
  useEscapeDismiss(true, escapeLayer)
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])
  const usesMcp = selected.includes('mcp')
  useEffect(() => {
    if (!usesMcp) return
    let current = true
    setServerError('')
    void refreshMcp().catch((cause) => {
      if (current) setServerError(String(cause))
    })
    return () => {
      current = false
    }
  }, [usesMcp, workspace])

  const openSettings = (route: string) =>
    void perform(() => useAppPageStore.getState().openSettings(route))
  const searchServiceSettings = () => openSettings('search:search-service/联网搜索')

  function edit(value: string) {
    const prefix = parsePrefix(value)
    if (prefix?.source) selectOnly(prefix.source)
    else if (prefix?.site) patchScene({ site: prefix.site })
    const next = prefix?.query ?? value
    if (next.trim() !== q) scroll.reset()
    editQuery(next)
    setDetail(undefined)
    setError('')
  }
  function openSite(id: SiteId, value: string) {
    const url = siteUrl(id, value)
    if (!url) return
    // 打开期间按钮会禁用。先移回焦点，失败后可直接改词或重试。
    focusInput()
    void perform(() => visitSite(() => openUrl(url, sites[id] + ' · ' + value.trim())))
  }
  function visit(id: SiteId) {
    setMenu(undefined)
    if (q && !picking) {
      openSite(id, q)
      return
    }
    if (picking) edit('')
    patchScene({ site: site === id ? undefined : id })
    back()
  }

  function settingsRow(item: SettingHit): SearchRow {
    const { key } = item
    // 个性化由独立服务保存，通用设置快照中的名称可能过期，图标文件名也不应作为结果展示。
    const current = (() => {
      switch (key) {
        case 'theme':
          return theme
        case 'appZoomLevel':
          return `${appZoomPercent(settings.appZoomLevel)}%`
        case 'workbenchName':
        case 'workbenchIconFile':
        case 'desktopAlias':
        case 'externalMcp':
        case undefined:
          return undefined
        default:
          return settings[key]
      }
    })()
    return {
      id: 'settings:' + settingRoute(item),
      kind: 'Studio 设置',
      title: item.label,
      description: [item.description, key].filter(Boolean).join(' · '),
      badge:
        typeof current === 'boolean'
          ? current
            ? '已开启'
            : '已关闭'
          : typeof current === 'string' || typeof current === 'number'
            ? String(current)
            : undefined,
      action: () => useAppPageStore.getState().openSettings(settingRoute(item)),
    }
  }
  const mcpRow = (item: McpListing): SearchRow => ({
    id: 'mcp:' + item.id,
    title: item.label,
    kind: 'MCP',
    mcp: item,
    provider:
      item.source === 'github' || item.source === 'registry'
        ? providerNames[item.source]
        : undefined,
    description: [
      item.source === 'curated'
        ? item.repo
        : item.source === 'configured'
          ? ''
          : item.repo || item.id,
      item.description,
    ]
      .filter(Boolean)
      .join(' · '),
    badge: marketBadge(item, servers, mcpMarket.runners),
    stay: true,
    action: () => setDetail({ kind: 'mcp', item }),
  })
  const skillRows = (): SearchRow[] => [
    ...skillMarket.bundled.map((item) => ({
      id: 'skill:' + item.skillId,
      title: item.label,
      kind: 'Skills',
      description: 'CCLink Studio · ' + item.description,
      badge: mounted(item.skillId) ? '已挂载' : installed(item.skillId) ? '已安装' : '未安装',
      stay: true,
      action: () => setDetail({ kind: 'skill', item }),
    })),
    ...skillMarket.community.map((item) => ({
      id: 'community:' + item.id,
      title: item.label,
      kind: 'Skills',
      provider: providerNames.skills,
      description:
        item.installs === undefined
          ? item.id
          : item.installs.toLocaleString() + ' 次安装 · ' + item.id,
      badge: '未知许可',
      stay: true,
      action: () => setDetail({ kind: 'community', item }),
    })),
  ]

  function marketStatus(market: Market, rows: number, problem: string): GroupStatus | undefined {
    const { online } = market
    const retry = { label: '重试', run: () => market.search() }
    // 完整筛选栏已经包含联网状态和重试。本机配置读取失败不能遮住联网重试。
    if (market !== fullMarket) {
      if (online.loading) return { text: online.status }
      if (online.failed) return { text: online.status, error: true, action: retry }
    }
    if (problem) return { text: problem, error: true }
    if (market !== fullMarket && q && !online.searched) return
    if (rows) return
    if (online.loading || market.loading) return { text: '正在搜索…' }
    if (market.oss) return { text: '没有匹配的已核实开源项目，可取消「仅开源」' }
    if (market.view === '已添加')
      return { text: market.isSkills ? '没有匹配的已安装技能' : '没有匹配的已添加服务' }
    if (market.view === '精选') return { text: '精选中没有匹配项' }
    return { text: '没有匹配项，请更换关键词' }
  }
  function marketFoot(market: Market) {
    if (market.view !== '全部' || (!market.hasMore && !market.online.more.length)) return
    return (
      <div className="mm-row mm-more">
        {market.hasMore && (
          <button
            className="gs-link"
            disabled={market.paging}
            onClick={() => {
              focusInput()
              void market.more()
            }}
          >
            加载更多本地结果
          </button>
        )}
        {market.online.more.map((kind) => (
          <button
            key={kind}
            className="gs-link"
            disabled={market.online.loading}
            onClick={() => {
              focusInput()
              market.search(kind)
            }}
          >
            更多 {providerNames[kind]} 结果
          </button>
        ))}
      </div>
    )
  }
  function webGroup(source: WebSource): ResultGroup {
    const saved = scene.online[source]
    const group = saved?.query === q ? saved : undefined
    const rows = (group?.hits ?? []).map((hit) => ({
      id: source + ':' + hit.url,
      kind: sources[source],
      title: hit.title || hit.url,
      description: [hostname(hit.url), hit.snippet].filter(Boolean).join(' · '),
      action: () => openUrl(hit.url, hit.title || hostname(hit.url)),
    }))
    let status: GroupStatus | undefined
    if (!q) status = { text: '输入关键词，按回车查询' }
    else if (group?.loading) status = { text: '正在搜索…' }
    else if (group?.error)
      status = {
        text: group.error,
        error: true,
        action: { label: '重试', run: () => void runSource(source) },
        ...(group.needsSetup ? { settings: searchServiceSettings } : {}),
      }
    else if (group && !rows.length) status = { text: '没有匹配的结果' }
    return {
      source,
      rows,
      count: rows.length,
      status,
      ...(source === 'web'
        ? {
            detail: scene.provider ? SEARCH_NAMES[scene.provider] : '自动选择',
            menu: (
              <ProviderMenu
                value={scene.provider}
                choose={(provider) => {
                  setMenu(undefined)
                  focusInput()
                  chooseProvider(provider)
                }}
                settings={searchServiceSettings}
              />
            ),
          }
        : {}),
    }
  }
  function buildGroup(source: Source): ResultGroup {
    if (isWebSource(source)) return webGroup(source)
    if (source === 'local') {
      const text =
        local.hint || (local.rows.length ? '' : q ? '没有匹配的本地结果' : '暂无最近访问')
      const scope = (value: boolean, label: string) => (
        <button
          type="button"
          aria-pressed={all === value}
          onClick={() => {
            patchScene({ all: value, active: '' })
            setMenu(undefined)
            focusInput()
          }}
        >
          {label}
        </button>
      )
      return {
        source,
        rows: local.rows.map((row) => ({
          ...row,
          description: row.kind + ' · ' + row.description,
        })),
        count: local.rows.length,
        detail: all ? '全部本地项目' : q ? undefined : '最近访问',
        status: local.failed
          ? { text, error: true, action: { label: '重试', run: local.retry } }
          : text
            ? { text }
            : undefined,
        menu: (
          <>
            {scope(false, '当前 · ' + local.project)}
            {scope(true, '全部本地项目')}
          </>
        ),
      }
    }
    if (source === 'settings') {
      const rows = searchSettings(q).map(settingsRow)
      return {
        source,
        rows,
        count: rows.length,
        status: rows.length ? undefined : { text: '没有匹配的设置' },
      }
    }
    if (source === 'kicad') {
      const rows = q
        ? symbols.items.map((item) => ({
            id: 'kicad:' + item.source + ':' + item.libId,
            kind: 'KiCad 符号',
            title: item.libId,
            description: [
              item.source === 'project' ? '当前工程符号库' : '本机 KiCad 符号库',
              item.description,
              '只读预览',
            ]
              .filter(Boolean)
              .join(' · '),
            stay: true,
            action: () => setDetail({ kind: 'symbol', item }),
          }))
        : []
      const status: GroupStatus | undefined = !q
        ? { text: '输入符号名称或用途' }
        : symbols.error
          ? { text: symbols.error, error: true, action: { label: '重试', run: symbols.retry } }
          : symbols.loading
            ? { text: '正在搜索符号库…' }
            : rows.length
              ? undefined
              : { text: '没有匹配的符号' }
      return { source, rows, count: rows.length, status }
    }
    const market = source === 'mcp' ? mcpMarket : skillMarket
    const rows = source === 'mcp' ? market.entries.map(mcpRow) : skillRows()
    return {
      source,
      rows,
      count: market.counts[market.view],
      status: marketStatus(market, rows.length, source === 'mcp' ? serverError : skillsError || ''),
      foot: marketFoot(market),
      menu: (
        <>
          <button
            type="button"
            onClick={() => {
              setMenu(undefined)
              scroll.reset()
              selectOnly(source)
              focusInput()
            }}
          >
            只看 {sources[source]} 并筛选
          </button>
          {source === 'mcp' && (
            <button type="button" onClick={() => openSettings('search:externalMcp')}>
              管理外部 MCP
            </button>
          )}
        </>
      ),
    }
  }

  const pending = site || picking || fullMarket ? [] : pendingSources(scene)
  const groups =
    site || picking ? [] : resultOrder.filter((id) => selected.includes(id)).map(buildGroup)
  const visibleRows = (group: ResultGroup) =>
    selected.length > 1 && !expanded.includes(group.source)
      ? group.rows.slice(0, GROUP_LIMIT)
      : group.rows
  const plainRows: SearchRow[] = picking
    ? [
        ...candidates.sites.map((id) => ({
          id: 'site:' + id,
          kind: '网站直达',
          title: sites[id],
          description: '@' + id + ' · 在新标签页打开',
          stay: true,
          action: () => {
            edit('')
            patchScene({ site: id })
            focusInput()
          },
        })),
        ...candidates.sources.map((id) => ({
          id: 'source:' + id,
          kind: '搜索来源',
          title: sources[id],
          description: '@' + id + ' · 只搜索此来源',
          stay: true,
          action: () => {
            selectOnly(id)
            edit('')
            focusInput()
          },
        })),
      ]
    : []
  const rows = picking ? plainRows : groups.flatMap(visibleRows)
  const active = Math.max(
    0,
    rows.findIndex((row) => row.id === activeId),
  )
  const current = rows[active]
  const scroll = useSceneScroll(list, sceneKey(workspace), !detail, rows.length)

  useEffect(() => {
    if (!follow.current) return
    follow.current = false
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active, current?.id])
  useEffect(() => {
    if (detail) dialog.current?.querySelector<HTMLElement>('.gs-back')?.focus()
  }, [detail])

  function select(row: SearchRow | undefined) {
    if (!row || busy) return
    patchScene({ active: row.id })
    void perform(row.action, !row.stay)
  }
  function submit() {
    setMenu(undefined)
    if (site) openSite(site, q)
    else if (!picking && pendingSources(scene).length) {
      scroll.reset()
      submitSearch()
    } else select(current)
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Tab') {
      const nodes = Array.from(
        dialog.current?.querySelectorAll<HTMLElement>(
          'input:not(:disabled),button:not(:disabled):not([tabindex="-1"])',
        ) ?? [],
      )
      if (event.shiftKey && event.target === nodes[0]) {
        event.preventDefault()
        nodes.at(-1)?.focus()
      } else if (!event.shiftKey && event.target === nodes.at(-1)) {
        event.preventDefault()
        nodes[0]?.focus()
      }
      return
    }
    if (detail) return
    const typing = event.target === input.current
    const choosing =
      event.target instanceof HTMLInputElement && !!event.target.closest('.gs-sources')
    if (event.key === 'Enter' && (typing || choosing)) {
      event.preventDefault()
      // 长按回车不能在提交后接着打开结果。
      if (event.repeat) return
      focusInput()
      submit()
    } else if (!typing) return
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!rows.length) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      scroll.release()
      follow.current = true
      patchScene({ active: rows[(active + rows.length + step) % rows.length].id })
    } else if (event.key === 'Backspace' && !query && site) {
      event.preventDefault()
      patchScene({ site: undefined })
    }
  }

  function renderRow(row: SearchRow, source?: Source) {
    const Glyph = row.kind === '会话' ? IconConversation : source ? icons[source] : IconSearch
    const at = rows.indexOf(row)
    return (
      <button
        type="button"
        role="option"
        tabIndex={-1}
        key={row.id}
        id={'gs-' + at}
        aria-selected={at === active}
        onClick={() => select(row)}
        onMouseMove={() => {
          if (at !== active) patchScene({ active: row.id })
        }}
      >
        <span className="gs-glyph">
          {row.mcp ? <MarketIcon entry={row.mcp} /> : <Glyph size={15} />}
        </span>
        <span className="gs-copy">
          <b>
            {row.title} {row.mcp && <TransportLabels entry={row.mcp} />}
          </b>
          <small>{row.description}</small>
        </span>
        {row.badge && (
          <span className="gs-badge" data-state={row.mcp ? row.badge : undefined}>
            {row.badge}
          </span>
        )}
        {row.provider && <span className="gs-badge mm-provider">{row.provider}</span>}
        <IconChevronRight size={13} />
      </button>
    )
  }

  function renderDetail(item: Detail) {
    if (item.kind === 'symbol')
      return (
        <div className="gs-detail">
          <SymbolSearchPreview entry={item.item} onBack={back} />
        </div>
      )
    const id = item.kind === 'skill' ? item.item.skillId : item.item.id
    const listing = item.kind === 'mcp' ? item.item : undefined
    const online =
      item.kind === 'community' || listing?.source === 'registry' || listing?.source === 'github'
    return (
      <div className="gs-detail" key={id}>
        <button type="button" className="gs-back" onClick={back}>
          <IconArrowLeft size={14} />
          返回列表
        </button>
        <h2>
          {item.item.label} <code>{listing?.serverId ? listing.options[0]?.transport : id}</code>
          {online && <CopyValue value={id} label="复制标识" />}
        </h2>
        {listing && (
          <>
            <p>{listing.description}</p>
            <MarketDetail
              entry={listing}
              servers={servers}
              runners={mcpMarket.runners}
              busy={busy}
              open={(url) => void perform(() => openUrl(url, listing.label))}
              settings={openSettings}
              toggle={(server) => void perform(() => toggleMcp(server), false)}
            />
          </>
        )}
        {item.kind === 'community' && (
          <CommunitySkillDetail item={item.item} perform={perform} openUrl={openUrl} />
        )}
        {item.kind === 'skill' && (
          <StudioSkillDetail
            skill={item.item}
            target={target}
            installed={installed(id)}
            mounted={mounted(id)}
            busy={busy}
            perform={perform}
            openUrl={openUrl}
          />
        )}
      </div>
    )
  }

  const placeholder = site
    ? '输入关键词，按回车在 ' + sites[site] + ' 打开'
    : only
      ? '搜索' +
        (only === 'local' ? '文件、代码和会话' : ' ' + sources[only]) +
        '，或输入 @ 快捷直达'
      : '搜索已选来源，或输入 @ 快捷直达'
  return (
    <div
      className="gs-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          if (menu) {
            setMenu(undefined)
            focusInput()
          } else dismiss()
        }
      }}
    >
      <div
        ref={dialog}
        className="gs-panel mm-panel"
        role="dialog"
        aria-modal="true"
        aria-label="全局搜索"
        onKeyDown={onKeyDown}
        onClickCapture={(event) => {
          if (!menu || (event.target as Element).closest('[data-gs-menu],.gs-esc')) return
          setMenu(undefined)
          if ((event.target as Element).closest('.gs-list,.gs-detail')) {
            event.preventDefault()
            event.stopPropagation()
            focusInput()
          }
        }}
      >
        <div className="gs-input">
          <IconSearch size={15} />
          {site && (
            <button
              type="button"
              className="gs-prefix"
              aria-label={'取消 ' + sites[site]}
              onClick={() => {
                patchScene({ site: undefined })
                focusInput()
              }}
            >
              {sites[site]} ×
            </button>
          )}
          <input
            ref={input}
            aria-label="搜索关键词"
            role="combobox"
            aria-expanded={!detail}
            aria-controls="gs-results"
            aria-activedescendant={!detail && current ? 'gs-' + active : undefined}
            maxLength={256}
            placeholder={placeholder}
            value={query}
            onChange={(event) => edit(event.target.value)}
          />
          {query && (
            <button
              type="button"
              className="gs-clear"
              aria-label="清空关键词"
              onClick={() => {
                edit('')
                focusInput()
              }}
            >
              <IconClose size={13} />
            </button>
          )}
          <button type="button" className="gs-esc" onClick={escapeLayer} aria-label="关闭全局搜索">
            ESC
          </button>
        </div>
        <SourceBar
          selected={selected}
          site={site}
          open={menu === 'sources'}
          busy={busy}
          setOpen={(open) => setMenu(open ? 'sources' : undefined)}
          toggle={(source) => {
            setDetail(undefined)
            toggleSource(source)
          }}
          clear={() => {
            setDetail(undefined)
            patchScene({ selected: [], online: {}, active: '' })
            focusInput()
          }}
          visit={visit}
        />
        {error && (
          <div className="gs-notice" role="alert">
            {error}
          </div>
        )}
        {detail ? (
          renderDetail(detail)
        ) : (
          <>
            {pending.length > 0 && (
              <div className="gs-submit" role="status">
                <span>按回车查询 {pending.map((id) => sources[id]).join('、')}</span>
                <button
                  type="button"
                  className="gs-link"
                  onClick={() => {
                    focusInput()
                    submit()
                  }}
                >
                  查询
                </button>
              </div>
            )}
            {fullMarket && (
              <MarketBar
                market={fullMarket}
                context={'目标会话 · ' + (target?.title ?? '未选择本地会话')}
                focus={() => {
                  scroll.reset()
                  focusInput()
                }}
                manage={() => openSettings('search:externalMcp')}
              />
            )}
            <div
              className="gs-list"
              ref={list}
              id="gs-results"
              role="listbox"
              aria-label="搜索结果"
              onScroll={scroll.save}
              onWheel={scroll.release}
              onPointerDown={scroll.release}
            >
              {plainRows.map((row) => renderRow(row))}
              {site && (
                <div className="gs-empty">
                  {q ? (
                    <button
                      type="button"
                      className="gs-link"
                      disabled={busy}
                      onClick={() => openSite(site, q)}
                    >
                      按回车在 {sites[site]} 打开「{q}」
                    </button>
                  ) : (
                    '输入关键词后按回车打开，输入过程不会访问网站'
                  )}
                </div>
              )}
              {!site && !picking && !groups.length && (
                <div className="gs-empty">请选择搜索来源，或直接打开右侧网站</div>
              )}
              {groups.map((group) => {
                const visible = visibleRows(group)
                const hidden = group.rows.length - visible.length
                return (
                  <section
                    key={group.source}
                    role="group"
                    aria-labelledby={'gs-group-' + group.source}
                    data-source={group.source}
                  >
                    <GroupHead
                      id={'gs-group-' + group.source}
                      label={sources[group.source]}
                      detail={group.detail}
                      count={group.count}
                      menu={fullMarket ? undefined : group.menu}
                      open={menu === group.source}
                      setOpen={(open) => setMenu(open ? group.source : undefined)}
                    />
                    {group.status && <GroupStatusLine status={group.status} done={focusInput} />}
                    {visible.map((row) => renderRow(row, group.source))}
                    {hidden > 0 ? (
                      <button
                        type="button"
                        className="gs-link gs-expand"
                        onClick={() => {
                          patchScene({ expanded: [...expanded, group.source] })
                          focusInput()
                        }}
                      >
                        展开其余 {hidden} 项
                      </button>
                    ) : (
                      group.foot
                    )}
                  </section>
                )
              })}
            </div>
          </>
        )}
        <footer>
          <span>
            {detail
              ? 'Esc 返回列表'
              : '↑↓ 选择　↵ 打开 / 提交　@ 快捷直达　Esc ' +
                (menu ? '收起菜单' : site ? '取消直达' : '关闭')}
          </span>
          <span>{busy ? '处理中…' : local.project}</span>
        </footer>
      </div>
    </div>
  )
}
