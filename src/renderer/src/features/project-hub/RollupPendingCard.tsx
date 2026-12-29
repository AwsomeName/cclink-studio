import { useState } from 'react'
import { handoffLabels } from '@shared/agent-handoff'
import type { RollupView } from '@shared/project-rollup'
import type { Rollup } from './use-project-rollup'
export function RollupPendingCard({
  rollup: r,
  candidate: c,
}: {
  rollup: Rollup
  candidate: NonNullable<RollupView['candidate']>
}) {
  const [blocks, toggle] = useState(false)
  const [count, show] = useState(250)
  return (
    <section className="ru-pending" aria-label="待应用候选结果">
      <header>
        <b>待应用候选结果 · {c.mode === 'rewrite' ? '按规则重写' : '增量整理'}</b>
        {c.engine && (
          <span>
            {handoffLabels[c.engine.slot]} / {c.engine.model ?? '模型未报告'}
          </span>
        )}
        <span className="ru-pill synthesized">已落盘保存 · 重启不丢</span>
      </header>
      <div className="ru-tabs">
        <span>
          {c.changed
            ? '正文已变化，请重新核对最新差异。'
            : c.mode === 'rewrite'
              ? '确认后才会替换正文。'
              : '手改或草稿已保留，请核对差异。'}
        </span>
        <button aria-pressed={!blocks} onClick={() => toggle(false)}>
          逐行对比 (Diff)
        </button>
        {c.blocks && (
          <button aria-pressed={blocks} onClick={() => toggle(true)}>
            按插入块查看
          </button>
        )}
      </div>
      <div className="ru-diff">
        {c.conflict && (
          <div className="ru-note">原条目或定位已变化，请检查新增条目及待归类进展。</div>
        )}
        {c.warnings.map((w, i) => (
          <div className="ru-note" key={i}>
            {w.heading} · {w.message}
          </div>
        ))}
        {blocks ? (
          c.blocks?.map((b) => (
            <article key={b.id}>
              <b>
                {b.reportDate} · report/{b.projectId} →{' '}
                {c.branches.find((x) => x.projectId === b.projectId)?.target}
              </b>
              <p>{b.text}</p>
              {b.images.join(' ')}
            </article>
          ))
        ) : (
          <>
            {c.diff.slice(0, count).map((line, i) => (
              <div data-op={line[0]} key={i}>
                {line}
              </div>
            ))}
            {count < c.diff.length && (
              <button onClick={() => show(count + 250)}>
                继续查看（余 {c.diff.length - count} 行）
              </button>
            )}
          </>
        )}
      </div>
      <footer>
        <button disabled={r.busy} onClick={r.discard}>
          放弃候选
        </button>
        <button className="ru-primary" disabled={r.busy} onClick={r.apply}>
          基于最新正文安全应用
        </button>
      </footer>
    </section>
  )
}
