import { useHub } from './hub-context'
import { stages, type Family, type Member } from './research-model'
import { visit } from './navigation'

export function Records({
  status: s,
  section,
}: {
  status: NonNullable<Family['status'] | Member['status']>
  section: 'work' | 'tests' | 'decisions' | 'dependencies'
}) {
  const { go } = useHub()
  function links(list: string[]) {
    return [...new Set(list)].map((path) => (
      <button
        className="hub-doc-link"
        key={path}
        onClick={() =>
          path.startsWith('https://')
            ? void visit(path, path)
            : go(path.startsWith('changes/') ? 'change:' + path.slice(8, -5) : 'file:' + path)
        }
      >
        {path} ↗
      </button>
    ))
  }
  if (section === 'work')
    return (
      <>
        {('work' in s ? s.work : s.features).map((w) => (
          <div className="hub-record" key={w.id}>
            <b>
              {'priority' in w ? w.priority + ' · ' : ''}
              {w.title}
            </b>
            　{stages[w.status]}
            {'acceptance' in w && <p>验收 · {w.acceptance}</p>}
            {w.next && <p>下一步 · {w.next}</p>}
            {'change' in w && w.change && (
              <button onClick={() => go('change:' + w.change)}>{w.change} ›</button>
            )}
            {links(w.evidence)}
          </div>
        ))}
        {s.questions.map((q, i) => (
          <p key={i}>待确认 · {q}</p>
        ))}
      </>
    )
  if (section === 'tests')
    return (
      <>
        <h2>
          {s.name} · 测试记录 {s.tests.length}
        </h2>
        {[...s.tests]
          .reverse()
          .sort((a, b) => b.date.localeCompare(a.date))
          .map((t) => (
            <div key={t.id} className="hub-record">
              <b>
                {{ pass: '通过', partial: '部分通过', fail: '未通过' }[t.result]}　{t.item}
              </b>
              　{t.date}
              <p>{t.scope}</p>
              <p>{t.summary}</p>
              {links(t.evidence)}
            </div>
          ))}
      </>
    )
  if (!('work' in s)) return null
  if (section === 'dependencies')
    return (
      <>
        <h2>
          {s.name} · 依赖 {s.dependencies.length}
        </h2>
        {s.dependencies.map((d, i) => (
          <div key={i} className="hub-record">
            <button onClick={() => go('project:' + d.project)}>{d.project} ›</button>　
            {{ confirmed: '已确认', planned: '计划中', unknown: '待确认' }[d.status]} · {d.type}
            <p>{d.reason}</p>
            {links(d.contract ? [d.contract, ...d.evidence] : d.evidence)}
          </div>
        ))}
      </>
    )
  return (
    <>
      <h2>
        {s.name} · 历史决策 {s.decisions.length}
      </h2>
      {s.decisions.map((d) => (
        <div key={d.id} className="hub-record">
          {d.date}　{d.summary}
          {links(d.evidence)}
        </div>
      ))}
    </>
  )
}
