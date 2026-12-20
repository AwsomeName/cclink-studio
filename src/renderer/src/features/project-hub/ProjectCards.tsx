import { useState } from 'react'
import {
  IconArrowRight,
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
  IconProjects,
} from '../../components/common/Icons'
import { useHub, type ProjectFocus } from './hub-context'
import { deliveryLabels, reviewLabel, type Member, type Research } from './research-model'
import { projectGroups, type ProjectCategory } from './project-filters'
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
          {{ done: '已验证', todo: '待办', risk: '风险' }[key]}{' '}
          <b data-empty={!p[key].length}>{p.tasks.length ? p[key].length : '未登记'}</b>
        </button>
      ))}
    </div>
  )
}
export function ProjectList({ items }: { items: Member[] }) {
  const { go, browse } = useHub()
  return (
    <div className="hub-grid">
      {items.map((p) => {
        const badge = p.archived
          ? '已归档'
          : p.profileError
            ? '档案读取失败'
            : p.status?.reviewed
              ? p.stage
              : '待核实'
        const delivery = [
          ...p.channels.map((r) => deliveryLabels[r.status] + ' ' + r.version + ' · ' + r.scope),
          ...p.pendingChannels.map((scope) => scope + ' · 待核实'),
        ].join(' ｜ ')
        const open = (focus: ProjectFocus = '项目概览') => go('project:' + p.id, focus)
        return (
          <article key={p.id} className="hub-card">
            <button className="hub-card-body" onClick={() => open()}>
              <span className="hub-flex hub-card-title" data-tone={p.index % 5}>
                <ProjectIcon p={p} />
                <strong className="hub-grow">{p.name}</strong>
                <span className="hub-stage" data-status={badge}>
                  {badge}
                </span>
              </span>
              <span
                className="hub-truncate hub-description"
                title={p.description + ' · ' + p.scope}
              >
                {p.description}
              </span>
              <span className="hub-flex hub-meta">
                <small>开发版　{p.version || '未登记'}</small>
                <small>资料　{p.updated || '未登记'}</small>
              </span>
              <small className="hub-delivery" title={delivery}>
                发布　{delivery || '未登记'}
              </small>
              <small className="hub-flex">
                最近进展
                <span className="hub-grow" />
                {reviewLabel(p.status?.reviewed)}
              </small>
              {p.recent.slice(0, 2).map(({ title, source }) => (
                <span key={title} className="hub-point" title={title + ' · ' + source}>
                  <IconClock />
                  <span className="hub-truncate">{title}</span>
                </span>
              ))}
              {!p.recent.length && <span>{p.profileError ? '档案读取失败' : '未登记'}</span>}
              <small>下一步</small>
              <span className="hub-point" title={p.next}>
                <IconCircle />
                <span className="hub-truncate">
                  {p.next || (p.tasks.length ? '暂无待办' : '未登记')}
                </span>
              </span>
            </button>
            <Totals p={p} select={open} />
            <div className="hub-card-foot">
              <RepoLink p={p} />
              <button onClick={() => browse(p.id)}>
                <IconFolder />
                文件
              </button>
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
export function CompanyCounts({ r }: { r: Research }) {
  const { products, registered, profiles, archived, services } = r.counts
  return (
    <div className="hub-company-counts" aria-label="公司档案统计">
      <span>{products} 个产品</span>
      <span>{registered} 个登记项目</span>
      <span>{profiles} 份未归档档案</span>
      <span>{archived} 个归档项目</span>
      <span>{services} 个公共服务</span>
    </div>
  )
}
function Categories({ r }: { r: Research }) {
  const { category, setCategory, overview } = useHub()
  function select(next: ProjectCategory) {
    setCategory(next)
    overview.setPage(0)
  }
  return (
    <>
      <div className="hub-categories" role="group" aria-label="项目类别">
        <button aria-pressed={category.kind === 'all'} onClick={() => select({ kind: 'all' })}>
          <IconProjects />
          全部类别
        </button>
        {r.groups.length > 0 && (
          <button
            aria-pressed={category.kind === 'product'}
            onClick={() => select({ kind: 'product' })}
          >
            <IconCube />
            产品 <span>{r.counts.products}</span>
          </button>
        )}
        <button
          aria-pressed={category.kind === 'service'}
          onClick={() => select({ kind: 'service' })}
          title="按公共服务筛选，数字为未归档服务数"
        >
          <IconCloud />
          云服务 <span>{r.counts.services}</span>
        </button>
        <button aria-pressed={category.kind === 'other'} onClick={() => select({ kind: 'other' })}>
          <IconFolder />
          其他项目
        </button>
      </div>
      {category.kind === 'product' && (
        <div className="hub-product-options" role="group" aria-label="选择产品">
          <button aria-pressed={!category.id} onClick={() => select({ kind: 'product' })}>
            全部产品
          </button>
          {r.groups.map((g) => (
            <button
              key={g.id}
              title={g.id}
              aria-pressed={category.id === g.id}
              onClick={() => select({ kind: 'product', id: g.id })}
            >
              {g.name}
            </button>
          ))}
        </div>
      )}
    </>
  )
}

export function Projects({ r, home = false }: { r: Research; home?: boolean }) {
  const { projects, overview, hidden, category, setCategory } = useHub()
  const { filter, setFilter, search, setSearch, page, setPage } = home ? overview : projects
  const [help, toggle] = useState(false)
  const groups = projectGroups(r, home ? category : { kind: 'all' }, search, hidden)
  const counts = !home && search.trim() ? projectGroups(r, { kind: 'all' }, '', hidden) : groups
  const visible = groups[filter]
  const filtered = home && (category.kind !== 'all' || filter !== 'all' || !!search.trim())
  function clear() {
    setCategory({ kind: 'all' })
    overview.clear()
  }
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
            placeholder="搜索产品、项目或进展"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setPage(0)
            }}
          />
        </label>
      </div>
      {home && <Categories r={r} />}
      <div className="hub-filters hub-board-filter">
        {(['all', 'todo', 'risk', 'archived', 'hidden'] as const)
          .filter((key) => key !== 'hidden' || counts.hidden.length || filter === 'hidden')
          .map((key) => (
            <button
              key={key}
              aria-pressed={filter === key}
              onClick={() => {
                setFilter(key)
                setPage(0)
              }}
            >
              {
                {
                  all: '全部',
                  todo: '有待办',
                  risk: '有风险',
                  archived: '已归档',
                  hidden: '本机隐藏',
                }[key]
              }{' '}
              {counts[key].length}
            </button>
          ))}
        <span className="hub-grow" />
        {filtered && (
          <button className="hub-clear" onClick={clear}>
            清空筛选
          </button>
        )}
        <button aria-expanded={help} onClick={() => toggle(!help)}>
          统计口径
        </button>
      </div>
      {help && (
        <div className="hub-record">
          {home && (
            <>
              <CompanyCounts r={r} />
              <p>
                类别数字为全局统计。产品按登记成员筛选，共享项目只列一次。云服务沿用公共服务分类，也可属于产品。其他项目指未归属产品的非服务项目。下方状态数字按筛选结果统计。
              </p>
            </>
          )}
          已验证只统计有依据且最近一次测试通过的已验证工作项。已实现待验收仍计入待办。阻塞、未解决的问题或技术债、最近一次测试失败计为风险，同一工作只计一次。跨仓变更和日记单独展示。工作项为空时显示未登记。
        </div>
      )}
      <ProjectList items={visible.slice(current * size, current * size + size)} />
      {!visible.length && (
        <div className="hub-flex hub-board-empty">
          <span>{search ? '没有匹配的项目' : '没有符合条件的项目'}</span>
          {filtered && (
            <button className="hub-clear" onClick={clear}>
              清空筛选
            </button>
          )}
        </div>
      )}
      <div className="hub-flex hub-pages">
        <small aria-live="polite">共 {visible.length} 项</small>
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
