import { useEffect, useRef, useState } from 'react'
import { hubRepo, type HubOverview, type HubAction } from '@shared/project-hub'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import {
  IconArrowLeft,
  IconBranch,
  IconRefresh,
  IconSearch,
  IconSettings,
} from '../../components/common/Icons'
import { useAppPageStore } from '../../stores/app-page-store'
import { useToastStore } from '../../components/common/Toast'
import { dateTime, projectCards, type BoardCard } from './board-model'
import { HubDetails, coverUrl } from './HubDetails'
import './project-hub.css'

type Load = (action: HubAction) => Promise<void>
function Sources({ data, load, busy }: { data: HubOverview | null; load: Load; busy: boolean }) {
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
        已登录本机 GitHub CLI（gh）即可读取项目资料和各仓库的提交，无需下载源码。若 Studio 已配置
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
          {data.issues.map((i, j) => (
            <p className="hub-warning" key={j}>
              {i}
            </p>
          ))}
          {Object.values(data.histories).map((h) => (
            <div key={h.repo} className="hub-source-row">
              {h.repo}
              <small>
                {h.error} {h.checkedAt ? dateTime(h.checkedAt) : '未读取'}
              </small>
            </div>
          ))}
        </>
      )}
    </div>
  )
}
function Board({
  data,
  busy,
  load,
  settings,
}: {
  data: HubOverview
  busy: boolean
  load: Load
  settings: () => void
}) {
  const key = 'studio.project-board.archive.' + (data.repository ?? data.directory)
  const [archive, setArchive] = useState<Record<string, boolean>>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? '{}')
      if (v && typeof v === 'object' && !Array.isArray(v)) return v
    } catch {
      /* Storage can be disabled. */
    }
    return {}
  })
  const [archived, setArchived] = useState(false)
  const [search, setSearch] = useState('')
  const [id, select] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const scroll = useRef(0)
  const cards = projectCards(data)
  const project = cards.find((p) => p.id === id)
  const hidden = (p: BoardCard) => (typeof archive[p.id] === 'boolean' ? archive[p.id] : p.archived)
  const count = cards.filter(hidden).length
  const visible = cards.filter(
    (p) =>
      hidden(p) === archived &&
      [p.id, p.repo, p.name, p.description, p.scope]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  function back() {
    select('')
    requestAnimationFrame(() => {
      if (list.current) {
        list.current.scrollTop = scroll.current
        list.current
          .querySelector<HTMLElement>('[data-selected=true]')
          ?.focus({ preventScroll: true })
      }
    })
  }
  const [last, remember] = useState('')
  function move(p: BoardCard) {
    const next = { ...archive, [p.id]: !hidden(p) }
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      useToastStore.getState().show('无法保存本机归档偏好', 'error')
      return
    }
    setArchive(next)
    back()
    useToastStore.getState().show(p.name + (hidden(p) ? ' 已恢复' : ' 已归档到本机列表'), 'info')
  }
  const failures = Object.values(data.histories).filter((h) => h.error)
  const status = data.offline
    ? '离线快照'
    : data.cliLogin
      ? 'GitHub CLI · ' + data.cliLogin
      : data.repository
        ? 'GitHub · Studio'
        : '本机目录 · 含未提交内容'
  const refresh = (
    <button
      className="hub-btn"
      aria-label="刷新"
      title="刷新"
      disabled={busy}
      onClick={() => void load('refresh')}
    >
      <IconRefresh size={18} />
    </button>
  )
  return (
    <div className="hub-view" ref={list} key={project?.id ?? 'board'}>
      <header className="hub-flex hub-crumb">
        {project ? (
          <>
            <button onClick={back}>
              <IconArrowLeft />
              项目看板
            </button>{' '}
            / <span>{project.name}</span>
            <div className="hub-grow" />
            {refresh}
          </>
        ) : (
          <>
            <button onClick={settings} title={data.repository ?? data.directory}>
              {data.catalog?.title ?? data.repository?.split('/')[0] ?? '本机'}　/　
              <IconBranch />
              {data.repository?.split('/')[1] ?? data.directory.split(/[/\\]/).pop()}
            </button>
            <div className="hub-grow" />
          </>
        )}
        <button onClick={() => useAppPageStore.getState().showWorkbench()}>返回工作台</button>
        <button aria-label="数据来源" title="数据来源" onClick={settings}>
          <IconSettings size={18} />
        </button>
      </header>
      {project ? (
        <HubDetails p={project} data={data} archived={hidden(project)} move={() => move(project)} />
      ) : (
        <>
          <div className="hub-flex hub-toolbar">
            <h1>项目看板</h1>
            <button className="hub-btn" aria-pressed={!archived} onClick={() => setArchived(false)}>
              全部 {cards.length - count}
            </button>
            <button className="hub-btn" aria-pressed={archived} onClick={() => setArchived(true)}>
              已归档 {count}
            </button>
            <div className="hub-grow" />
            <label>
              <IconSearch size={18} />
              <input
                type="search"
                aria-label="搜索项目"
                placeholder="搜索项目"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            {refresh}
          </div>
          <div className="hub-grid">
            {visible.map((p) => {
              const head = p.commits[0]
              const summary =
                head?.summary ??
                (!p.repo
                  ? '待登记 GitHub 地址'
                  : !data.repository
                    ? '本机目录 · 未连接 GitHub'
                    : (p.history?.error ?? '暂无提交'))
              return (
                <button
                  type="button"
                  className="hub-card"
                  key={p.id}
                  data-selected={last === p.id}
                  onClick={() => {
                    scroll.current = list.current?.scrollTop ?? 0
                    remember(p.id)
                    select(p.id)
                  }}
                >
                  <img alt="" src={coverUrl(p)} />
                  {p.unconfirmed && <small className="hub-flag">日记关联</small>}
                  <span className="hub-copy">
                    <strong>
                      <span>{p.name}</span>↗
                    </strong>
                    <span title={p.scope}>{p.description}</span>
                    <span title={head?.title ?? summary}>{summary}</span>
                    <small>
                      <IconBranch size={15} />
                      <code>{head?.sha.slice(0, 7) ?? '—'}</code>
                      <span className="hub-grow" />
                      {p.history?.error && (
                        <em title={p.history.error}>{head ? '缓存' : '读取失败'}</em>
                      )}
                      {head && (
                        <time title={dateTime(head.date) + ' 北京时间'}>
                          {dateTime(head.date).slice(5).replace('-', '/')}
                        </time>
                      )}
                    </small>
                  </span>
                </button>
              )
            })}
          </div>
          {!visible.length && (
            <p className="hub-blank">
              {search ? '没有匹配的项目' : archived ? '没有已归档项目' : '没有在列项目'}
            </p>
          )}
        </>
      )}
      <footer className="hub-flex">
        <IconBranch />
        {data.repository ? '最近提交 · 默认分支' : '本地只读'}
        <div className="hub-grow" />
        <button
          className={data.offline || data.issues.length || failures.length ? 'hub-warning' : ''}
          onClick={settings}
        >
          {busy
            ? '刷新中…'
            : data.offline
              ? '查看离线原因'
              : failures.length
                ? failures.length + ' 个仓库失败'
                : data.issues.length
                  ? data.issues.length + ' 个读取提示'
                  : ''}
          <span>
            {status} · {dateTime(data.readAt)}
          </span>
        </button>
      </footer>
    </div>
  )
}

