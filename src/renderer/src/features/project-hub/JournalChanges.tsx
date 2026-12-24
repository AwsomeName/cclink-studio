import { useMemo, useState } from 'react'
import { diffLines } from '@shared/diary-change-report'
import { stripCclinkMarkdownMetadata } from '@shared/markdown-document'
import {
  journalFields,
  type JournalDay,
  type JournalNode,
  type JournalView,
  type JournalPolicy,
  journalBrief as brief,
} from '@shared/hub-journal'
import { diffText } from '../space-views/diary-affairs'
import { useHub } from './hub-context'
import { visit } from './navigation'

export const stamp = (t: number) =>
  new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
function ChangeText({ before, after }: { before: string; after: string }) {
  const parts = before.length + after.length < 1800 ? diffText(before, after) : []
  return (
    <>
      {parts.length > 0 && (
        <div className="pj-diff">
          {parts.map((part, i) =>
            part.kind === 'add' ? (
              <ins key={i}>{part.text}</ins>
            ) : part.kind === 'del' ? (
              <del key={i}>{part.text}</del>
            ) : (
              <span key={i}>{part.text}</span>
            ),
          )}
        </div>
      )}
      <div className="pj-pair">
        <div>
          <small>改动前</small>
          {before || '—'}
        </div>
        <div>
          <small>改动后</small>
          {after || '—'}
        </div>
      </div>
    </>
  )
}
const names = {
  title: '名称',
  progress: '进展记录',
  plan: '计划',
  links: '关联项目',
  rank: '顺序',
  pinned: '置顶',
  status: '状态',
  parent: '所属分组',
  id: '编号',
}
function ChangedNode({
  before,
  after,
}: {
  before?: JournalNode | null
  after?: JournalNode | null
}) {
  if (!before || !after)
    return (
      <p>
        {before ? '移除' : '新增'} ·{' '}
        {[(before ?? after)?.progress, (before ?? after)?.plan].filter(Boolean).join(' · ')}
      </p>
    )
  return (
    <>
      {journalFields(before, after).map((key) => (
        <div key={key}>
          <small>{!before.parent && key === 'progress' ? '总体判断' : names[key]}</small>
          <ChangeText before={String(before[key])} after={String(after[key])} />
        </div>
      ))}
    </>
  )
}
function DocumentChanges({ before, after }: { before?: string; after: string }) {
  const changes = useMemo(
    () =>
      before === undefined ? undefined : diffLines(stripCclinkMarkdownMetadata(before), after),
    [before, after],
  )
  if (!changes) return <p>没有更早一天的正文可比较。</p>
  if (!changes.diff.length) return <p>正文与上一份记录相同。</p>
  return (
    <>
      <p>
        与上一份正文相比 · 新增 {changes.added} 行，移除 {changes.removed} 行
      </p>
      <div className="pj-diff">
        {changes.diff.map((line, i) =>
          line.startsWith('+ ') ? (
            <ins key={i}>{line}</ins>
          ) : line.startsWith('- ') ? (
            <del key={i}>{line}</del>
          ) : (
            <span key={i}>{line}</span>
          ),
        )}
      </div>
    </>
  )
}
export function JournalChanges({
  day,
  view,
  text,
  evidence,
}: {
  day?: JournalDay
  view: JournalView
  text: string
  evidence: (id: string) => void
}) {
  const [mode, setMode] = useState('正文变化')
  const previous = view.previous
  const auto = day?.sources.filter((s) => s.status === '有更新' || s.status === '部分记录') ?? []
  const reports =
    day && previous
      ? day.reports.filter(
          (s) => previous.reports.find((r) => r.id === s.id)?.summary !== s.summary,
        )
      : []
  return (
    <div className="pj-log">
      <div className="pj-tools">
        {[
          '正文变化',
          ...(day ? ['AI 与资料更新'] : []),
          ...(day?.history.length ? ['早期修改记录'] : []),
        ].map((m) => (
          <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>
            {m}
          </button>
        ))}
      </div>
      {mode === '正文变化' && <DocumentChanges before={view.previousMarkdown} after={text} />}
      {mode === 'AI 与资料更新' && day && (
        <>
          <p>
            {previous
              ? previous.date + ' ' + stamp(previous.saved) + ' 资料快照 → '
              : '首次记录 · '}
            {day.date} {stamp(day.saved)}
          </p>
          {auto.map((s) => (
            <article key={s.repo}>
              <header>
                <b>{s.repo}</b>
                {stamp(s.checked)} · {s.status}
                <button onClick={() => evidence(s.projects[0])}>更新依据 ›</button>
              </header>
              <ChangeText
                before={brief(previous?.sources.find((x) => x.repo === s.repo))}
                after={brief(s) || s.commits[0]?.title || ''}
              />
            </article>
          ))}
          {reports.map((r) => (
            <article key={r.id}>
              <header>
                <b>{r.name}</b>汇总资料<button onClick={() => evidence(r.id)}>更新依据 ›</button>
              </header>
              <ChangeText
                before={previous?.reports.find((x) => x.id === r.id)?.summary ?? ''}
                after={r.summary}
              />
            </article>
          ))}
          {!auto.length && !reports.length && (
            <p>没有可比较的新增资料。首次读取、未授权和读取异常请查看更新依据。</p>
          )}
        </>
      )}
      {mode === '早期修改记录' && day && (
        <>
          <p>旧版结构化编辑留下的记录，仅供查阅。正文的撤销请使用编辑器。</p>
          {day.history
            .map(({ before, after, time, undo }, index) => (
              <article key={index}>
                <header>
                  <b>{(after ?? before)!.title}</b>
                  {stamp(time)} · {undo ? '撤销' : '手动修改'}
                </header>
                <ChangedNode before={before} after={after} />
              </article>
            ))
            .reverse()}
        </>
      )}
    </div>
  )
}

