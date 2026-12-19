import { useState } from 'react'
import { hubRepo, type HubOverview, type HubAction } from '@shared/project-hub'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { ProjectSessionsDock } from '../agent-conversations/project-sessions-dock'
import { useHub } from './hub-context'
import { ResearchPage, pageName } from './ResearchPages'
import {
  IconArrowLeft,
  IconBranch,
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
            {data.repository ?? data.directory}　{data.revision?.slice(0, 7)}　
            {dateTime(data.readAt)}（北京时间）
          </p>
          {[...data.issues, ...(research?.issues ?? [])].map((i, j) => (
            <p className="hub-warning" key={j}>
              {i}
            </p>
          ))}
          <p>
            {research?.groups.length ?? 0} 个产品 · {data.projects.length} 个登记项目 ·{' '}
            {research?.projects.filter((p) => !p.archived && p.status).length} 份未归档档案 ·{' '}
            {data.projects.filter((p) => p.archived).length} 个归档项目 ·{' '}
            {research?.services.filter((p) => !p.archived).length} 个公共服务
          </p>
        </>
      )}
    </div>
  )
}
function Tree({
  title,
  children,
  expanded = true,
}: {
  title: string
  children: React.ReactNode
  expanded?: boolean
}) {
  const [open, toggle] = useState(expanded)
  return (
    <div className="hub-tree">
      <button aria-expanded={open} onClick={() => toggle(!open)}>
        {open ? <IconChevronDown /> : <IconChevronRight />}
        {title}
      </button>
      {open && <div>{children}</div>}
    </div>
  )
}
function HubNavigation() {
  const { research: r, route, go, hidden, setShow, setPage, setFilter, setSearch } = useHub()
  function row(dest: string, label: string, icon = <IconFile />) {
    return (
      <button
        key={dest}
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
    <aside className="hub-sidebar" aria-label="研发导览">
      <header>
        <IconProjects />
        项目管理
        <span className="hub-grow" />
        <button
          aria-label="查找项目"
          onClick={() => {
            setFilter('all')
            setSearch('')
            setPage(0)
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
              <Tree title="产品矩阵">
                {r.groups.map((g) => row('product:' + g.id, g.name, <IconCube />))}
              </Tree>
            ) : (
              row('products', '产品矩阵', <IconCube />)
            )}
            {r.services.some((p) => !hidden(p)) && (
              <Tree title="公共服务" expanded={false}>
                {r.services
                  .filter((p) => !hidden(p))
                  .map((p) => row('project:' + p.id, p.name, <IconDatabase />))}
              </Tree>
            )}
            {row('marketing', '市场宣发入口', <IconNewspaper />)}
            <Tree title="研发项目">
              {row('projects', '全部项目', <IconProjects />)}
              {r.projects
                .filter((p) => !hidden(p))
                .map((p) => row('project:' + p.id, p.name, <IconFolder />))}
            </Tree>
            <Tree title="研发管理">
              {['daily', 'plans', 'changes', 'contracts'].map((id) =>
                row(id, pageName(r, id), <IconList />),
              )}
            </Tree>
            {row('knowledge', '研发知识库', <IconFolder />)}
            {row('repos', 'Git 仓库', <IconBranch />)}
          </div>
          <footer>
            {row('file:projects/registry.json', '项目登记表')}
            <button title={r.data.repository ?? r.data.directory} onClick={() => setShow(true)}>
              <IconBranch />
              {(r.data.repository ?? r.data.directory).split('/').at(-1)}
            </button>
          </footer>
        </>
      )}
    </aside>
  )
}

export function HubSidebar() {
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const { source } = useHub()
  return (
    <>
      <HubNavigation />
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
    </>
  )
}

export function ProjectHub() {
  const {
    research: r,
    busy,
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
              title="刷新"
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
              {busy
                ? '刷新中…'
                : data?.offline
                  ? '查看离线原因'
                  : count
                    ? count + ' 个读取提示'
                    : ''}
              <span className="hub-transport">{status}</span>
              <time>
                {data?.repository ? '同步' : '读取'} {dateTime(r.data.readAt)}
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
