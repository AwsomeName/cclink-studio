import { HubExplorer } from './HubExplorer'
import { ActivityFilesIcon } from '../../components/activity-bar/activity-bar-icons'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { useRef, useState } from 'react'
import { hubRepo, type HubOverview, type HubAction } from '@shared/project-hub'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { ProjectSessionsDock } from '../agent-conversations/project-sessions-dock'
import { useHub } from './hub-context'
import { CompanyCounts } from './ProjectCards'
import { ResearchPage, pageName } from './ResearchPages'
import {
  IconArrowLeft,
  IconBranch,
  IconCloudDownload,
  IconHistory,
  IconRefresh,
  IconSearch,
  IconProjects,
  IconChevronRight,
  IconChevronDown,
  IconList,
  IconFile,
  IconFolder,
  IconCube,
  IconHome,
  IconDatabase,
  IconNewspaper,
  IconClose,
  IconSettings,
} from '../../components/common/Icons'
import { useAppPageStore } from '../../stores/app-page-store'

import { dateTime } from './board-model'

import './project-hub.css'

type Load = (action: HubAction) => Promise<void>
function Sources({ data, load, busy }: { data: HubOverview | null; load: Load; busy: boolean }) {
  const { research } = useHub()
  const [value, setValue] = useState(data?.repository ?? data?.catalog?.repository ?? '')
  const repo = value
    .trim()
    .replace(/^https:\/\/github\.com\//i, '')
    .replace(/\/$/, '')
    .replace(/\.git$/, '')
  const valid = hubRepo.safeParse(repo).success
  return (
    <div className="hub-panel hub-sources">
      <h2>汇总仓库</h2>
      <p>
        只读取汇总仓库的资料，不查询各项目仓库。可使用本机 GitHub CLI（gh）登录。若 Studio 已配置
        GitHub Token，将优先使用该连接。
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (valid && !busy) void load({ connect: repo })
        }}
      >
        <input
          aria-label="GitHub 汇总仓库"
          placeholder="https://github.com/owner/repo"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button className="hub-primary" disabled={busy || !valid}>
          连接 GitHub
        </button>
      </form>
      <div className="hub-flex">
        <button
          className="hub-btn"
          onClick={() => useAppPageStore.getState().openSettings('connections:github')}
        >
          设置 GitHub 连接
        </button>
        <button className="hub-btn" disabled={busy} onClick={() => void load('choose')}>
          选择汇总目录
        </button>
      </div>
      <p>本地目录只读取文件，包含未提交内容。切换来源前会校验 projects/registry.json。</p>
      {data && (
        <>
          <h3>当前来源</h3>
          {data.cliLogin && <p>GitHub CLI · {data.cliLogin}</p>}
          <p>
            {data.repository ?? data.directory} ·{' '}
            {data.offline ? '离线快照' : data.repository ? '已同步' : '本地预览'} ·
            {dateTime(data.readAt)}（北京时间）
            {data.revision && (
              <>
                <br />
                <code>{data.revision}</code>
              </>
            )}
          </p>
          {[...data.issues, ...(research?.issues ?? [])].map((i, j) => (
            <p className="hub-warning" key={j}>
              {i}
            </p>
          ))}
          {research && <CompanyCounts r={research} />}
        </>
      )}
    </div>
  )
}
function Tree({
  title,
  children,
  open,
  toggle,
  count,
}: {
  title: string
  children: React.ReactNode
  open: boolean
  toggle: () => void
  count?: number
}) {
  return (
    <div className="hub-tree">
      <button aria-expanded={open} onClick={toggle}>
        {open ? <IconChevronDown /> : <IconChevronRight />}
        {title}
        {count !== undefined && <small className="hub-nav-count">{count}</small>}
      </button>
      {open && <div>{children}</div>}
    </div>
  )
}
function HubTools() {
  const { mode, setMode, go, research, setShow, busy, syncing, load } = useHub()
  const syncHint = research?.data.repository
    ? '从 GitHub 同步汇总仓库 · 只读'
    : research
      ? '当前为本机目录，请使用下方刷新'
      : '请先连接 GitHub 汇总仓库'
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const actions = [
    { id: 'home', name: '首页', icon: <IconHome /> },
    { id: 'projects', name: '项目', icon: <IconProjects /> },
    { id: 'files', name: '文件', icon: <ActivityFilesIcon /> },
    { id: 'search', name: '搜索', icon: <IconSearch /> },
    { id: 'sync', name: '同步', icon: <IconCloudDownload /> },
    { id: 'more', name: '更多', icon: <span aria-hidden>•••</span> },
  ] as const
  return (
    <nav className="activity-bar hub-tools" aria-label="项目管理工具">
      <div className="activity-grid">
        {actions.map(({ id, name, icon }) => (
          <button
            key={id}
            className={
              'activity-bar-icon' +
              (id === 'sync' ? ' hub-sync' : '') +
              ((open ? id === 'more' : id === mode) ? ' active' : '')
            }
            ref={id === 'more' ? anchor : undefined}
            aria-label={name}
            aria-busy={id === 'sync' ? syncing : undefined}
            title={id === 'sync' ? syncHint : undefined}
            aria-expanded={id === 'more' ? open : undefined}
            disabled={
              id === 'sync'
                ? busy || !research?.data.repository
                : !research && (id === 'files' || id === 'search')
            }
            aria-pressed={id !== 'home' && id !== 'more' && id !== 'sync' ? mode === id : undefined}
            onClick={() => {
              if (id === 'more') {
                setOpen(!open)
                return
              }
              setOpen(false)
              if (id === 'sync') {
                void load('sync')
              } else if (id === 'home') {
                go('home')
                setMode('projects')
              } else setMode(id)
            }}
          >
            {icon}
            <span className="activity-bar-label">{id === 'sync' && syncing ? '同步中' : name}</span>
          </button>
        ))}
      </div>
      <FloatingSurface
        open={open}
        anchorRef={anchor}
        placement="bottom-end"
        onRequestClose={() => setOpen(false)}
        className="activity-popup hub-tools-menu"
      >
        {research && (
          <>
            <button
              onClick={() => {
                go('history')
                setOpen(false)
              }}
            >
              <IconHistory />
              Git 历史
            </button>
            <button
              onClick={() => {
                go('repos')
                setOpen(false)
              }}
            >
              <IconBranch />
              仓库列表
            </button>
            <button
              onClick={() => {
                go('file:projects/registry.json')
                setOpen(false)
              }}
            >
              <IconFile />
              项目登记表
            </button>
          </>
        )}
        <button
          onClick={() => {
            setShow(true)
            setOpen(false)
          }}
        >
          <IconSettings />
          数据来源
        </button>
      </FloatingSurface>
    </nav>
  )
}
function HubNavigation() {
  const { research: r, route, go, hidden, mode, projects, busy, refreshHint, load } = useHub()
  const [expanded, setExpanded] = useState(['产品矩阵', '研发管理'])
  function group(title: string) {
    return {
      title,
      open: expanded.includes(title),
      toggle: () =>
        setExpanded((prev) =>
          prev.includes(title) ? prev.filter((t) => t !== title) : [...prev, title],
        ),
    }
  }
  function row(dest: string, label: string, icon = <IconFile />) {
    return (
      <button
        key={dest}
        data-route={dest}
        title={label}
        onClick={() => go(dest)}
        aria-current={route === dest ? 'page' : undefined}
      >
        {icon}
        <span>{label}</span>
      </button>
    )
  }
  return (
    <div className="hub-nav" hidden={mode !== 'projects'}>
      <header>
        <IconProjects />
        项目管理
        <span className="hub-grow" />
        {r && (
          <>
            <button aria-label="全部折叠" title="全部折叠" onClick={() => setExpanded([])}>
              ⊟
            </button>
            <button
              aria-label="刷新项目"
              title={'刷新项目 · ' + refreshHint}
              disabled={busy}
              onClick={() => void load('refresh')}
            >
              <IconRefresh />
            </button>
          </>
        )}
        <button
          disabled={!r}
          title="查找项目"
          aria-label="查找项目"
          onClick={() => {
            projects.clear()
            go('projects')
            requestAnimationFrame(() =>
              document.querySelector<HTMLInputElement>('.hub-search input')?.focus(),
            )
          }}
        >
          <IconSearch />
        </button>
      </header>
      {r && (
        <>
          <div className="hub-tree-body">
            {row('home', '研发总览', <IconHome />)}
            {r.groups.length ? (
              <Tree {...group('产品矩阵')} count={r.groups.length}>
                {r.groups.map((g) => row('product:' + g.id, g.name, <IconCube />))}
              </Tree>
            ) : (
              row('products', '产品矩阵', <IconCube />)
            )}
            {r.services.some((p) => !hidden(p)) && (
              <Tree {...group('公共服务')} count={r.services.filter((p) => !hidden(p)).length}>
                {r.services
                  .filter((p) => !hidden(p))
                  .map((p) => row('project:' + p.id, p.name, <IconDatabase />))}
              </Tree>
            )}
            <Tree {...group('研发项目')} count={r.projects.filter((p) => !hidden(p)).length}>
              {row('projects', '全部项目', <IconProjects />)}
              {r.projects
                .filter((p) => !hidden(p))
                .map((p) => row('project:' + p.id, p.name, <IconFolder />))}
            </Tree>
            <Tree {...group('研发管理')}>
              {['daily', 'plans', 'changes', 'contracts'].map((id) =>
                row(id, pageName(r, id), <IconList />),
              )}
            </Tree>
            {row('knowledge', '研发知识库', <IconFolder />)}
            {row('marketing', '市场宣发入口', <IconNewspaper />)}
          </div>
        </>
      )}
    </div>
  )
}

