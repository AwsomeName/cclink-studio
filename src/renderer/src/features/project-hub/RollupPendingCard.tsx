import { useMemo, useState } from 'react'
import { handoffLabels } from '@shared/agent-handoff'
import type { RollupView } from '@shared/project-rollup'
import type { Rollup } from './use-project-rollup'
function diffHunks(lines: string[]) {
  let added = 0,
    removed = 0,
    end = 0
  const hunks: string[] = []
  for (const [i, line] of lines.entries()) {
    if (line[0] === ' ') continue
    if (line[0] === '+') added++
    else removed++
    const start = Math.max(end, i - 3)
    if (start > end) hunks.push('… 已折叠 ' + (start - end) + ' 行 …')
    end = Math.min(lines.length, i + 4)
    hunks.push(...lines.slice(start, end))
  }
  if (end < lines.length) hunks.push('… 已折叠 ' + (lines.length - end) + ' 行 …')
  return { added, removed, hunks }
}
export function RollupPendingCard({
  rollup: r,
  candidate: c,
}: {
  rollup: Rollup
  candidate: NonNullable<RollupView['candidate']>
}) {
  const [blocks, toggle] = useState(false)
  const [expanded, expand] = useState(false)
  const { added, removed, hunks } = useMemo(() => diffHunks(c.diff), [c.diff])
  const replay = c.mode === 'replay'
  const lines = expanded ? c.diff : hunks
  return (
    <section className="ru-pending" aria-label="待应用候选结果">
      <header>
        <b>
          {replay
            ? '重新汇总今日汇报 · 确认对比'
            : c.mode === 'rewrite'
              ? '重排全文 · 确认对比'
              : '和你的修改重叠 · 请核对'}
        </b>
        {!c.previewError && (
          <span>
            +{added} 新增 / -{removed} 删除
          </span>
        )}
        {c.engine && (
          <span>
            {handoffLabels[c.engine.slot]} / {c.engine.model ?? '模型未报告'}
          </span>
        )}
      </header>
      <div className="ru-tabs">
        <span>
          {c.changed
            ? c.mode !== 'incremental'
              ? '正文已变化，请取消后重新汇总。'
              : '正文已变化，请重新核对最新差异。'
            : replay
              ? '已结合今日汇报重新编写全文。确认后才写入正文和汇报记录。'
              : c.mode === 'rewrite'
                ? '已根据现有资料编写全文。确认后才会替换正文，取消则保留原文。'
                : '你改过的内容没有动，请核对差异。'}
        </span>
        <button aria-pressed={!blocks} onClick={() => toggle(false)}>
          逐行对比
        </button>
        {!blocks && hunks.some((line) => line.startsWith('…')) && (
          <button onClick={() => expand(!expanded)}>{expanded ? '仅看改动' : '展开全部'}</button>
        )}
        {c.blocks && (
          <button aria-pressed={blocks} onClick={() => toggle(true)}>
            按条目查看
          </button>
        )}
      </div>
      <div className="ru-diff">
        {c.previewError && (
          <div role="alert">
            {c.previewError} <button onClick={r.reload}>重新读取</button>
          </div>
        )}
        {c.conflict && !c.previewError && (
          <div className="ru-note">这份汇报之前写入的内容你已改过，写入后请检查是否重复。</div>
        )}
        {c.warnings.map((w, i) => (
          <div className="ru-note" key={i}>
            {w.heading} · {w.message}
          </div>
        ))}
        {blocks
          ? c.blocks?.map((b) => (
              <article key={b.id}>
                <b>
                  {b.reportDate} · report/{b.projectId} →{' '}
                  {c.branches.find((x) => x.projectId === b.projectId)?.target}
                </b>
                <p>{b.text}</p>
                {b.images.join(' ')}
              </article>
            ))
          : lines.map((line, i) => (
              <div data-op={line[0]} key={i}>
                {line}
              </div>
            ))}
      </div>
      <footer>
        <button disabled={r.busy} onClick={r.discard}>
          {c.mode !== 'incremental' ? '取消' : '不写入'}
        </button>
        <button
          className="ru-primary"
          disabled={r.busy || !!c.previewError || (c.mode !== 'incremental' && c.changed)}
          onClick={r.apply}
        >
          {replay ? '确认写入' : c.mode === 'rewrite' ? '确认替换正文' : '写入正文'}
        </button>
      </footer>
    </section>
  )
}