export function JournalSources({
  day,
  view,
  jump,
  focus,
}: {
  day: JournalDay
  view: JournalView
  jump: (title: string) => void
  focus: string
}) {
  const { panorama: p, go, research } = useHub()
  const [policy, configure] = useState<JournalPolicy>(view.policy)
  const [id, choose] = useState(focus)
  const active = day.sources.find((s) => s.projects.includes(id))
  const report = day.reports.find((r) => r.id === id)
  const linked = day.nodes.filter((n) =>
    n.links.some((link) => (active ? active.projects.includes(link) : link === id)),
  )
  const editable = day.date === view.today
  return (
    <>
      {editable && (
        <details className="pj-access">
          <summary>
            每日读取范围 · 已授权 {view.policy.repos.length} 个仓库 ·{' '}
            {view.policy.ai ? 'AI 摘要已开启' : '使用提交标题'}
          </summary>
          <p>
            打开项目文档时读取所选仓库默认分支的提交标题、时间与编号，每天一次。新增地址需要重新选择。不会读取代码正文或写回仓库。
            只有明确对应一个事项的新增提交才会补到进展开头。共享仓库或编辑中的内容留在这里核对。
          </p>
          <div className="pj-tools">
            <button
              onClick={() =>
                configure({ ...policy, repos: day.sources.slice(0, 100).map((s) => s.repo) })
              }
            >
              选择全部（最多 100）
            </button>
            <button onClick={() => configure({ repos: [], ai: false })}>全部取消</button>
          </div>
          {day.sources.map((s) => (
            <label key={s.repo}>
              <input
                type="checkbox"
                checked={policy.repos.includes(s.repo)}
                onChange={(e) =>
                  configure({
                    ...policy,
                    repos: e.target.checked
                      ? [...policy.repos, s.repo]
                      : policy.repos.filter((r) => r !== s.repo),
                  })
                }
              />
              {s.repo}
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              checked={policy.ai}
              onChange={(e) => configure({ ...policy, ai: e.target.checked })}
            />
            允许当前 Agent 模型处理新增提交标题并生成摘要，不发送个人判断和计划
          </label>
          <button
            disabled={p.collecting || p.saving || policy.repos.length > 100}
            onClick={async () => {
              const result = await p.change({
                kind: 'policy',
                date: day.date,
                revision: day.revision,
                policy,
              })
              if (result) configure(result.policy)
            }}
          >
            保存读取范围
          </button>
        </details>
      )}
      <div className="pj-evidence">
        <aside>
          {day.sources.map((s) => (
            <button key={s.repo} aria-pressed={s === active} onClick={() => choose(s.projects[0])}>
              <b>{s.repo}</b>
              <small>
                {s.checked ? s.status : view.policy.repos.includes(s.repo) ? '待读取' : '未授权'} ·{' '}
                {s.projects.length} 个项目
              </small>
            </button>
          ))}
          {day.reports
            .filter((r) => !day.sources.some((s) => s.projects.includes(r.id)))
            .map((r) => (
              <button key={r.id} aria-pressed={id === r.id} onClick={() => choose(r.id)}>
                {r.name}
                <small>{r.repo ? '未纳入采集' : '无代码仓库'}</small>
              </button>
            ))}
        </aside>
        <article>
          {active && (
            <>
              <h3>{active.repo}</h3>
              <p>
                {active.status} · {active.branch || '默认分支'}{' '}
                {active.checked ? stamp(active.checked) : ''}
              </p>
              <p>
                {active.before?.slice(0, 9) || '无基线'} → {active.head?.slice(0, 9) || '—'}
              </p>
              {active.detail && <p role="status">{active.detail}</p>}
              {active.summary && <p>AI 摘要 · {active.summary}</p>}
              {active.commits.map((c) => (
                <button
                  className="pj-commit"
                  key={c.sha}
                  onClick={() =>
                    void visit('https://github.com/' + active.repo + '/commit/' + c.sha, c.title)
                  }
                >
                  <code>{c.sha.slice(0, 8)}</code>
                  {c.title}
                  <small>{new Date(c.date).toLocaleString()}</small>
                </button>
              ))}
              <small>提交记录只说明代码有变化。发布和实物验收请核对对应结果。</small>
            </>
          )}
          {day.reports
            .filter((r) => (active ? active.projects.includes(r.id) : r === report))
            .map((r) => (
              <div key={r.id}>
                <h3>{r.name}</h3>
                <p>{r.summary}</p>
                <small>
                  {r.path} · {day.revisionId?.slice(0, 8) || '本机汇总目录'}
                </small>
                {editable && research?.data.files.includes(r.path) && (
                  <button onClick={() => go('file:' + r.path)}>查看现有汇总资料 ›</button>
                )}
              </div>
            ))}
          <h3>关联事项 · 汇总资料</h3>
          {linked.map((n) => (
            <button key={n.id} title="在正文中定位" onClick={() => jump(n.title)}>
              {day.nodes.find((x) => x.id === n.parent)?.title} · {n.title} ›
            </button>
          ))}
          {!linked.length && <p>暂无关联事项。</p>}
        </article>
      </div>
    </>
  )
}
