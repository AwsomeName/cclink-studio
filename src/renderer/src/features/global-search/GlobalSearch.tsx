import { useEffect, useRef, useState } from 'react'
import { isMacPlatform } from '@shared/keybindings'
import { providerNames } from './online-directory'
import { skillCatalog } from '@shared/skills/catalog'
import { isOwnerConversationId } from '@shared/owner/profile'
import { useMcpServers, refreshMcp, toggleMcp } from '../../stores/external-mcp-store'
import {
  IconSearch,
  IconSettings,
  IconGlobe,
  IconFolder,
  IconTool,
  IconFile,
  IconSparkle,
  IconConversation,
  IconArrowLeft,
  IconChevronRight,
} from '../../components/common/Icons'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import {
  searchSettings,
  settingRoute,
  type SettingHit,
} from '../../components/settings/settings-search'
import { useCommandStore } from '../../stores/command-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useThemeStore } from '../../stores/theme-store'
import { useAgentStore } from '../../stores/agent-store'
import { currentTabWorkspace } from '../../stores/tab-store'
import { openDefaultBrowserTab } from '../web-resources/open-default-browser-tab'
import { useCommandShortcutLabel } from '../shortcuts/use-command-shortcut-label'
import { selectedProjectConversation } from '../agent-conversations/project-conversations'
import { visitConversation } from '../agent-conversations/visit-conversation'
import { useAgentSkills, installAgentSkill } from '../agent-skills/use-agent-skills'
import { closeSearch, updateSearch, useSearchStore } from './search-store'
import {
  externalUrl,
  matches,
  parseSource,
  sources,
  sourceIds,
  type Source,
  type SearchRow,
} from './search-model'
import type { McpListing } from '@shared/mcp-directory'
import {
  CopyValue,
  MarketDetail,
  MarketIcon,
  MarketBar,
  marketBadge,
  TransportLabels,
  useMarket,
} from './mcp-market'
import { useLocalResults } from './local-results'
import './global-search.css'

const icons = {
  local: IconFolder,
  settings: IconSettings,
  mcp: IconTool,
  skills: IconSparkle,
  google: IconGlobe,
  github: IconGlobe,
  arxiv: IconFile,
}
const placeholders = {
  local: '搜索文件、代码、会话和设置，或输入 @ 切换来源',
  settings: '搜索设置名称或配置键，如字体大小、editorFontSize',
  mcp: '搜索 MCP 服务、作者或功能，如浏览器、GitHub',
  skills: '搜索开源 Skills，如论文精读、代码审查、写作',
  google: '搜索网页',
  github: '搜索 GitHub 仓库',
  arxiv: '搜索论文、作者或关键词',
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
  return open ? <SearchDialog key={generation} /> : null
}

async function openUrl(initialUrl: string, title: string) {
  useAppPageStore.getState().showWorkbench()
  const result = await openDefaultBrowserTab(currentTabWorkspace(), { initialUrl, title })
  if (!result.tabId) throw Error(result.error ?? '无法打开浏览器')
}

