import { useEffect, useMemo, useState } from 'react'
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
  const synthesizedRepos = new Set(day?.synthesis?.repos ?? [])
  const auto =
    day?.sources.filter(
      (s) =>
        s.status === '有更新' ||
        s.status === '部分记录' ||
        (s.status === '首次读取' && !!(s.summary || s.lastUpdate)) ||
        synthesizedRepos.has(s.repo) ||
        (s.lastUpdate?.date === day.date && !!s.lastUpdate.ai),
    ) ?? []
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
          {day.synthesis && (
            <p role="status">
              AI 综合整理（{stamp(day.synthesis.at)}）：{day.synthesis.detail}
            </p>
          )}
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
  const registered = useMemo(() => new Set(day.sources.map((s) => s.repo)), [day.sources])
  const sanitizePolicy = (raw: JournalPolicy): JournalPolicy => ({
    ...raw,
    repos: raw.repos.filter((repo) => registered.has(repo)),
  })
  const [policy, configure] = useState<JournalPolicy>(() => sanitizePolicy(view.policy))
  useEffect(() => {
    configure({
      ...view.policy,
      repos: view.policy.repos.filter((repo) => registered.has(repo)),
    })
  }, [view.policy, registered])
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
        <details className="pj-access" open={view.policy.repos.length === 0}>
          <summary>
            每日读取范围 · 已授权 {view.policy.repos.length} 个仓库 ·{' '}
            {view.policy.ai ? 'AI 综合整理已开启' : '仅采集提交与文档'}
          </summary>
          <p>
            每日首次进入或手动触发时，只读获取所选仓库默认分支的近期提交、变更文件、最新发布及关键文档（STUDIO_HOME.md、README.md、CHANGELOG.md、docs/README.md），不会写回仓库。
            开启 AI 后，将基于昨日/当前正文与采集依据综合整理今日文档，保留你的总体判断与计划。
          </p>
          <div className="pj-tools">
            <button
              onClick={() =>
                configure({ repos: day.sources.slice(0, 100).map((s) => s.repo), ai: true })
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
            允许当前 Agent 模型基于昨日/当前正文、各仓库近期提交变更与文档综合整理今日项目文档
          </label>
          <button
            disabled={p.collecting || p.saving || policy.repos.length > 100}
            onClick={async () => {
              const cleaned = sanitizePolicy(policy)
              const result = await p.change({
                kind: 'policy',
                date: day.date,
                revision: day.revision,
                policy: cleaned,
              })
              if (result) configure(sanitizePolicy(result.policy))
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
          {day.synthesis && (
            <p role="status">
              AI 综合整理（{stamp(day.synthesis.at)}）：{day.synthesis.detail}
            </p>
          )}
          {active && (
            <>
              <h3>{active.repo}</h3>
              <p>
                {active.status} · {active.branch || '默认分支'}{' '}
                {active.checked ? stamp(active.checked) : ''}
                {active.release ? ` · 最新版本 ${active.release.tag}` : ''}
              </p>
              <p>
                {active.before?.slice(0, 9) || '首次采集'} → {active.head?.slice(0, 9) || '—'}
              </p>
              {active.detail && <p role="status">{active.detail}</p>}
              {active.summary && <p>AI 摘要 · {active.summary}</p>}
              {!!active.docs?.length && (
                <p>
                  已读取仓库文档：{active.docs.map((d) => d.path).join('、')}
                </p>
              )}
              {!!active.changedFiles?.length && (
                <details>
                  <summary>近期变更文件 · {active.changedFiles.length} 个</summary>
                  <ul>
                    {active.changedFiles.map((f) => (
                      <li key={f.path}>
                        <code>{f.path}</code>（{f.status}
                        {f.additions !== undefined || f.deletions !== undefined
                          ? ` +${f.additions ?? 0}/-${f.deletions ?? 0}`
                          : ''}
                        ）
                      </li>
                    ))}
                  </ul>
                </details>
              )}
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
                  {c.body && <small>{c.body.slice(0, 120)}</small>}
                  <small>
                    {new Date(c.date).toLocaleString()}
                    {c.changedFiles !== undefined ? ` · ${c.changedFiles} 文件` : ''}
                    {c.additions !== undefined || c.deletions !== undefined
                      ? ` (+${c.additions ?? 0}/-${c.deletions ?? 0})`
                      : ''}
                  </small>
                </button>
              ))}
              <small>提交与文档记录只说明代码和资料现状。发布和实物验收请核对对应结果。</small>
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
