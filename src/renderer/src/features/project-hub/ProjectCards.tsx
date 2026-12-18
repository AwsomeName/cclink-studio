import { useState } from 'react'
import {
  IconArrowRight,
  IconCheck,
  IconChevronRight,
  IconCircle,
  IconClock,
  IconFolder,
  IconBranch,
  IconDatabase,
  IconCube,
  IconTool,
  IconMonitor,
  IconNewspaper,
  IconCloud,
  IconFiles,
  IconBookmark,
  IconSparkle,
  IconTerminal,
  IconMobile,
  IconSearch,
} from '../../components/common/Icons'
import { useHub, type ProjectFocus } from './hub-context'
import type { Member, Research } from './research-model'
import { visit } from './navigation'

export function ProjectIcon({ p }: { p: Member }) {
  const named = {
    workstation: IconMonitor,
    glasses: IconMobile,
    message: IconMobile,
    terminal: IconTerminal,
    layers: IconFiles,
    key: IconDatabase,
    cloud: IconCloud,
    inbox: IconNewspaper,
    model: IconSparkle,
    chip: IconCube,
    journal: IconBookmark,
  }
  const kind = {
    service: IconDatabase,
    app: IconMonitor,
    tool: IconTool,
    library: IconCube,
    other: IconFolder,
  }
  const Icon = p.cover
    ? named[p.cover]
    : p.status
      ? kind[p.status.kind]
      : p.journal
        ? IconBookmark
        : p.content.files.some((f) => f.startsWith('contracts/' + p.id + '/'))
          ? IconDatabase
          : IconFolder
  return <Icon />
}
export function RepoLink({ p }: { p: Member }) {
  const repo = p.repo
  return repo ? (
    <button
      title={'在浏览器中打开 ' + repo}
      onClick={() => void visit('https://github.com/' + repo, p.name)}
    >
      <IconBranch />
      GitHub
    </button>
  ) : (
    <small>仓库待登记</small>
  )
}
export function Totals({
  p,
  select,
  active,
}: {
  p: Member
  select: (focus: ProjectFocus) => void
  active?: ProjectFocus
}) {
  return (
    <div className={'hub-totals' + (active ? ' hub-band' : '')}>
      {(['done', 'todo', 'risk'] as const).map((key) => (
        <button
          key={key}
          data-count={key}
          aria-pressed={active ? active === key : undefined}
          onClick={() => select(key)}
        >
          {{ done: '已完成', todo: '待办', risk: '风险' }[key]}{' '}
          <b data-empty={!p[key].length}>{p[key].length || '—'}</b>
        </button>
      ))}
    </div>
  )
}
export function ProjectList({ items }: { items: Member[] }) {
  const { go } = useHub()
  return (
    <div className="hub-grid">
      {items.map((p) => {
        const open = (focus: ProjectFocus = '项目概览') => go('project:' + p.id, focus)
        return (
          <article key={p.id} className="hub-card">
            <button className="hub-card-body" onClick={() => open()}>
              <span className="hub-flex hub-card-title" data-tone={p.index % 5}>
                <ProjectIcon p={p} />
                <strong className="hub-grow">{p.name}</strong>
                <span className="hub-stage" data-status={p.stage}>
                  {p.stage}
                </span>
              </span>
              <span className="hub-truncate hub-description" title={p.scope}>
                {p.description}
              </span>
              <span className="hub-flex hub-meta">
                <small>版本　{p.version || '未登记'}</small>
                <small>更新　{p.updated || '—'}</small>
              </span>
              <small>最近进展</small>
              {p.recent.slice(0, 2).map(({ title, source }) => (
                <span key={title} className="hub-point" title={title + ' · ' + source}>
                  {p.done.some((x) => x.title === title) ? <IconCheck /> : <IconClock />}
                  <span className="hub-truncate">{title}</span>
                </span>
              ))}
              {!p.recent.length && <span>尚无进展记录</span>}
              <small>下一步</small>
              <span className="hub-point" title={p.next}>
                <IconCircle />
                <span className="hub-truncate">{p.next || '尚未登记'}</span>
              </span>
            </button>
            <Totals p={p} select={open} />
            <div className="hub-card-foot">
              <RepoLink p={p} />
              <button onClick={() => open('daily')}>
                <IconClock />
                研发日报
              </button>
              <button onClick={() => open()}>
                查看详情
                <IconArrowRight />
              </button>
            </div>
          </article>
        )
      })}
    </div>
  )
}
export function Projects({ r, home = false }: { r: Research; home?: boolean }) {
  const { filter, setFilter, search, setSearch, hidden, page, setPage } = useHub()
  const [help, toggle] = useState(false)
  const groups = {
    all: r.projects.filter((p) => !hidden(p)),
    todo: r.projects.filter((p) => !hidden(p) && p.todo.length),
    risk: r.projects.filter((p) => !hidden(p) && p.risk.length),
    archived: r.projects.filter(hidden),
  }
  const visible = groups[filter].filter((p) =>
    [
      p.id,
      p.repo,
      p.name,
      p.description,
      p.scope,
      p.next,
      ...p.recent.map((i) => i.title),
      ...p.risk.map((i) => i.title),
    ]
      .join(' ')
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  )
  const size = 4
  const pages = Math.ceil(visible.length / size)
  const current = Math.max(0, Math.min(page, pages - 1))
  return (
    <>
      <div className="hub-flex hub-board-head">
        <h1>{home ? '研发总览' : '研发项目'}</h1>
        {home && <small>{r.data.catalog?.title ?? r.data.repository}</small>}
        <span className="hub-grow" />
        <label className="hub-search">
          <IconSearch />
          <input
            type="search"
            aria-label="搜索项目"
            placeholder="搜索项目或进展"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setPage(0)
            }}
          />
        </label>
      </div>
      <div className="hub-filters hub-board-filter">
        {(['all', 'todo', 'risk', 'archived'] as const).map((key) => (
          <button
            key={key}
            aria-pressed={filter === key}
            onClick={() => {
              setFilter(key)
              setPage(0)
            }}
          >
            {{ all: '全部', todo: '有待办', risk: '有风险', archived: '已归档' }[key]}{' '}
            {groups[key].length}
          </button>
        ))}
        <span className="hub-grow" />
        <button aria-expanded={help} onClick={() => toggle(!help)}>
          统计口径
        </button>
      </div>
      {help && (
        <p className="hub-record">
          已完成统计已验证的工作项，待办包含已实现但未验收的工作。没有工作项时，采用最近一天的日报和日记记录。另计牵头且未关联工作项的变更。风险包括阻塞、问题、技术债、最近测试失败及记录中的风险提示，可与待办重叠。—
          表示暂无记录。更新日期取自 Hub 资料，变更日期按编号显示。
        </p>
      )}
      <ProjectList items={visible.slice(current * size, current * size + size)} />
      {!visible.length && <p>{search ? '没有匹配的项目' : '没有符合条件的项目'}</p>}
      <div className="hub-flex hub-pages">
        <small>共 {visible.length} 项</small>
        <span className="hub-grow" />
        {pages > 1 && (
          <>
            {Array.from({ length: pages }, (_, i) => i)
              .filter((i) => Math.abs(i - current) < 3 || i === 0 || i === pages - 1)
              .map((i) => (
                <button key={i} onClick={() => setPage(i)} aria-pressed={current === i}>
                  {i + 1}
                </button>
              ))}
            <button aria-label="下一页" onClick={() => setPage((current + 1) % pages)}>
              <IconChevronRight />
            </button>
          </>
        )}
      </div>
    </>
  )
}
