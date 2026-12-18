import { useMemo, useState } from 'react'
import MarkdownIt from 'markdown-it'
import type { HubOverview, HubChange } from '@shared/project-hub'
import { IconFile, IconSend, IconSparkle } from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import { visit } from './navigation'
import { Records } from './Records'
import {
  useHub,
  type ProjectFocus,
  projectTabs as tabs,
  type ProjectTab as Tab,
} from './hub-context'
import { type Member, stages as workStages } from './research-model'
import { ProjectIcon, RepoLink, Totals } from './ProjectCards'
import { sectionText, type Entry } from './project-facts'
import { openChange, dateTime } from './board-model'

const stages: Record<HubChange['status'], string> = {
  proposed: '提议',
  agreed: '已约定',
  implementing: '实施中',
  verifying: '联调中',
  closed: '已关闭',
  cancelled: '已取消',
}
export function ChangeRow({
  change: c,
  expanded,
}: {
  change: HubChange
  expanded?: boolean
}): React.ReactElement {
  return (
    <details className="hub-change" open={expanded}>
      <summary>
        <span className="hub-line">
          <strong data-open={openChange(c)}>{stages[c.status]}</strong>
          <span>{c.id}</span>
          <span>牵头 · {c.owner}</span>
        </span>
        <span className="hub-goal">{c.goal}</span>
        <small>
          {c.projects.join(' · ')}　｜　{Object.keys(c.evidence).length} / {c.projects.length}{' '}
          方已填报
        </small>
      </summary>
      <div className="hub-report">
        <h4>结果记录</h4>
        <p>{c.result || '尚未记录结论'}</p>
        <h4>验收要求</h4>
        <p>{c.acceptance}</p>
        <h4>各方依据</h4>
        {c.projects.map((id) => (
          <div key={id}>
            <b>{id}</b>
            <p>{c.evidence[id] || '未提供依据'}</p>
          </div>
        ))}
        <h4>契约引用</h4>
        <p>{c.contracts.join('\n') || '未引用契约'}</p>
        <h4>实施顺序</h4>
        <p>{c.order}</p>
        <h4>回退方式</h4>
        <p>{c.rollback}</p>
      </div>
    </details>
  )
}

// Render Markdown without raw HTML, navigation, or requests to embedded media.
const reader = new MarkdownIt({ html: false, linkify: false }).disable([
  'image',
  'link',
  'autolink',
])
export function FilePreview({ path, data }: { path: string; data: HubOverview }) {
  const body = data.documents[path]
  const [plain, toggle] = useState(false)
  const markdown = /\.md$/i.test(path)
  const html = useMemo(() => (markdown && body ? reader.render(body) : ''), [markdown, body])
  const url =
    data.repository && data.revision
      ? 'https://github.com/' +
        data.repository +
        '/blob/' +
        data.revision +
        '/' +
        path.split('/').map(encodeURIComponent).join('/')
      : ''
  return (
    <article className="hub-panel hub-preview">
      <h2>
        <IconFile />
        <span>{path}</span>
        {markdown && body && (
          <button onClick={() => toggle(!plain)}>{plain ? '阅读' : '原文'}</button>
        )}
        {url && <button onClick={() => void visit(url, path)}>GitHub ↗</button>}
      </h2>
      {body === undefined ? (
        <p>{url ? '请在 GitHub 查看完整文件。' : '本地未预览此文件，可在汇总目录中查看。'}</p>
      ) : markdown && !plain ? (
        <div dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre>{body}</pre>
      )}
    </article>
  )
}
export function reserved(label: string) {
  useToastStore.getState().show(label + '入口已预留，暂未开放。', 'info')
}
function Posts({ p, data }: { p: Member; data: HubOverview }) {
  const { go } = useHub()
  const { posts } = p.content
  return (
    <details>
      <summary>宣发记录 · {posts.length}</summary>
      {!posts.length && <p>没有按原稿路径关联到本项目的宣发记录。</p>}
      {posts.map((post, i) => (
        <div className="hub-post" key={i}>
          <div>
            <strong>{post.article}</strong>
            {data.files.includes(post.path) ? (
              <button onClick={() => go('file:' + post.path)}>{post.path}</button>
            ) : (
              <small>原稿未收录在汇总仓库 · {post.path}</small>
            )}
          </div>
          <span>{post.platform}</span>
          <span>{post.result}</span>
          <time>{post.time}</time>
          {post.link && (
            <button onClick={() => void visit(post.link!, post.article)}>查看 ↗</button>
          )}
        </div>
      ))}
    </details>
  )
}

