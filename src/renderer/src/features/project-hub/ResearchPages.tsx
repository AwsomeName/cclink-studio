import { useState } from 'react'
import {
  IconCube,
  IconChevronRight,
  IconFile,
  IconProjects,
  IconHistory,
  IconClipboard,
} from '../../components/common/Icons'
import { dateTime, openChange } from './board-model'
import { reviewLabel, simpleName, type Research, type Family } from './research-model'
import { visit } from './navigation'
import { Projects, ProjectList } from './ProjectCards'
import { ChangeRow, FilePreview, HubDetails, Marketing } from './HubDetails'
import { useHub } from './hub-context'
import { Records } from './Records'

const labels: Record<string, string> = {
  home: '研发总览',
  projects: '研发项目',
  products: '产品矩阵',
  daily: '研发日报',
  plans: '研发计划',
  changes: '跨项目变更',
  contracts: '接口契约',
  knowledge: '研发知识库',
  repos: 'Git 仓库',
  history: 'Git 历史',
  marketing: '市场宣发',
}
export function pageName(r: Research, route: string) {
  const id = route.slice(route.indexOf(':') + 1)
  if (route.startsWith('product:')) return r.groups.find((g) => g.id === id)?.name ?? id
  if (route.startsWith('project:')) return r.projects.find((p) => p.id === id)?.name ?? id
  return labels[route] ?? simpleName(id)
}
function attention(r: Research, hidden: (p: Research['projects'][number]) => boolean) {
  const list: { label: string; name: string; text: string; route: string }[] = []
  for (const g of r.groups) {
    const q = g.status.questions[0]
    if (q)
      list.push({
        label: q.includes('决定') ? '待决策' : '待确认',
        name: g.name,
        text: q,
        route: 'product:' + g.id,
      })
    for (const f of g.status.features)
      if (f.status === 'blocked')
        list.push({
          label: '阻塞',
          name: g.name,
          text: f.title + ' · ' + f.next,
          route: 'product:' + g.id,
        })
  }
  for (const p of r.projects) {
    if (hidden(p)) continue
    for (const w of p.status?.work ?? [])
      if (w.status === 'blocked')
        list.push({
          label: '阻塞',
          name: p.name,
          text: w.title + ' · ' + w.next,
          route: 'project:' + p.id,
        })
  }
  for (const c of r.data.changes.filter(openChange)) {
    const p = r.projects.find((p) => p.id === c.owner)
    if (!p || hidden(p) || r.linkedChanges.has(c.id)) continue
    list.push({
      label: c.status === 'verifying' ? '联调' : '变更',
      name: p?.name ?? c.owner,
      text: c.acceptance,
      route: 'change:' + c.id,
    })
  }
  return list
}
function Home({ r, productsOnly = false }: { r: Research; productsOnly?: boolean }) {
  const { go, hidden } = useHub()
  const focus = attention(r, hidden)
  const [all, expand] = useState(false)
  const recent = r.projects
    .filter((p) => !hidden(p))
    .flatMap((p) =>
      p.commits.slice(0, 1).map((c) => ({
        name: p.name,
        day: c.date.length === 10 ? c.date : dateTime(c.date),
        text: c.summary,
        route: 'project:' + p.id,
      })),
    )
    .sort((a, b) => b.day.localeCompare(a.day))
  const excluded = new Set(r.projects.filter(hidden).map((p) => p.id))
  const reports = r.data.files
    .filter((path) => !excluded.has(path.split('/')[1]))
    .filter((path) => /^reports\/.*\.md$/.test(path))
    .map((path) => ({
      name: '日报',
      text: simpleName(path),
      day: path.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? '',
      route: 'file:' + path,
    }))
  const excludedLogs = new Set(
    r.projects.filter(hidden).flatMap((p) => p.content.logs.map((l) => l.path)),
  )
  const logs = new Map<string, (typeof reports)[number]>()
  for (const g of r.groups) {
    for (const l of g.logs) {
      if (!excludedLogs.has(l.path) && !logs.has(l.path))
        logs.set(l.path, { name: g.name, text: l.title, day: l.day, route: 'file:' + l.path })
    }
  }
  const feed = [...recent, ...reports, ...logs.values()].sort((a, b) => b.day.localeCompare(a.day))
  return (
    <>
      {!productsOnly && <Projects r={r} home />}
      <details className="hub-more" open={productsOnly}>
        <summary>产品矩阵与研发动态</summary>
        {r.groups.length ? (
          <section>
            <h2>
              <IconCube />
              产品矩阵
            </h2>
            <div className="hub-matrix">
              <div className="hub-columns">
                <span>产品</span>
                <span>当前阶段</span>
                <span>最近进展</span>
                <span>下一步</span>
                <span>更新</span>
              </div>
              {r.groups.map((g) => (
                <button className="hub-columns" key={g.id} onClick={() => go('product:' + g.id)}>
                  <strong>
                    <IconCube />
                    {g.name}
                  </strong>
                  <span className="hub-stage" data-status={g.stage}>
                    {g.status.reviewed ? g.stage : '待核实'}
                  </span>
                  <span title={g.featureProgress}>{g.featureProgress}</span>
                  <span title={g.next}>{g.next || '待确认'}</span>
                  <time title={g.updated + ' · ' + reviewLabel(g.status.reviewed)}>
                    {g.updated.slice(5) || '—'}
                  </time>
                </button>
              ))}
            </div>
          </section>
        ) : (
          <>
            <p>
              {r.data.files.some((f) => /^products\/[^/]+\/status\.json$/.test(f))
                ? '产品档案未通过校验，请在「数据来源」查看原因。'
                : '当前汇总版本尚无产品档案。产品矩阵读取 products/<产品 ID>/status.json 中的 projects。'}
            </p>
          </>
        )}
        <section>
          <h2>
            <IconClipboard />
            需要我关注
            <span className="hub-grow" />
            {focus.length > 4 && (
              <button onClick={() => expand(!all)}>{all ? '收起' : '全部 ' + focus.length}</button>
            )}
          </h2>
          {focus.slice(0, all ? undefined : 4).map((i, k) => (
            <button className="hub-feed" key={k} onClick={() => go(i.route)}>
              <span className="hub-flag" data-status={i.label}>
                {i.label}
              </span>
              <b>{i.name}</b>
              <span title={i.text}>{i.text}</span>
              <IconChevronRight />
            </button>
          ))}
          {!focus.length && <p>当前资料没有记录待决策、阻塞或未关闭的变更。</p>}
        </section>
        <section>
          <h2>
            <IconHistory />
            近期研发动态
            <span className="hub-grow" />
            <button onClick={() => go('daily')}>
              研发日报
              <IconChevronRight />
            </button>
          </h2>
          {feed.slice(0, 4).map((i, k) => (
            <button key={k} className="hub-feed" onClick={() => go(i.route)}>
              <time title={i.day}>{i.day.slice(5, 10)}</time>
              <b>{i.name}</b>
              <span title={i.text}>{i.text}</span>
              <IconChevronRight />
            </button>
          ))}
          {!feed.length && <p>还没有提交、日报或研发日记。</p>}
        </section>
      </details>
    </>
  )
}