function SearchDialog() {
  const { source, query, all, index } = useSearchStore()
  const input = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const previous = useRef(document.activeElement)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [detail, setDetail] = useState('')
  const servers = useMcpServers()
  const [serverError, setServerError] = useState('')
  const { skills, error: skillsError } = useAgentSkills()
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const chat = useAgentStore((s) => selectedProjectConversation(s, workspace))
  const target =
    workspace.kind === 'local' && chat && !isOwnerConversationId(chat.id) ? chat : undefined
  const settings = useSettingsStore((s) => s.settings)
  const theme = useThemeStore((s) => s.theme)
  const q = query.trim()
  const local = useLocalResults(source === 'local', q, all)
  const [selection, setSelection] = useState<McpListing>()
  const mcp = source === 'mcp' && detail ? selection : undefined
  const pickingSource =
    q.startsWith('@') &&
    !q.includes(' ') &&
    (!['mcp', 'skills'].includes(source) ||
      sourceIds.some((id) => id.startsWith(q.slice(1).toLowerCase())))
  const showMarket = (source === 'mcp' || source === 'skills') && !pickingSource
  const openSettings = (route: string) =>
    void perform(() => useAppPageStore.getState().openSettings(route))
  const skill =
    source === 'skills' ? skillCatalog.find((item) => item.skillId === detail) : undefined
  const installed = (id: string) =>
    skills.some((item) => item.skillId === id && item.available && item.version === 1)
  const market = useMarket(source, q, servers, installed)
  const community =
    source === 'skills' && detail ? market.online.skills.find((i) => i.id === detail) : undefined
  const mounted = (id: string) =>
    target?.mountedSkills.some((item) => item.skillId === id && item.version === 1)
  const url = externalUrl(source, q)
  const web = ['google', 'arxiv', 'github'].includes(source)
  const Icon = source === 'local' ? IconSearch : icons[source]
  const dismiss = () => {
    closeSearch()
    if (previous.current instanceof HTMLElement) previous.current.focus()
  }
  const back = () => {
    setDetail('')
    setError('')
    input.current?.focus()
  }
  function searchOnline() {
    if (!q || market.online.loading || busy) return
    back()
    market.search()
  }
  useEscapeDismiss(true, detail ? back : dismiss)
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])
  useEffect(() => {
    if (source !== 'mcp') return
    let active = true
    setServerError('')
    void refreshMcp().catch((cause) => {
      if (active) setServerError(String(cause))
    })
    return () => {
      active = false
    }
  }, [source, workspace])

  function choose(next: Source, value = query) {
    updateSearch({ source: next, query: value, index: 0 })
    back()
  }
  function edit(value: string) {
    const parsed = parseSource(value)
    choose(parsed?.source ?? source, parsed?.query ?? value)
  }
  function settingsRow(item: SettingHit): SearchRow {
    const key = item.key
    const current =
      key === 'theme' ? theme : key && key !== 'externalMcp' ? settings[key] : undefined
    return {
      id: settingRoute(item),
      kind: 'Studio 设置',
      title: item.label,
      description: [item.description, key].filter(Boolean).join('  ·  '),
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
  function getRows(): SearchRow[] {
    if (pickingSource)
      return sourceIds
        .filter((id) => id.startsWith(q.slice(1).toLowerCase()))
        .map((id) => ({
          id,
          kind: '搜索来源',
          title: sources[id],
          description: '@' + id,
          action: () => choose(id, ''),
        }))
    if (source === 'settings') return searchSettings(q).map(settingsRow)
    if (source === 'mcp')
      return market.entries.map((item) => ({
        id: item.id,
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
        badge: marketBadge(item, servers, market.runners),
        action: () => {
          setSelection(item)
          setDetail(item.id)
        },
      }))
    if (source === 'skills')
      return [
        ...market.bundled.map((item) => ({
          id: item.skillId,
          title: item.label,
          kind: item.skillId,
          description: 'CCLink Studio  ·  ' + item.description,
          badge: mounted(item.skillId) ? '已挂载' : installed(item.skillId) ? '已安装' : '未安装',
          action: () => setDetail(item.skillId),
        })),
        ...market.community.map((item) => ({
          id: item.id,
          title: item.label,
          kind: item.repo,
          provider: providerNames.skills,
          description:
            item.installs === undefined
              ? item.id
              : item.installs.toLocaleString() + ' 次安装 · ' + item.id,
          badge: '未知许可',
          action: () => setDetail(item.id),
        })),
      ]
    if (web)
      return url
        ? [
            {
              id: 'web',
              title: '在 ' + sources[source] + ' 搜索「' + q + '」',
              kind: '外部搜索',
              description: new URL(url).hostname + '  ·  确认后在 Studio 浏览器打开，仅提交关键词',
              action: () => openUrl(url, sources[source] + ' · ' + q),
            },
          ]
        : []
    if (!q) return local.rows
    const extra: SearchRow[] = []
    for (const id of ['mcp', 'skills'] as const) {
      if (matches(q, sources[id], id === 'skills' ? '技能' : '工具服务'))
        extra.push({
          id,
          kind: '广场',
          title: sources[id],
          description: placeholders[id],
          action: () => choose(id, ''),
        })
    }
    const hits = searchSettings(q).map(settingsRow)
    return [
      ...extra,
      ...hits.filter((hit) => hit.id.startsWith('search:') && !hit.id.includes('/')).slice(0, 3),
      ...local.rows,
      ...hits.filter((hit) => hit.id.includes('/')).slice(0, 6),
    ]
  }
  const rows = getRows()
  const active = Math.min(index, Math.max(0, rows.length - 1))
  const current = rows[active]
  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [active, detail, current?.id])
  useEffect(() => {
    if (detail) dialog.current?.querySelector<HTMLElement>('.gs-back')?.focus()
  }, [detail])

  async function perform(action: SearchRow['action'], leave = true) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await action()
      if (leave) closeSearch()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }
  function select(at: number) {
    const row = rows[at]
    if (!row || busy) return
    updateSearch({ index: at })
    const leave =
      row.kind !== '搜索来源' && row.kind !== '广场' && source !== 'mcp' && source !== 'skills'
    void perform(row.action, leave)
  }
  const hint =
    error ||
    (source === 'local'
      ? local.hint
      : source === 'skills'
        ? skillsError
        : source === 'mcp'
          ? serverError
          : '')
  const context =
    source === 'skills'
      ? '目标会话 · ' + (target?.title ?? '未选择本地会话')
      : source === 'local' && !q
        ? '最近访问'
        : web
          ? '按回车确认搜索'
          : sources[source]
  return (
    <div
      className="gs-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) dismiss()
      }}
    >
      <div
        ref={dialog}
        className={showMarket ? 'gs-panel mm-panel' : 'gs-panel'}
        role="dialog"
        aria-modal="true"
        aria-label="全局搜索"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (event.key === 'Tab') {
            const nodes = Array.from(
              dialog.current!.querySelectorAll<HTMLElement>(
                'input,button:not(:disabled):not([tabindex="-1"])',
              ),
            )
            if (event.shiftKey && event.target === nodes[0]) {
              event.preventDefault()
              nodes.at(-1)?.focus()
            } else if (!event.shiftKey && event.target === nodes.at(-1)) {
              event.preventDefault()
              nodes[0]?.focus()
            }
          }
          if (showMarket && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            event.stopPropagation()
            if (!event.repeat) searchOnline()
            return
          }
          if (detail || event.target !== input.current) return
          if (event.key === 'Enter') {
            event.preventDefault()
            select(active)
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (rows.length)
              updateSearch({
                index: (active + rows.length + (event.key === 'ArrowDown' ? 1 : -1)) % rows.length,
              })
          } else if (event.key === 'Backspace' && !query && source !== 'local') {
            event.preventDefault()
            choose('local')
          }
        }}
      >
        <div className="gs-input">
          <Icon size={17} />
          {source !== 'local' && (
            <button className="gs-prefix" onClick={() => choose('local')} aria-label="返回本地搜索">
              @{source} ×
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
            placeholder={placeholders[source]}
            value={query}
            onChange={(e) => edit(e.target.value)}
          />
          {showMarket && q && (
            <button className="gs-link" aria-label="清空关键词" onClick={() => choose(source, '')}>
              ×
            </button>
          )}
          {showMarket && (
            <button
              className="mm-search"
              aria-label="在线搜索"
              title={'向 ' + market.online.destination + ' 发送搜索词'}
              disabled={!q || busy || market.online.loading}
              onClick={searchOnline}
            >
              {market.online.loading ? '搜索中…' : '在线搜索'}
              <kbd>{isMacPlatform(navigator.platform) ? '⌘↵' : 'Ctrl+↵'}</kbd>
            </button>
          )}
          <button className="gs-esc" onClick={dismiss} aria-label="关闭全局搜索">
            ESC
          </button>
        </div>
        <nav aria-label="搜索来源">
          {sourceIds.map((id) => {
            const Glyph = icons[id]
            return (
              <button
                key={id}
                aria-pressed={source === id}
                title={'@' + id + ' + 空格'}
                onClick={() => choose(id)}
              >
                <Glyph size={14} />
                {sources[id]}
              </button>
            )
          })}
        </nav>
        {hint && (
          <div className="gs-notice" role="status">
            {hint}
          </div>
        )}
        {mcp || skill || community ? (
          <div className="gs-detail" key={detail}>
            <button className="gs-back" onClick={back}>
              <IconArrowLeft size={14} />
              返回列表
            </button>
            <h2>
              {mcp?.label ?? skill?.label ?? community?.label}{' '}
              <code>{mcp?.serverId ? mcp.options[0]?.transport : detail}</code>
              {(community || mcp?.source === 'registry' || mcp?.source === 'github') && (
                <CopyValue value={detail} label="复制标识" />
              )}
            </h2>
            {community ? (
              <>
                <p>来源　skills.sh · {community.repo}</p>
                <p>安装量　{community.installs?.toLocaleString() ?? '未提供'}　·　开源许可未核实</p>
                <p>请在来源页核对作者、许可和使用要求。查看详情不会安装或挂载技能。</p>
                <button
                  className="gs-primary"
                  onClick={() =>
                    void perform(() =>
                      openUrl('https://skills.sh/' + community.id, community.label),
                    )
                  }
                >
                  查看 skills.sh 原页 ↗
                </button>
                <button
                  className="gs-link"
                  onClick={() =>
                    void perform(() =>
                      openUrl('https://github.com/' + community.repo, community.repo),
                    )
                  }
                >
                  查看 GitHub 仓库 ↗
                </button>
              </>
            ) : (
              <p>{mcp?.description ?? skill?.description}</p>
            )}
            {mcp && (
              <MarketDetail
                entry={mcp}
                servers={servers}
                runners={market.runners}
                busy={busy}
                open={(url) => void perform(() => openUrl(url, mcp.label))}
                settings={openSettings}
                toggle={(server) => void perform(() => toggleMcp(server), false)}
              />
            )}
            {skill && (
              <>
                <p>
                  来源　
                  <button
                    className="gs-link"
                    onClick={() =>
                      void perform(() =>
                        openUrl(
                          'https://github.com/AwsomeName/cclink-studio/tree/main/src/shared/skills/' +
                            detail,
                          skill.label,
                        ),
                      )
                    }
                  >
                    CCLink Studio ↗
                  </button>
                  　GPL-3.0-only · v{skill.version}
                </p>
                <p>需要　{skill.tools}</p>
                <pre>{skill.markdown}</pre>
                <p>
                  {installed(detail) ? '已安装' : '随 Studio 提供，安装到本机'} ·{' '}
                  {target ? '当前会话「' + target.title + '」' : '请先打开本地项目的普通会话'}
                  。挂载后下次发送时生效。
                </p>
                {!installed(detail) ? (
                  <button
                    className="gs-primary"
                    disabled={busy}
                    onClick={() => void perform(() => installAgentSkill(detail), false)}
                  >
                    安装到本机
                  </button>
                ) : (
                  <>
                    <button
                      className="gs-primary"
                      disabled={busy || !target || target.loading}
                      onClick={() =>
                        void perform(async () => {
                          const state = useAgentStore.getState()
                          if (
                            !target ||
                            target.id !==
                              selectedProjectConversation(
                                state,
                                useWorkspaceStore.getState().activeWorkspaceRef,
                              )?.id
                          )
                            throw Error('当前会话已切换')
                          const change = mounted(detail)
                            ? state.removeMountedSkill
                            : state.addMountedSkill
                          if (
                            !(await change({ skillId: detail, version: skill.version }, target.id))
                          )
                            throw Error('未能保存会话配置')
                        }, false)
                      }
                    >
                      {mounted(detail) ? '从当前会话移除' : '挂载到当前会话'}
                    </button>
                    {target && (
                      <button
                        className="gs-link"
                        onClick={() => void perform(() => visitConversation(target.id))}
                      >
                        查看当前会话
                      </button>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        ) : (
          <>
            {showMarket ? (
              <MarketBar
                market={market}
                context={context}
                focus={() => input.current?.focus()}
                manage={() => openSettings('search:externalMcp')}
              />
            ) : (
              <div className="gs-heading">
                <span>{context}</span>
                <span>{rows.length} 项</span>
                {source === 'local' && (
                  <div className="gs-scope">
                    <button
                      aria-pressed={!all}
                      onClick={() => {
                        updateSearch({ all: false, index: 0 })
                        back()
                      }}
                    >
                      当前 · {local.project}
                    </button>
                    <button
                      aria-pressed={all}
                      onClick={() => {
                        updateSearch({ all: true, index: 0 })
                        back()
                      }}
                    >
                      全部本地项目
                    </button>
                  </div>
                )}
              </div>
            )}
            <div
              className="gs-list"
              ref={list}
              id="gs-results"
              role="listbox"
              aria-label="搜索结果"
            >
              {rows.map((row, i) => {
                const Glyph =
                  row.kind === 'Studio 设置'
                    ? IconSettings
                    : row.kind === '会话'
                      ? IconConversation
                      : source === 'local'
                        ? IconFile
                        : Icon
                return (
                  <button
                    role="option"
                    tabIndex={-1}
                    key={row.id}
                    aria-selected={i === active}
                    id={'gs-' + i}
                    onClick={() => select(i)}
                    onMouseMove={() => {
                      if (active !== i) updateSearch({ index: i })
                    }}
                  >
                    <span className="gs-glyph">
                      {row.mcp ? <MarketIcon entry={row.mcp} /> : <Glyph size={15} />}
                    </span>
                    <span className="gs-copy">
                      <b>
                        {row.title}{' '}
                        {row.mcp ? <TransportLabels entry={row.mcp} /> : <code>{row.kind}</code>}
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
              })}
              {!rows.length && (
                <div className="gs-empty">
                  {showMarket
                    ? market.online.loading || (market.active && market.loading)
                      ? '正在搜索…'
                      : market.oss
                        ? '没有匹配的已核实开源项目，可取消「仅开源」'
                        : market.view === '已添加'
                          ? market.isSkills
                            ? '没有匹配的已安装技能'
                            : '没有匹配的已添加服务'
                          : market.view === '精选'
                            ? '精选中没有匹配项，请切换到「全部」或在线搜索'
                            : market.online.searched
                              ? '没有匹配项，请更换关键词或筛选条件'
                              : '没有匹配项，请更换关键词或在线搜索'
                    : web && !q
                      ? '输入关键词，按回车在 ' + sources[source] + ' 搜索'
                      : !q
                        ? '输入关键词开始搜索'
                        : local.hint.startsWith('正在') && source === 'local'
                          ? '正在搜索…'
                          : '没有匹配项，请更换关键词或搜索来源'}
                  {showMarket && q && !market.online.loading && !market.online.searched && (
                    <div className="mm-row mm-more">
                      <button className="gs-link" onClick={searchOnline}>
                        在线搜索「{q.slice(0, 35)}
                        {q.length > 35 ? '…' : ''}」
                      </button>
                      <button
                        className="gs-link"
                        onClick={() => {
                          market.setView('精选')
                          choose(source, '')
                        }}
                      >
                        清空查看精选
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
            {showMarket &&
              market.view === '全部' &&
              (market.hasMore || market.online.more.length > 0) && (
                <div className="mm-row mm-more">
                  {market.hasMore && (
                    <button
                      className="gs-link"
                      disabled={market.paging}
                      onClick={() => void market.more()}
                    >
                      加载更多本地结果
                    </button>
                  )}
                  {market.online.more.map((kind) => (
                    <button
                      key={kind}
                      className="gs-link"
                      disabled={market.online.loading}
                      onClick={() => void market.online.search(kind)}
                    >
                      更多 {providerNames[kind]} 结果
                    </button>
                  ))}
                </div>
              )}
          </>
        )}
        <footer>
          <span>
            {detail
              ? 'Esc 返回列表'
              : '↑ ↓ 选择　 ↵ ' +
                (source === 'mcp' || source === 'skills' ? '查看详情' : '打开') +
                '　 Esc 关闭'}
          </span>
          <span>
            {busy
              ? '处理中…'
              : web
                ? '确认后联网'
                : showMarket && market.active
                  ? workspace.kind === 'local'
                    ? '当前项目 · ' + workspace.path.split(/[\\/]/).pop()
                    : '仅普通本地项目可启用'
                  : '@来源 + 空格切换'}
          </span>
        </footer>
      </div>
    </div>
  )
}
