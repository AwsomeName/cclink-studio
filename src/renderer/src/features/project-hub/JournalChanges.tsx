import { useState } from 'react'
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
type Props = {
  day: JournalDay
  view: JournalView
  jump: (id: string) => void
  evidence: (id: string) => void
}
export function JournalChanges({ day, view, jump, evidence }: Props) {
  const { panorama: p } = useHub()
  const [mode, setMode] = useState('我的修改')
  const [confirm, setConfirm] = useState<number>()
  const previous = view.previous
  const editable = day.date === view.today
  const auto = day.sources.filter((s) => s.status === '有更新' || s.status === '部分记录')
  const reports = previous
    ? day.reports.filter((s) => previous.reports.find((r) => r.id === s.id)?.summary !== s.summary)
    : []
  const allIds = new Set([...day.nodes, ...(previous?.nodes ?? [])].map((n) => n.id))
  const full = previous
    ? Array.from(allIds)
        .map((id) => ({
          before: previous.nodes.find((n) => n.id === id),
          after: day.nodes.find((n) => n.id === id),
        }))
        .filter(({ before, after }) => !before || !after || journalFields(before, after).length)
    : []
  return (
    <div className="pj-log">
      <div className="pj-tools">
        {['我的修改', 'AI 与资料更新', '全天变化'].map((m) => (
          <button
            key={m}
            aria-pressed={mode === m}
            onClick={() => {
              setMode(m)
              setConfirm(undefined)
            }}
          >
            {m}
          </button>
        ))}
      </div>
      {mode !== '我的修改' && (
        <>
          <p>
            {previous
              ? previous.date + ' ' + stamp(previous.saved) + ' 最后保存 → '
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
      {mode === '全天变化' &&
        previous &&
        full.map(({ before, after }) => (
          <article key={(before ?? after)!.id}>
            <header>
              <b>{(after ?? before)!.title}</b>
              {after && <button onClick={() => jump(after.id)}>跳回正文 ›</button>}
            </header>
            <ChangedNode before={before} after={after} />
          </article>
        ))}
      {(mode === '我的修改' || (mode === '全天变化' && !previous)) && (
        <>
          {!day.history.length && <p>当日还没有手动修改。</p>}
          {day.history
            .map(({ before, after, time, undo }, index) => {
              const n = (after ?? before)!
              return (
                <article key={index}>
                  <header>
                    <b>{n.title}</b>
                    {stamp(time)} · {undo ? '撤销' : '手动修改'}
                    {editable && (
                      <button disabled={p.saving} onClick={() => setConfirm(index)}>
                        撤销此项修改
                      </button>
                    )}
                    {day.nodes.some((x) => x.id === n.id) && (
                      <button onClick={() => jump(n.id)}>跳回正文 ›</button>
                    )}
                  </header>
                  {confirm === index && (
                    <div className="pj-tools">
                      {before ? '仅还原本次修改的字段。' : '将移除这次新增的事项或分组。'}
                      <button onClick={() => setConfirm(undefined)}>取消</button>
                      <button
                        disabled={p.saving}
                        onClick={async () => {
                          await p.change({
                            kind: 'undo',
                            date: day.date,
                            revision: day.revision,
                            index,
                          })
                          setConfirm(undefined)
                        }}
                      >
                        确认撤销
                      </button>
                    </div>
                  )}
                  <ChangedNode before={before} after={after} />
                </article>
              )
            })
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
}: Omit<Props, 'evidence'> & { focus: string }) {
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
            {view.policy.ai ? 'AI 摘要已开启' : '仅本机展示'}
          </summary>
          <p>
            进入项目管理时读取所选仓库默认分支的提交标题、时间与编号，每天一次。新增地址需要重新选择。不会读取代码正文或写回仓库。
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
          <h3>关联事项</h3>
          {linked.map((n) => (
            <button key={n.id} onClick={() => jump(n.id)}>
              {day.nodes.find((x) => x.id === n.parent)?.title} · {n.title} ›
            </button>
          ))}
          {!linked.length && <p>暂无关联事项。可在正文点击事项名称关联项目。</p>}
        </article>
      </div>
    </>
  )
}
