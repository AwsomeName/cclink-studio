import { useEffect, useState } from 'react'
import { handoffLabels } from '@shared/agent-handoff'
import { textSlots } from '@shared/runtime-order'
import type { RollupSettings } from '@shared/project-rollup'
import { resolveMarkdownImageSource } from '../markdown/markdown-image-source'
import { loadMarkdownImageBlob } from '../markdown/markdown-image-clipboard'
import type { Rollup } from './use-project-rollup'
function receiptText(value?: string) {
  if (!value) return '回执缺失'
  try {
    return JSON.stringify(
      JSON.parse(value),
      (key, item) => (key === 'fingerprints' ? undefined : item),
      2,
    )
  } catch {
    return '回执损坏'
  }
}
function Asset({ path, refPath }: { path: string; refPath: string }) {
  const [url, show] = useState('')
  const [large, expand] = useState(false)
  useEffect(() => {
    const file = resolveMarkdownImageSource(refPath, path)
    if (!file) return
    let live = true,
      object = ''
    void loadMarkdownImageBlob(file)
      .then((blob) => {
        if (live) {
          object = URL.createObjectURL(blob)
          show(object)
        }
      })
      .catch(() => {})
    return () => {
      live = false
      if (object) URL.revokeObjectURL(object)
    }
  }, [path, refPath])
  return url ? (
    <button onClick={() => expand(!large)}>
      <img style={{ maxWidth: large ? '100%' : 146 }} src={url} alt={refPath} />
    </button>
  ) : (
    <code>{refPath}</code>
  )
}
export function RollupSources({
  rollup: r,
  focus,
  jump,
}: {
  rollup: Rollup
  focus: string
  jump: (title: string) => void
}) {
  const [id, select] = useState(focus)
  const v = r.view
  if (!v) return <p role="status">{r.error || '正在读取汇总状态…'}</p>
  const { settings, state } = v
  const branches = state.run?.branches ?? []
  const current = branches.find((b) => b.projectId === id) ?? branches[0]
  const archive = { pending: '待归档', archived: '已归档 main', 'not-applicable': '不适用' }[
    state.archive
  ]
  return (
    <div className="ru-sources">
      {r.error && <p role="alert">{r.error}</p>}
      <p>综合编写使用当前正文、生成规则、所连汇总来源的产品和项目档案、研发计划及汇报。</p>
      <div className="ru-settings">
        <section>
          <b>整理引擎（看图不可用时仅整理文字）</b>
          <select
            aria-label="整理引擎"
            value={settings.preferredEngine}
            disabled={r.busy}
            onChange={(e) =>
              r.save({ preferredEngine: e.target.value as RollupSettings['preferredEngine'] })
            }
          >
            <option value="follow">跟随全局顺序</option>
            {textSlots.map((slot) => (
              <option key={slot} value={slot}>
                优先：{handoffLabels[slot]}
              </option>
            ))}
          </select>
          <small>
            {v.order.map((x) => handoffLabels[x]).join(' → ')}
            。不可用时顺延，失败后切换一次。OpenCode 不支持汇总。
          </small>
        </section>
        <section>
          <b>汇报归档 · {archive}</b>
          <small>
            {state.snapshotAt ? '快照 ' + new Date(state.snapshotAt).toLocaleString() : '尚无快照'}
            。本机目录无需推送，远端归档失败时可继续整理。
          </small>
          {state.archive === 'pending' && (
            <button disabled={r.busy} onClick={r.archive}>
              重新归档到 main
            </button>
          )}
        </section>
      </div>
      <div className="ru-evidence">
        <aside>
          {branches.map((b) => (
            <button
              key={b.projectId}
              aria-pressed={b === current}
              onClick={() => select(b.projectId)}
            >
              <b>{b.projectId}</b>
              <small>
                {b.result === 'rejected'
                  ? '已拒收'
                  : b.synthesisFailed
                    ? '整理失败'
                    : state.late.includes(b.projectId)
                      ? '待写入'
                      : b.skipped
                        ? '无实质进展'
                        : '已读取'}{' '}
                · report/{b.projectId}
              </small>
            </button>
          ))}
        </aside>
        {current ? (
          <article>
            <h3>
              {current.projectId} · {current.reportDate}
            </h3>
            {current.executions?.map((e) => (
              <p key={e.number}>
                第 {e.number} 份 · {e.date} ·{' '}
                {e.engine
                  ? handoffLabels[e.engine.slot] +
                    (e.engine.model ? ' / ' + e.engine.model : '') +
                    ' · ' +
                    e.engine.ms +
                    ' ms'
                  : '未生成'}
                {e.attempts
                  .filter((a) => a.outcome !== 'used')
                  .map((a) => (
                    <small key={a.slot}>
                      {' '}
                      · {handoffLabels[a.slot]}{' '}
                      {a.reason ?? (a.outcome === 'skipped' ? '已跳过' : '失败')}
                    </small>
                  ))}
              </p>
            ))}
            {current.reason && <p>{current.reason}</p>}
            {current.summary && <p>{current.summary}</p>}
            <code>reports/{current.projectId}/latest.json</code>
            <pre>{receiptText(current.receipt)}</pre>
            {current.images?.map(
              (p) =>
                r.path && (
                  <div key={p}>
                    <Asset path={r.path} refPath={p} />
                    {current.imageReasons?.[p] && <small>{current.imageReasons[p]}</small>}
                  </div>
                ),
            )}
            {current.target && (
              <div>
                正文定位 · {current.target}{' '}
                <button onClick={() => jump(current.target!)}>在正文中定位 ›</button>
              </div>
            )}
          </article>
        ) : (
          <p>还没有汇报记录。更新汇总后可在这里查看依据。</p>
        )}
      </div>
    </div>
  )
}