const tabFor = (focus: ProjectFocus): Tab =>
  focus === 'daily'
    ? '研发动态'
    : focus === 'risk'
      ? '质量与风险'
      : focus === 'done' || focus === 'todo'
        ? '研发进度'
        : focus
function Rows({ rows, empty = '暂无记录' }: { rows: Entry[]; empty?: string }) {
  const { go } = useHub()
  return (
    <>
      {rows.map(({ title, note, source }, i) => (
        <div className="hub-source-row" key={i}>
          <div className="hub-grow">
            {title}
            {note && (
              <p>
                <small>{note}</small>
              </p>
            )}
          </div>
          {source && (
            <button
              title={source}
              onClick={() =>
                go(
                  source.startsWith('changes/')
                    ? 'change:' + source.slice(8, -5)
                    : 'file:' + source,
                )
              }
            >
              依据 ›
            </button>
          )}
        </div>
      ))}
      {!rows.length && (
        <p>
          <small>{empty}</small>
        </p>
      )}
    </>
  )
}
function Docs({ paths }: { paths: string[] }) {
  const { go } = useHub()
  return (
    <>
      {paths.map((path) => (
        <button className="hub-doc-link" key={path} onClick={() => go('file:' + path)}>
          <IconFile />
          {path}
        </button>
      ))}
      {!paths.length && <p>暂无关联资料。</p>}
    </>
  )
}
function Materials({ p }: { p: Member }) {
  const [q, search] = useState('')
  const paths = p.content.files.filter((f) => f.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <>
      <h2>项目资料</h2>
      <input
        type="search"
        placeholder="搜索项目资料"
        aria-label="搜索资料"
        value={q}
        onChange={(e) => search(e.target.value)}
      />
      <Docs paths={paths} />
    </>
  )
}
function Activity({ p, daily }: { p: Member; daily: boolean }) {
  const { go } = useHub()
  const [kind, pick] = useState(daily ? '日报' : '全部')
  const [q, search] = useState('')
  const entries = [
    ...p.commits.map((c) => ({
      kind: '提交',
      title: c.summary,
      day: dateTime(c.date).slice(0, 10),
      note: c.sha.slice(0, 8),
      path: p.status?.commit ? 'projects/' + p.id + '/status.json' : '',
    })),
    ...p.reports.map((d) => ({
      ...d,
      kind: '日报',
      note: d.path.startsWith('journals/') ? '研发日记' : '研发日报',
    })),
    ...p.releases.map((d) => ({ ...d, kind: '版本', note: '记录日期' })),
    ...(p.release
      ? [
          {
            kind: '版本',
            day: dateTime(p.release.date).slice(0, 10),
            title: p.release.tag,
            note: '汇总仓库发布',
            path: '',
          },
        ]
      : []),
  ]
    .filter(
      (e) =>
        (kind === '全部' || e.kind === kind) &&
        (e.title + e.path + e.note + e.day).toLowerCase().includes(q.trim().toLowerCase()),
    )
    .sort((a, b) => b.day.localeCompare(a.day))
  return (
    <>
      <div className="hub-filters">
        {['全部', '提交', '日报', '版本'].map((k) => (
          <button key={k} aria-pressed={kind === k} onClick={() => pick(k)}>
            {k}
          </button>
        ))}
        <span className="hub-grow" />
        <input
          aria-label="搜索研发动态"
          type="search"
          value={q}
          onChange={(e) => search(e.target.value)}
          placeholder="搜索动态"
        />
      </div>
      {entries.map((e, i) => (
        <div key={i} className="hub-source-row">
          <time>{e.day}</time>
          <small>{e.kind}</small>
          <div className="hub-grow">
            {e.title}　<small>{e.note}</small>
          </div>
          {e.path && (
            <button title={e.path} onClick={() => go('file:' + e.path)}>
              原文 ›
            </button>
          )}
        </div>
      ))}
      {!entries.length && <p>汇总仓库中暂无匹配的{kind === '全部' ? '研发动态' : kind}记录。</p>}
    </>
  )
}
function Section({ body, name }: { body: string; name: string }) {
  const text = sectionText(body, name)
  return text ? (
    <>
      <h2>{name}</h2>
      <p>{text}</p>
    </>
  ) : null
}
function Features({ p }: { p: Member }) {
  const { research, go } = useHub()
  const rows =
    research?.groups.flatMap((g) =>
      g.status.features
        .filter((f) => f.projects.includes(p.id))
        .map((f) => {
          const test = g.status.tests
            .filter((t) => t.item === f.id)
            .sort((a, b) => a.date.localeCompare(b.date))
            .at(-1)
          return {
            name: g.name,
            title: f.title,
            status: workStages[f.status],
            test: test?.result,
            path: 'products/' + g.id + '/status.json',
            acceptance: f.acceptance,
          }
        }),
    ) ?? []
  const local = p.tasks
    .filter((w) => w.kind === 'task' && !w.feature)
    .map((w) => ({
      name: '项目工作项',
      title: w.title,
      status: workStages[w.status],
      test: p.tests.get(w.id)?.result,
      path: 'projects/' + p.id + '/status.json',
      acceptance: w.next,
    }))
  return (
    <>
      <div className="hub-feature">
        <b>功能</b>
        <b>实现</b>
        <b>验证</b>
        <b>上线</b>
      </div>
      {[...rows, ...local].map((x, i) => (
        <button
          key={i}
          className="hub-feature"
          title={x.acceptance ?? x.path}
          onClick={() => go('file:' + x.path)}
        >
          <span>
            {x.title}
            <small>{x.name}</small>
          </span>
          <span>{x.status}</span>
          <span>
            {x.test ? { pass: '通过', fail: '未通过', partial: '部分通过' }[x.test] : '未记录'}
          </span>
          <span>未记录</span>
        </button>
      ))}
      {!rows.length && !local.length && <p>尚无关联产品功能和工作项。</p>}
      <Section body={p.readme} name="功能清单" />
      <Section body={p.readme} name="上线记录" />
      <small>汇总档案未单列功能上线状态。版本发布不代表每项功能都已上线。</small>
    </>
  )
}
export function HubDetails({
  p,
  data,
  archived,
  move,
}: {
  p: Member
  data: HubOverview
  archived: boolean
  move: () => void
}) {
  const { focus, setFocus, go, research } = useHub()
  const tab = tabFor(focus)
  const [confirm, ask] = useState(false)
  const { changes, files } = p.content
  const groups = research?.groups.filter((g) => g.members.includes(p)) ?? []
  const upstream = p.status?.dependencies.filter((d) => d.status === 'confirmed') ?? []
  const downstream =
    research?.projects.filter((x) =>
      x.status?.dependencies.some((d) => d.project === p.id && d.status === 'confirmed'),
    ) ?? []
  const select = (name: Tab, next: ProjectFocus = name) => {
    setFocus(next)
    ask(false)
  }
  const totals = <Totals p={p} active={focus} select={(key) => select(tabFor(key), key)} />
  const sources = [
    ...new Set(
      [
        'projects/registry.json',
        'projects/' + p.id + '/status.json',
        'projects/' + p.id + '/README.md',
        p.reports[0]?.path,
        ...p.own.slice(0, 2).map((c) => 'changes/' + c.id + '.json'),
      ].filter((f) => data.files.includes(f)),
    ),
  ]
  const byWork = (match: (w: Member['tasks'][number]) => boolean) => (
    <Rows
      rows={p.tasks.filter(match).map((w) => ({
        title: w.priority + ' · ' + w.title,
        note: workStages[w.status] + (w.next ? ' · ' + w.next : ''),
        source: 'projects/' + p.id + '/status.json',
      }))}
    />
  )
  return (
    <>
      <div className="hub-hero hub-flex">
        <ProjectIcon p={p} />
        <h1>{p.name}</h1>
        <span className="hub-stage" data-status={p.stage}>
          {p.stage}
        </span>
        <span className="hub-grow" />
        <RepoLink p={p} />
        {confirm ? (
          <>
            <small>仅影响本机</small>
            <button onClick={move}>{archived ? '确认恢复' : '确认归档'}</button>
            <button onClick={() => ask(false)}>取消</button>
          </>
        ) : (
          <button onClick={() => ask(true)}>{archived ? '恢复项目' : '归档项目'}</button>
        )}
      </div>
      <small>
        {p.repo ?? p.id}　·　{p.version || '版本未登记'}　·　更新于 {p.updated || '—'}
      </small>
      <nav className="hub-detail-tabs" aria-label="项目详情">
        {tabs.map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => select(t)}>
            {t}
          </button>
        ))}
      </nav>
      {tab === '项目概览' && (
        <>
          <p>{p.scope}</p>
          {totals}
          <div className="hub-profile">
            <div className="hub-progress">
              <span>所属产品</span>
              <div>
                {groups.length
                  ? groups.map((g) => (
                      <button key={g.id} onClick={() => go('product:' + g.id)}>
                        所属产品 · {g.name} ›
                      </button>
                    ))
                  : '未登记'}
              </div>
            </div>
            <div className="hub-progress">
              <span>目标用户</span>
              {p.audience || '未登记'}
            </div>
            <div className="hub-progress">
              <span>当前版本</span>
              {p.version || '未登记'}
            </div>
            <div className="hub-progress">
              <span>项目状态</span>
              {p.stage}
            </div>
          </div>
          <Section body={p.readme} name="项目介绍" />
          <h2>
            最近进展
            <span className="hub-grow" />
            <button onClick={() => select('研发动态')}>全部动态 ›</button>
          </h2>
          <Rows rows={p.recent.slice(0, 3)} />
          <h2>
            下一步
            <span className="hub-grow" />
            <button onClick={() => select('研发进度')}>全部进度 ›</button>
          </h2>
          <p>{p.next || '尚未登记'}</p>
          {p.risk[0] && (
            <button className="hub-warning" onClick={() => select('质量与风险', 'risk')}>
              风险 · {p.risk[0].title} ›
            </button>
          )}
          <h2>资料来源</h2>
          <Docs paths={sources} />
          <div className="hub-actions">
            <button className="hub-btn" onClick={() => reserved('生成稿件')}>
              <IconSparkle />
              生成稿件
            </button>
            <button className="hub-btn" onClick={() => reserved('发稿')}>
              <IconSend />
              发稿
            </button>
          </div>
          <Posts p={p} data={data} />
        </>
      )}
      {tab === '研发进度' && (
        <>
          {totals}
          {focus !== 'todo' && (
            <>
              <h2>已完成</h2>
              <Rows rows={p.done} />
            </>
          )}
          {focus !== 'done' && (
            <>
              <h2>待办</h2>
              <Rows rows={p.todo} />
            </>
          )}
          {focus === 'done' || focus === 'todo' ? (
            <button className="hub-doc-link" onClick={() => select('研发进度')}>
              查看全部研发进度
            </button>
          ) : (
            <>
              <h2>开发中</h2>
              {byWork((w) => w.status === 'doing')}
              <h2>阻塞事项</h2>
              {byWork((w) => w.status === 'blocked')}
              <h2>里程碑</h2>
              {byWork((w) => w.kind === 'milestone')}
              {p.status && (
                <details>
                  <summary>工作项与核验依据</summary>
                  <Records status={p.status} section="work" />
                </details>
              )}
              <h2>跨仓变更 · {changes.length}</h2>
              {changes.map((c) => (
                <ChangeRow key={c.id} change={c} />
              ))}
            </>
          )}
        </>
      )}
      {tab === '功能清单' && <Features p={p} />}
      {tab === '研发动态' && <Activity key={focus} p={p} daily={focus === 'daily'} />}
      {tab === '技术架构' && (
        <>
          <Section body={p.readme} name="技术架构" />
          <Section body={p.readme} name="技术栈" />
          <h2>上下游依赖</h2>
          {upstream.length || downstream.length ? (
            <div className="hub-flow">
              <div>
                {downstream.map((x) => (
                  <button key={x.id} onClick={() => go('project:' + x.id)}>
                    {x.name} →
                  </button>
                ))}
              </div>
              <b>{p.name}</b>
              <div>
                {upstream.map((d) => (
                  <button key={d.project + d.type} onClick={() => go('project:' + d.project)}>
                    → {d.project}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <p>尚未登记已确认的依赖关系。</p>
          )}
          {p.status && <Records section="dependencies" status={p.status} />}
          <h2>架构资料</h2>
          <Docs paths={files.filter((f) => /架构|architecture|技术栈|拓扑/i.test(f))} />
          <h2>接口契约</h2>
          <Docs paths={files.filter((f) => f.startsWith('contracts/'))} />
        </>
      )}
      {tab === '质量与风险' && (
        <>
          {totals}
          <h2>风险事项</h2>
          <Rows rows={p.risk} />
          {p.status ? <Records status={p.status} section="tests" /> : <h2>测试结果</h2>}
          <Section body={p.readme} name="测试结果" />
          <Docs paths={p.reports.slice(0, 3).map((d) => d.path)} />
          <h2>已知问题</h2>
          {byWork((w) => w.kind === 'issue')}
          <h2>技术债务</h2>
          {byWork((w) => w.kind === 'debt')}
          <Section body={p.readme} name="技术债务" />
          <h2>跨仓验收记录</h2>
          {changes.map((c) => (
            <ChangeRow key={c.id} change={c} />
          ))}
        </>
      )}
      {tab === '未来规划' && (
        <>
          <h2>用户需求</h2>
          {groups.flatMap((g) =>
            g.status.needs.map((n) => (
              <p key={g.id + '/' + n.id}>
                {g.name} · {n.status === 'confirmed' ? '已确认' : '待确认'} · {n.title}　
                <small>{n.source}</small>
              </p>
            )),
          )}
          {!groups.some((g) => g.status.needs.length) && <p>未登记产品需求。</p>}
          <h2>下一步</h2>
          <Rows rows={p.todo} />
          {p.status?.questions.map((q, i) => (
            <p key={i}>待确认 · {q}</p>
          ))}
          <h2>产品路线图</h2>
          <Docs paths={groups.map((g) => g.readme).filter((f) => data.files.includes(f))} />
          <Section body={p.readme} name="研发路线图" />
          <h2>下一版本计划</h2>
          <p>{sectionText(p.readme, '下一版本计划') || '尚未单独登记下一版本计划。'}</p>
        </>
      )}
      {tab === '知识与决策' && (
        <>
          {p.status ? <Records status={p.status} section="decisions" /> : <h2>历史决策</h2>}
          <Section body={p.readme} name="历史决策" />
          <h2>研究与经验</h2>
          <Docs
            paths={[
              ...new Set([
                ...files.filter((f) => f.startsWith('knowledge/')),
                ...p.reports.map((d) => d.path),
              ]),
            ]}
          />
          <Materials p={p} />
        </>
      )}
    </>
  )
}
