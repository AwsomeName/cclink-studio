import { useState } from 'react'
import {
  IconSearch,
  IconCube,
  IconChevronRight,
  IconFile,
  IconProjects,
  IconHistory,
  IconClipboard,
} from '../../components/common/Icons'
import { dateTime, openChange } from './board-model'
import {
  actionLine,
  short,
  simpleName,
  type Research,
  type Family,
  type Member,
} from './research-model'
import { visit } from './navigation'
import { ChangeRow, coverUrl, FilePreview, HubDetails, reserved } from './HubDetails'
import { useHub } from './hub-context'
import { Records } from './Records'

const labels: Record<string, string> = {
  home: '研发总览',
  projects: '研发项目',
  daily: '研发日报',
  plans: '研发计划',
  changes: '跨项目变更',
  contracts: '接口契约',
  knowledge: '研发知识库',
  repos: 'Git 仓库',
}
export function pageName(r: Research, route: string) {
  const id = route.slice(route.indexOf(':') + 1)
  if (route.startsWith('product:')) return r.groups.find((g) => g.id === id)?.name ?? id
  if (route.startsWith('project:')) return r.projects.find((p) => p.id === id)?.name ?? id
  return labels[route] ?? simpleName(id)
}
function ProjectList({ items }: { items: Member[] }) {
  const { go } = useHub()
  return (
    <div className="hub-grid">
      {items.map((p) => {
        const c = p.commits[0]
        return (
          <button key={p.id} className="hub-card" onClick={() => go('project:' + p.id)}>
            <img src={coverUrl(p)} alt="" />
            <span className="hub-copy">
              <strong>
                {p.name}
                <small>{p.stage}</small>
              </strong>
              <span title={p.scope}>
                {p.description}
                {p.unconfirmed ? ' · 日记关联，地址待登记' : ''}
              </span>
              {p.summary !== p.scope && <span title={p.summary}>{short(p.summary, 76)}</span>}
              {p.next && (
                <span title={p.next}>
                  {p.nextSource ? p.nextSource + ' 待办' : '下一步'} · {short(p.next, 60)}
                </span>
              )}
              <small title={c?.title ?? p.history?.error}>
                {c ? (
                  <>
                    <code>{c.sha.slice(0, 7)}</code> {short(c.summary, 44)}{' '}
                    <time>{dateTime(c.date).slice(5)}</time>
                  </>
                ) : p.repo ? (
                  (p.history?.error ?? '未读取提交')
                ) : (
                  '待登记 GitHub 地址'
                )}
                {c && p.history?.error && <em>缓存</em>}
              </small>
            </span>
          </button>
        )
      })}
    </div>
  )
}
function Projects({ r }: { r: Research }) {
  const { archived, setArchived, hidden, search, setSearch } = useHub()
  const count = r.projects.filter(hidden).length
  const visible = r.projects.filter(
    (p) =>
      hidden(p) === archived &&
      [p.id, p.repo, p.name, p.description, p.scope]
        .join(' ')
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  )
  return (
    <>
      <div className="hub-flex hub-filters">
        <button aria-pressed={!archived} onClick={() => setArchived(false)}>
          全部 {r.projects.length - count}
        </button>
        <button aria-pressed={archived} onClick={() => setArchived(true)}>
          已归档 {count}
        </button>
        <span className="hub-grow" />
        <label className="hub-search">
          <IconSearch />
          <input
            type="search"
            aria-label="搜索项目"
            value={search}
            placeholder="搜索项目"
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </div>
      <ProjectList items={visible} />
      {!visible.length && (
        <p>{search ? '没有匹配的项目' : archived ? '没有已归档项目' : '没有在列项目'}</p>
      )}
    </>
  )
}

