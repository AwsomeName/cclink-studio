import { useState } from 'react'
import { handoffLabels } from '@shared/agent-handoff'
import type { RunState, DocumentState } from '@shared/project-rollup'
import type { Rollup } from './use-project-rollup'
type Props = { rollup: Rollup; open: () => void }
const states: Record<RunState, string> = {
  idle: '等待',
  collecting: '收集汇报',
  archiving: '归档中',
  synthesizing: '整理中',
  succeeded: '完成',
  partial: '部分完成',
  skipped: '已跳过',
  failed: '失败',
}
const documents: Record<DocumentState, string> = {
  'carried-over': '仅顺延底稿',
  synthesized: '已整理',
  unprocessed: '待整理',
  'pending-apply': '有待应用内容',
}
export function RollupActions({ rollup: r, open }: Props) {
  const [replace, setReplace] = useState<string>()
  const candidate = r.view?.candidate
  const confirming = candidate && replace === candidate.id
  return (
    <>
      <button
        type="button"
        className="toolbar-context-command pj-rules-run"
        disabled={r.busy || !r.view || !!r.view.candidate}
        onClick={() => r.start('incremental')}
      >
        增量整理
      </button>
      <button
        type="button"
        className="toolbar-context-command"
        disabled={r.busy || !r.view}
        onClick={() => {
          if (candidate && !confirming) {
            setReplace(candidate.id)
            return
          }
          setReplace(undefined)
          void r.start('rewrite')
        }}
      >
        {confirming ? '确认重写并替换当天候选' : '按规则重写'}
      </button>
      {confirming && (
        <button
          type="button"
          className="toolbar-context-command"
          onClick={() => setReplace(undefined)}
        >
          取消
        </button>
      )}
      <button type="button" className="toolbar-context-command" onClick={open}>
        更新依据
      </button>
    </>
  )
}
export function RollupStatusStrip({
  rollup: r,
  open,
  compact,
  openSettings,
  returnToDocument,
}: {
  rollup: Rollup
  open?: () => void
  compact?: boolean
  openSettings: () => void
  returnToDocument: () => void
}) {
  const v = r.view
  const run = v?.state.run?.date === v?.date ? v?.state.run : undefined
  const next = run?.reason?.next
  const engine = run?.engine
  const failed = run?.attempts.filter((a) => a.outcome !== 'used') ?? []
  const accepted = run?.branches.filter((b) => b.result === 'accepted').length ?? 0
  const late = v?.state.late.length ?? 0
  const remaining = v?.documentState === 'unprocessed'
  const activity = (run && !run.endedAt) || v?.candidate
  const retryKind = run?.trigger === 'rewrite' ? 'rewrite' : 'incremental'
  return (
    <div className="ru-strip" role="status">
      {v && (
        <>
          <span>
            今日文档{' '}
            <b className={'ru-pill ' + v.documentState}>
              {remaining ? '还有 ' + late + ' 份汇报未整理' : documents[v.documentState]}
            </b>
          </span>
          <span>
            本次运行{' '}
            <b className={'ru-pill ' + (run?.state ?? 'idle')}>
              {states[run?.state ?? 'idle']}
              {run?.endedAt
                ? ' · ' +
                  new Date(run.endedAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })
                : ''}
            </b>
          </span>
          {!run && !v.settings.autoEnabled && <span>本机未开启自动汇总</span>}
          {!compact && engine && (
            <code>
              {handoffLabels[engine.slot]} / {engine.model ?? '模型未报告'} ·{' '}
              {(engine.ms / 1000).toFixed(1)} 秒
            </code>
          )}
          {!compact && failed.length > 0 && (
            <span className="ru-note">
              {[...new Set(failed.map((a) => handoffLabels[a.slot] + ' ' + a.reason))].join('，')}
              {engine && run?.attempts.at(-1)?.outcome === 'used'
                ? '，本次使用' + handoffLabels[engine.slot]
                : ''}
            </span>
          )}
          {!compact && !!run?.branches.length && (
            <span>
              {accepted} 个已接收 · {run.branches.length - accepted} 个已拒收
            </span>
          )}
          {run?.step && <span>{run.step}</span>}
          {run?.reason && <span className="ru-note">{run.reason.message}</span>}
          {v.recoveryWarning && <span role="alert">{v.recoveryWarning}</span>}
          {v.state.checkWarning && <span className="ru-note">{v.state.checkWarning}</span>}
          {(next === 'open-settings' || v.state.checkWarning) && (
            <button onClick={openSettings}>数据来源</button>
          )}
          {next === 'open-document' && <button onClick={returnToDocument}>返回正文</button>}
          {next === 'retry' && !v.candidate && (
            <button
              disabled={r.busy}
              onClick={async () => {
                if (await r.start(retryKind)) returnToDocument()
              }}
            >
              重新整理
            </button>
          )}
          {compact && activity && (
            <button onClick={returnToDocument}>
              {v.candidate ? '返回正文核对' : '返回正文查看'}
            </button>
          )}
          {run && !run.endedAt && <button onClick={r.cancel}>取消运行</button>}
          {!compact && late > 0 && (
            <button
              className="ru-primary"
              disabled={r.busy || !!v.candidate}
              onClick={() => r.start(remaining ? 'incremental' : 'late')}
            >
              {remaining ? '增量整理剩余汇报' : '收到 ' + late + ' 份新汇报 · 手动补录'}
            </button>
          )}
          {!compact && v.state.archive === 'pending' && (
            <button disabled={r.busy} onClick={r.archive}>
              待归档 · 重试推送 main
            </button>
          )}
        </>
      )}
      {r.error && <span role="alert">{r.error}</span>}
      {r.readError && <button onClick={r.reload}>重新读取</button>}
      {open && (
        <button className="ru-link" onClick={open}>
          详情与设置 ›
        </button>
      )}
    </div>
  )
}
