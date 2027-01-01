import type { Rollup } from './use-project-rollup'

/** What the last update wrote, item by item, next to the document. */
export function RollupChanges({
  rollup: r,
  jump,
  close,
}: {
  rollup: Rollup
  jump: (title: string) => void
  close: () => void
}) {
  const v = r.view
  const last = v?.last
  if (!v || !last || last.undone || last.date !== v.date) return null
  const skipped = v.state.run?.branches.filter((b) => b.skipped) ?? []
  return (
    <aside className="ru-changes" aria-label="查看改动">
      <header>
        <b>{last.diff ? '全文改动' : '本次改动 · ' + last.entries.length + ' 处'}</b>
        <button disabled={r.busy} onClick={r.undo}>
          撤销
        </button>
        <button aria-label="关闭" title="关闭" onClick={close}>
          ✕
        </button>
      </header>
      <div>
        {last.diff && (
          <div className="ru-diff">
            {last.diff.map((line, i) => (
              <div key={i} data-op={line[0]}>
                {line}
              </div>
            ))}
          </div>
        )}
        {!last.diff &&
          last.entries.map((e) => (
            <article key={e.id}>
              <small>
                {e.group}
                {e.created ? ' · 新增事项' : ''} · 来自 {r.name(e.projectId)}
              </small>
              <button className="ru-link" title="在正文中定位" onClick={() => jump(e.title)}>
                {e.title}
              </button>
              <p>{e.text}</p>
              {e.plan?.state === 'filled' && <p className="ru-plan">计划已填入：{e.plan.text}</p>}
              {e.plan && e.plan.state !== 'filled' && (
                <div className="ru-plan suggested">
                  <span>
                    {e.section ? e.title + '建议（原文未改）' : '计划建议（你的计划没有改）'}
                  </span>
                  <p style={{ whiteSpace: 'pre-wrap' }}>{e.plan.text}</p>
                  <button
                    disabled={r.busy || e.plan.state === 'adopted'}
                    onClick={() => r.adoptPlan(e.id)}
                  >
                    {e.section
                      ? e.plan.state === 'adopted'
                        ? '已采用'
                        : '采用建议'
                      : e.plan.state === 'adopted'
                        ? '已加入计划'
                        : '加入计划'}
                  </button>
                </div>
              )}
            </article>
          ))}
        {skipped.length > 0 && (
          <article>
            <small>没有写入</small>
            {skipped.map((b) => (
              <p key={b.projectId}>
                {r.name(b.projectId)}：{b.summary || b.reason}
              </p>
            ))}
          </article>
        )}
      </div>
    </aside>
  )
}