function attention(r: Research) {
  const list: { label: string; name: string; text: string; route: string }[] = []
  for (const g of r.groups) {
    const q = g.status?.questions[0] ?? (!g.status && g.next?.includes('决定') ? g.next : null)
    if (q)
      list.push({
        label: q.includes('决定') ? '待决策' : '待确认',
        name: g.name,
        text: q,
        route: g.status || !g.logs.length ? 'product:' + g.id : 'file:' + g.logs[0].path,
      })
    for (const f of g.status?.features ?? [])
      if (f.status === 'blocked')
        list.push({
          label: '阻塞',
          name: g.name,
          text: f.title + ' · ' + f.next,
          route: 'product:' + g.id,
        })
  }
  for (const p of r.projects) {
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
    const next = actionLine(c.result)
    list.push({
      label: next?.includes('登录无效') ? '阻塞' : c.status === 'verifying' ? '联调' : '变更',
      name: p?.name ?? c.owner,
      text: next || c.acceptance,
      route: 'change:' + c.id,
    })
  }
  for (const p of r.services)
    if (p.next && p.own[0]?.result.includes(p.next) && !p.own.some(openChange))
      list.push({ label: '待验证', name: p.name, text: p.next, route: 'change:' + p.own[0].id })
  return list
}
function Home({ r }: { r: Research }) {
  const { go } = useHub()
  const focus = attention(r)
  const [all, expand] = useState(false)
  const recent = r.projects
    .flatMap((p) =>
      p.commits.slice(0, 1).map((c) => ({
        name: p.name,
        day: dateTime(c.date),
        text: c.summary,
        route: 'project:' + p.id,
      })),
    )
    .sort((a, b) => b.day.localeCompare(a.day))
  const reports = r.data.files
    .filter((path) => /^reports\/.*\.md$/.test(path))
    .map((path) => ({
      name: '日报',
      text: simpleName(path),
      day: path.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? '',
      route: 'file:' + path,
    }))
  const feed = [
    ...recent,
    ...reports,
    ...r.groups.flatMap((g) =>
      g.logs.map((l) => ({ name: g.name, text: l.title, day: l.day, route: 'file:' + l.path })),
    ),
  ].sort((a, b) => b.day.localeCompare(a.day))
  return (
    <>
      <div className="hub-flex">
        <h1>研发总览</h1>
        <small>{r.data.catalog?.title ?? r.data.repository}</small>
        <span className="hub-grow" />
        <button onClick={() => go('projects')}>
          研发项目 {r.projects.length}
          <IconChevronRight />
        </button>
      </div>
      {r.groups.length ? (
        <section>
          <h2>
            <IconCube />
            产品矩阵
            <span className="hub-grow" />
            {r.groups.some((g) => !g.status) && <small>＊ 暂按现有资料归组</small>}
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
                  {!g.status && <small>＊</small>}
                </strong>
                <span className="hub-stage" data-status={g.stage}>
                  {g.stage}
                </span>
                <span title={g.progress}>{g.progress}</span>
                <span title={g.next}>{g.next || '待补充'}</span>
                <time title={g.updated}>{g.updated.slice(5) || '—'}</time>
              </button>
            ))}
          </div>
        </section>
      ) : (
        <Projects r={r} />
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
  const { go } = useHub()
  const [tab, pick] = useState(tabs[0])
  const { status, logs, members, files } = g
  const changes = r.data.changes.filter((c) => members.some((p) => c.projects.includes(p.id)))
  const records = members.flatMap((p) => (p.status ? [p.status] : []))
  const readme = files.filter((f) => f === g.readme)
  const latest = logs[0]
  const pending = !status
    ? g.apps.find((p) => p.own.some(openChange))?.own.find(openChange)
    : undefined
  const source = () =>
    go(
      g.latestRelease
        ? 'project:' + g.latestRelease.id
        : status
          ? 'file:products/' + g.id + '/status.json'
          : 'file:' + (latest?.path ?? g.research),
    )
  return (
    <>
      <div className="hub-flex">
        <h1>{g.name}</h1>
        <span className="hub-stage" data-status={g.stage}>
          {g.stage}
        </span>
        <span className="hub-grow" />
        <time>{g.updated}</time>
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
            {(status || latest || g.research || g.latestRelease) && (
              <button onClick={source}>
                查看依据
                <IconChevronRight />
              </button>
            )}
          </h2>
          <p>{g.progress}</p>
          <p>下一步　{g.next || '尚未记录'}</p>
          {!status && pending && (
            <button className="hub-doc-link" onClick={() => go('change:' + pending.id)}>
              联调依据 · {pending.id} ›
            </button>
          )}
          {status ? (
            <p>牵头项目 · {status.owner}</p>
          ) : (
            <small>按现有资料归组，产品成员和阶段待正式档案确认。</small>
          )}
          {readme.length > 0 && <Documents paths={readme} />}
          <h2>
            <IconProjects />
            关联研发项目 · {members.length}
          </h2>
          {members.length ? (
            <ProjectList items={members} />
          ) : (
            <p>项目登记表中还没有关联的研发项目。</p>
          )}
          {!!g.related.filter((p) => !members.includes(p)).length && (
            <>
              <h2>相关公共服务</h2>
              <small>仅供查阅，技术依赖以项目档案为准。</small>
              <div className="hub-flex">
                {g.related
                  .filter((p) => !members.includes(p))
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
          {status ? (
            <Records status={status} section="work" />
          ) : (
            <>
              <h2>最新记录</h2>
              <p>{g.progress}</p>
              {g.results.map((v, k) => (
                <p key={k}>
                  <b>{v[1]}</b>　{v[2]}　{v[3]}
                </p>
              ))}
              {latest && <Documents paths={[latest.path]} />}
            </>
          )}
          <h2>关联变更 · {changes.length}</h2>
          {changes.map((c) => (
            <ChangeRow key={c.id} change={c} />
          ))}
        </>
      )}
      {tab === '产品规划' && (
        <>
          <h2>下一步</h2>
          <p>{g.next || '尚未记录'}</p>
          {status?.needs.map((n) => (
            <p key={n.id}>
              {n.status === 'confirmed' ? '已确认' : '待确认'} · {n.title}　{n.source}
            </p>
          ))}
          {status && <Records status={status} section="work" />}
          <Documents paths={latest && !status ? [latest.path] : readme} />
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
          {status && <Records status={status} section="tests" />}
          {records.map((p) => (
            <Records key={p.id} status={p} section="tests" />
          ))}
          {!status && latest && (
            <>
              <h2>日记中的验证记录 · {latest.day}</h2>
              {g.results.map((v, k) => (
                <p key={k}>
                  <b>{v[1]}</b>　{v[3]}
                </p>
              ))}
              <Documents paths={[latest.path]} />
            </>
          )}
          {!status && !records.length && !latest && <p>暂无测试记录。</p>}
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
          <div className="hub-flex hub-actions">
            {['生成稿件', '发稿'].map((t) => (
              <button key={t} className="hub-btn" onClick={() => reserved(t)}>
                {t}
              </button>
            ))}
          </div>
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
  const { route, hidden, move, go } = useHub()
  const id = route.slice(route.indexOf(':') + 1)
  const { data } = r
  if (route === 'home') return <Home r={r} />
  if (route.startsWith('product:')) {
    const group = r.groups.find((g) => g.id === id)
    if (group) return <Product g={group} r={r} />
  }
  if (route.startsWith('project:')) {
    const p = r.projects.find((p) => p.id === id)
    if (p) return <HubDetails data={data} p={p} archived={hidden(p)} move={() => move(p)} />
  }
  if (route.startsWith('file:') && data.files.includes(id))
    return <FilePreview path={id} data={data} />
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
      <h1>{pageName(r, route)}</h1>
      {route === 'projects' ? (
        <Projects r={r} />
      ) : route === 'plans' ? (
        <>
          {r.groups.map((g) => (
            <div key={g.id}>
              <h2>
                <button onClick={() => go('product:' + g.id)}>{g.name} ›</button>
              </h2>
              {g.status ? (
                <Records section="work" status={g.status} />
              ) : (
                <p>{g.next ?? '待补充'}</p>
              )}
            </div>
          ))}
          {r.projects
            .filter((p) => p.status || p.next)
            .map((p) => (
              <div key={p.id}>
                <h2>
                  <button onClick={() => go('project:' + p.id)}>{p.name} ›</button>
                </h2>
                {p.status ? <Records section="work" status={p.status} /> : <p>{p.next}</p>}
              </div>
            ))}
          {data.changes.filter(openChange).map((c) => (
            <ChangeRow key={c.id} change={c} />
          ))}
        </>
      ) : route === 'repos' ? (
        r.projects.map((p) => (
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
      ) : route === 'changes' || changes.length ? (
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