function Documents({ paths }: { paths: string[] }) {
  const { go } = useHub()
  return (
    <>
      {paths.map((path) => (
        <button key={path} className="hub-doc-link" onClick={() => go('file:' + path)}>
          <IconFile />
          {path}
        </button>
      ))}
      {!paths.length && <p>汇总仓库尚未收录相关资料。</p>}
    </>
  )
}
const tabs = [
  '产品概览',
  '研发进度',
  '产品规划',
  '技术架构',
  '研发日记',
  '测试记录',
  '历史决策',
  '宣发素材',
]
function Product({ g, r }: { g: Family; r: Research }) {
  const { go, hidden } = useHub()
  const [tab, pick] = useState(tabs[0])
  const { status, logs, files } = g
  const active = g.members.filter((p) => !p.archived)
  const members = active.filter((p) => !hidden(p))
  const changes = r.data.changes.filter((c) => active.some((p) => c.projects.includes(p.id)))
  const records = members.flatMap((p) => (p.status ? [p.status] : []))
  const readme = files.filter((f) => f === g.readme)
  const latest = logs[0]
  const hasFeatures = status.features.length > 0
  const source = () => go('file:products/' + g.id + '/status.json')
  return (
    <>
      <div className="hub-flex">
        <h1>{g.name}</h1>
        <span className="hub-stage" data-status={g.stage}>
          {status.reviewed ? g.stage : '待核实'}
        </span>
        <span className="hub-grow" />
        <time>
          更新 {g.updated} · {reviewLabel(status.reviewed)}
        </time>
      </div>
      <p>{g.summary}</p>
      <nav className="hub-flex" aria-label="产品详情">
        {tabs.map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => pick(t)}>
            {t}
          </button>
        ))}
      </nav>
      {tab === '产品概览' && (
        <>
          <h2>
            当前进展
            <span className="hub-grow" />
            <button onClick={source}>
              查看依据
              <IconChevronRight />
            </button>
          </h2>
          <p>{g.featureProgress}</p>
          <p>下一步　{g.next || '待确认'}</p>
          <p>牵头项目 · {status.owner}</p>
          {readme.length > 0 && <Documents paths={readme} />}
          <h2>
            <IconProjects />
            关联研发项目 · {active.length}
            {members.length < active.length && (
              <small>本机隐藏 {active.length - members.length} 项</small>
            )}
          </h2>
          <ProjectList items={members} />
          {g.members.some((p) => p.archived) && (
            <details>
              <summary>归档成员 · 请复核产品归属</summary>
              {g.members
                .filter((p) => p.archived)
                .map((p) => (
                  <button key={p.id} onClick={() => go('project:' + p.id)}>
                    {p.name} · 已归档 ›
                  </button>
                ))}
            </details>
          )}
          {g.related.some((p) => !hidden(p)) && (
            <>
              <h2>相关公共服务</h2>
              <small>仅供查阅，技术依赖以项目档案为准。</small>
              <div className="hub-flex">
                {g.related
                  .filter((p) => !hidden(p))
                  .map((p) => (
                    <button key={p.id} onClick={() => go('project:' + p.id)}>
                      {p.name}
                      <IconChevronRight />
                    </button>
                  ))}
              </div>
            </>
          )}
          {latest && (
            <>
              <h2>最近日记</h2>
              <Documents paths={[latest.path]} />
            </>
          )}
          {g.research && <Documents paths={[g.research]} />}
        </>
      )}
      {tab === '研发进度' && (
        <>
          {hasFeatures ? <Records status={status} section="work" /> : <p>{g.featureProgress}</p>}
          <h2>关联变更 · {changes.length}</h2>
          {changes.map((c) => (
            <ChangeRow key={c.id} change={c} />
          ))}
        </>
      )}
      {tab === '产品规划' && (
        <>
          <h2>下一步</h2>
          <p>{g.next || '待确认'}</p>
          {status.needs.map((n) => (
            <p key={n.id}>
              {n.status === 'confirmed' ? '已确认' : '待确认'} · {n.title}　{n.source}
            </p>
          ))}
          <Records status={status} section="work" />
          <Documents paths={readme} />
        </>
      )}
      {tab === '技术架构' && (
        <>
          {records.map((p) => (
            <Records key={p.id} status={p} section="dependencies" />
          ))}
          <Documents
            paths={[
              ...readme,
              ...new Set(
                members.flatMap((p) =>
                  p.content.files.filter(
                    (f) =>
                      f.startsWith('contracts/') ||
                      (f.startsWith('projects/') && f.endsWith('.md')),
                  ),
                ),
              ),
            ]}
          />
        </>
      )}
      {tab === '研发日记' && (
        <>
          {logs.map((l) => (
            <button key={l.path} className="hub-doc-link" onClick={() => go('file:' + l.path)}>
              <time>{l.day}</time>
              {l.title}
            </button>
          ))}
          {!logs.length && <p>尚未收录研发日记。</p>}
        </>
      )}
      {tab === '测试记录' && (
        <>
          <Records status={status} section="tests" />
          {records.map((p) => (
            <Records key={p.id} status={p} section="tests" />
          ))}
          {!status.tests.length && latest && (
            <>
              <h2>历史日记 · {latest.day}</h2>
              <Documents paths={[latest.path]} />
            </>
          )}
        </>
      )}
      {tab === '历史决策' && (
        <>
          {records.map((p) => (
            <Records key={p.id} status={p} section="decisions" />
          ))}
          {!records.length && <p>尚未登记决策，跨项目变更可在研发进度中查看。</p>}
        </>
      )}
      {tab === '宣发素材' && (
        <>
          <Marketing />
          <Documents
            paths={files.filter(
              (f) => !logs.some((l) => l.path === f) && /素材|文案|稿|发布|视频|文章/.test(f),
            )}
          />
        </>
      )}
    </>
  )
}
export function ResearchPage({ r }: { r: Research }) {
  const { route, hidden, move, go, target } = useHub()
  const id = route.slice(route.indexOf(':') + 1)
  const { data } = r
  if (route === 'history') {
    const history = data.hubHistory
    return (
      <>
        <h1>Git 历史</h1>
        {history ? (
          <>
            <p>
              {history.repo} · {history.branch}
            </p>
            {history.commits.map((c) => (
              <div key={c.sha} className="hub-source-row">
                <button
                  title={c.sha}
                  onClick={() =>
                    void visit('https://github.com/' + history.repo + '/commit/' + c.sha, c.title)
                  }
                >
                  {c.sha.slice(0, 7)} ↗
                </button>
                <span>{c.title}</span>
                <small>{dateTime(c.date)}</small>
              </div>
            ))}
          </>
        ) : (
          <p>当前快照未提供提交历史。连接 GitHub 汇总仓库并同步后可查看。</p>
        )}
      </>
    )
  }
  if (route === 'marketing') return <Marketing />
  if (route === 'home' || route === 'products')
    return <Home r={r} productsOnly={route === 'products'} />
  if (route.startsWith('product:')) {
    const group = r.groups.find((g) => g.id === id)
    if (group) return <Product g={group} r={r} />
    return (
      <p>
        当前汇总版本没有该产品的有效档案。<button onClick={() => go('home')}>返回研发总览</button>
      </p>
    )
  }
  if (route.startsWith('project:')) {
    const p = r.projects.find((p) => p.id === id)
    if (p)
      return (
        <HubDetails
          data={data}
          p={p}
          personalHidden={!p.archived && hidden(p)}
          move={() => move(p)}
        />
      )
    return (
      <p>
        当前快照中已无此项目。<button onClick={() => go('projects')}>返回研发项目</button>
      </p>
    )
  }
  if (route.startsWith('file:'))
    return data.files.includes(id) ? (
      <FilePreview key={JSON.stringify(target)} path={id} data={data} />
    ) : (
      <p>当前快照已不含此文件，请返回查看最新依据。</p>
    )
  const changes = data.changes.filter((c) => route === 'changes' || c.id === id)
  const paths = data.files
    .filter((f) =>
      route === 'daily'
        ? /^(reports\/.*\.md|journals\/.*\/研发(日记|记录)\.md)$/.test(f)
        : f.startsWith(route + '/'),
    )
    .sort((a, b) =>
      (b.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? '').localeCompare(
        a.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? '',
      ),
    )
  return (
    <>
      {route !== 'projects' && <h1>{pageName(r, route)}</h1>}
      {route === 'projects' ? (
        <Projects r={r} />
      ) : route === 'plans' ? (
        <>
          <p>按产品功能、项目工作项和跨项目变更分别列出待办。已实现待验收的事项保留到验证通过。</p>
          {r.groups.map((g) => (
            <section key={'product:' + g.id}>
              <h2>
                <button onClick={() => go('product:' + g.id)}>产品 · {g.name} ›</button>
              </h2>
              <Records section="pending" status={g.status} />
            </section>
          ))}
          {r.projects
            .filter((p) => !hidden(p))
            .map((p) => (
              <section key={'project:' + p.id}>
                <h2>
                  <button onClick={() => go('project:' + p.id)}>项目 · {p.name} ›</button>
                </h2>
                {p.status ? (
                  <Records section="pending" status={p.status} />
                ) : (
                  <p>{p.profileError ? '档案读取失败' : '未登记'}</p>
                )}
              </section>
            ))}
          {data.changes
            .filter(
              (c) =>
                openChange(c) &&
                !r.linkedChanges.has(c.id) &&
                r.projects.some((p) => p.id === c.owner && !hidden(p)),
            )
            .map((c) => (
              <ChangeRow key={c.id} change={c} />
            ))}
        </>
      ) : route === 'repos' ? (
        r.projects
          .filter((p) => !hidden(p))
          .map((p) => (
            <div key={p.id} className="hub-source-row">
              <button onClick={() => go('project:' + p.id)}>{p.name}</button>
              {p.repo ? (
                <button onClick={() => void visit('https://github.com/' + p.repo, p.name)}>
                  {p.repo} ↗
                </button>
              ) : (
                '待登记'
              )}
            </div>
          ))
      ) : route === 'changes' || route.startsWith('change:') ? (
        <>
          {changes.map((c) => (
            <ChangeRow key={c.id} change={c} expanded={route !== 'changes'} />
          ))}
          {!changes.length && <p>未登记跨项目变更。</p>}
        </>
      ) : (
        <Documents paths={paths} />
      )}
    </>
  )
}