export function ProjectHub(): React.ReactElement {
  useFloatingSurfaceRegistration(true)
  const [data, setData] = useState<HubOverview | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [show, setShow] = useState(false)
  const request = useRef(0)
  async function load(action: HubAction) {
    const id = ++request.current
    setBusy(true)
    setError('')
    try {
      const next = await window.cclinkStudio.workspaceState.hubOverview(action)
      if (id !== request.current || !next) return
      setData(next)
      if (action === 'read' && next.offline) {
        await load('refresh')
        return
      }
      if (action === 'choose' || typeof action === 'object') setShow(false)
    } catch (e) {
      if (id === request.current) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (id === request.current) setBusy(false)
    }
  }
  useEffect(() => {
    const timer = setTimeout(() => void load('read'), 0)
    return () => {
      clearTimeout(timer)
      request.current++
    }
  }, [])
  return (
    <section className="project-hub" aria-label="项目管理">
      {data && (
        <div className="hub-frame" hidden={show}>
          <Board
            data={data}
            busy={busy}
            key={data.repository ?? data.directory}
            load={load}
            settings={() => setShow(true)}
          />
        </div>
      )}
      {(!data || show) && (
        <div className="hub-view">
          <header className="hub-flex hub-crumb">
            <button
              onClick={() => {
                setError('')
                if (data) setShow(false)
                else useAppPageStore.getState().showWorkbench()
              }}
            >
              <IconArrowLeft />
              {data ? '项目看板' : '返回工作台'}
            </button>
          </header>
          {!data && busy ? (
            <p className="hub-blank">正在读取项目登记…</p>
          ) : (
            <Sources data={data} load={load} busy={busy} />
          )}
        </div>
      )}
      {error && (
        <button className="hub-error" role="alert" onClick={() => setError('')}>
          {error} {data ? '保留上次读取结果。' : ''} ×
        </button>
      )}
    </section>
  )
}