export function HubSidebar() {
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const { source, research, setShow } = useHub()
  return (
    <div className="hub-left-layout">
      <aside className="hub-sidebar" aria-label="研发导览">
        <HubTools />
        <HubNavigation key={source} />
        {research && <HubExplorer key={'tree:' + source} r={research} />}
      </aside>
      {source && workspace.kind !== 'remote' && (
        <ProjectSessionsDock
          key={JSON.stringify([workspaceRefKey(workspace), source])}
          workspace={workspace}
          hubSource={source}
          hasPanel
          defaultExpanded
          revealChatLayout={() => {}}
        />
      )}
      <footer>
        <button title={source} onClick={() => setShow(true)}>
          <IconSettings />
          项目设置<small className="hub-nav-count">{source?.split('/').at(-1)}</small>
          <IconChevronRight />
        </button>
      </footer>
    </div>
  )
}

export function ProjectHub() {
  const {
    research: r,
    busy,
    syncing,
    refreshHint,
    error,
    setError,
    show,
    setShow,
    load,
    go,
    back,
    path,
    route,
  } = useHub()
  const data = r?.data
  const exit = () => useAppPageStore.getState().showWorkbench()
  const count = (data?.issues.length ?? 0) + (r?.issues.length ?? 0)
  const status = data?.offline
    ? '离线快照'
    : data?.cliLogin
      ? 'GitHub CLI · ' + data.cliLogin
      : data?.repository
        ? 'GitHub · Studio'
        : '本机目录 · 含未提交内容'
  return (
    <section className="project-hub" aria-label="项目管理">
      {!r || show ? (
        <div className="hub-view">
          <header className="hub-flex hub-toolbar">
            <button
              onClick={() => {
                setError('')
                if (data) setShow(false)
                else exit()
              }}
            >
              <IconArrowLeft />
              {data ? '返回' : '返回工作台'}
            </button>
          </header>
          {!data && busy ? (
            <p>正在读取项目登记…</p>
          ) : (
            <Sources data={data ?? null} busy={busy} load={load} />
          )}
        </div>
      ) : (
        <>
          <header className="hub-flex hub-toolbar">
            <div className="hub-tabs">
              {path.slice(-4).map((id) => (
                <button
                  key={id}
                  aria-pressed={id === route}
                  title={pageName(r, id)}
                  onClick={() => go(id)}
                >
                  <span>{pageName(r, id)}</span>
                </button>
              ))}
              {route !== 'home' && (
                <button aria-label="项目看板" title="返回上级" onClick={back}>
                  <IconClose />
                </button>
              )}
            </div>
            <span className="hub-grow" />
            <button title="返回工作台" aria-label="返回工作台" onClick={exit}>
              <IconArrowLeft />
            </button>
            <button aria-label="数据来源" title="数据来源" onClick={() => setShow(true)}>
              <IconSettings />
            </button>
            <button
              aria-label="刷新"
              title={'刷新当前视图 · ' + refreshHint}
              disabled={busy}
              onClick={() => void load('refresh')}
            >
              <IconRefresh />
            </button>
          </header>
          <div className="hub-view" key={route}>
            <ResearchPage r={r} />
          </div>
          <footer className="hub-flex">
            <IconBranch />
            <span className="hub-revision" title={data?.revision}>
              {data?.repository
                ? (data.hubHistory?.branch ? data.hubHistory.branch + ' · ' : '快照 · ') +
                  data.revision?.slice(0, 7)
                : '本地只读'}
            </span>
            <span className="hub-grow" />
            <button
              className={data?.offline || count ? 'hub-warning' : ''}
              onClick={() => setShow(true)}
            >
              {syncing
                ? '同步中…'
                : busy
                  ? '刷新中…'
                  : data?.offline
                    ? '查看离线原因'
                    : count
                      ? count + ' 个读取提示'
                      : ''}
              <span className="hub-transport">{status}</span>
              <time>
                {data?.repository ? '上次同步' : '读取'} {dateTime(r.data.readAt)}
              </time>
            </button>
          </footer>
        </>
      )}
      {error && (
        <button className="hub-error" role="alert" onClick={() => setError('')}>
          {error} {data ? '保留上次读取结果。' : ''} ×
        </button>
      )}
    </section>
  )
}
