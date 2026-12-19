import { useHub } from './hub-context'
import { deliveryLabels, stages, testLabels, type Family, type Member } from './research-model'
import { visit } from './navigation'

export function Records({
  status: s,
  section,
}: {
  status: NonNullable<Family['status'] | Member['status']>
  section: 'work' | 'pending' | 'tests' | 'decisions' | 'dependencies'
}) {
  const { go, research } = useHub()
  const links = (paths: string[]) => <Evidence paths={paths} />
  if (section === 'work' || section === 'pending') {
    const items =
      'work' in s ? [...s.work].sort((a, b) => a.priority.localeCompare(b.priority)) : s.features
    const rows = section === 'pending' ? items.filter((w) => w.status !== 'verified') : items
    return (
      <>
        {!rows.length && <p>{items.length ? '暂无待办' : '未登记'}</p>}
        {rows.map((w) => (
          <div className="hub-record" key={w.id}>
            <b>
              {'priority' in w ? w.priority + ' · ' : ''}
              {w.title}
            </b>
            {' · '}
            {stages[w.status]}
            {'acceptance' in w && <p>验收 · {w.acceptance}</p>}
            {w.next && <p>下一步 · {w.next}</p>}
            {'change' in w && w.change && (
              <button onClick={() => go('change:' + w.change)}>{w.change} ›</button>
            )}
            {links(w.evidence)}
            {'acceptance' in w && !w.rollout && <p>上线范围 · 待核实</p>}
            {'rollout' in w && w.rollout && (
              <>
                <p>
                  {deliveryLabels[w.rollout.status]} · {w.rollout.scope} · {w.rollout.version} ·{' '}
                  {w.rollout.date}
                </p>
                {links(w.rollout.evidence)}
              </>
            )}
          </div>
        ))}
        {section === 'work' && !!s.questions.length && <h3>资料待确认</h3>}
        {section === 'work' && s.questions.map((q, i) => <p key={i}>待确认 · {q}</p>)}
      </>
    )
  }
  if (section === 'tests')
    return (
      <>
        <h2>
          {s.name} · 测试记录 {s.tests.length || '未登记'}
        </h2>
        {[...s.tests]
          .reverse()
          .sort((a, b) => b.date.localeCompare(a.date))
          .map((t) => (
            <div key={t.id} className="hub-record">
              <b>
                {t.result ? testLabels[t.result] : '依据不可用，待核实'}　{t.item}
              </b>
              <time>{t.date}</time>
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
          {s.name} · 依赖 {s.dependencies.length || '未登记'}
        </h2>
        {s.dependencies.map((d, i) => (
          <div key={i} className="hub-record">
            <button onClick={() => go('project:' + d.project)}>
              {d.project}
              {research?.projects.some((p) => p.id === d.project && p.archived) && ' · 已归档'} ›
            </button>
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
        {s.name} · 历史决策 {s.decisions.length || '未登记'}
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

export function Evidence({ paths: list }: { paths: string[] }) {
  const { go } = useHub()
  return [...new Set(list)].map((path) => (
    <button
      className="hub-doc-link"
      key={path}
      title={path}
      onClick={() => (path.startsWith('https://') ? void visit(path, path) : go('file:' + path))}
    >
      {path.replace(
        /^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:blob|commit)\/([a-f0-9]{8})[a-f0-9]{32}/,
        '$1@$2',
      )}{' '}
      {path.startsWith('https://') ? '↗' : '›'}
    </button>
  ))
}
