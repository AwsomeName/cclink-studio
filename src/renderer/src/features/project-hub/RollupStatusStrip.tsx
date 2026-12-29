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
export function RollupStatusStrip({ rollup: r, open }: Props) {
  const v = r.view
  const run = v?.state.run
  const engine = run?.engine
  const failed = run?.attempts.filter((a) => a.outcome !== 'used') ?? []
  const accepted = run?.branches.filter((b) => b.result === 'accepted').length ?? 0
  const late = v?.state.late.length ?? 0
  return (
    <div className="ru-strip" role="status">
      {v && (
        <>
          <span>
            今日文档 <b className={'ru-pill ' + v.documentState}>{documents[v.documentState]}</b>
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
          {engine && (
            <code>
              {handoffLabels[engine.slot]} / {engine.model ?? '模型未报告'} ·{' '}
              {(engine.ms / 1000).toFixed(1)} 秒
            </code>
          )}
          {failed.length > 0 && (
            <span className="ru-note">
              {failed.map((a) => handoffLabels[a.slot] + ' ' + a.reason).join('，')}
              {engine ? '，已切换到' + handoffLabels[engine.slot] : ''}
            </span>
          )}
          {!!run?.branches.length && (
            <span>
              {accepted} 个已接收 · {run.branches.length - accepted} 个已拒收
            </span>
          )}
          {run?.step && <span>{run.step}</span>}
          {run?.reason && <span className="ru-note">{run.reason.message}</span>}
          {run && !run.endedAt && <button onClick={r.cancel}>取消运行</button>}
          {late > 0 && (
            <button
              className="ru-primary"
              disabled={r.busy || !!v.candidate}
              onClick={() => r.start('late')}
            >
              收到 {late} 份晚到汇报 · 手动补录
            </button>
          )}
          {v.state.archive === 'pending' && (
            <button disabled={r.busy} onClick={r.archive}>
              待归档 · 重试推送 main
            </button>
          )}
        </>
      )}
      {r.error && <span role="alert">{r.error}</span>}
      <button className="ru-link" onClick={open}>
        详情与设置 ›
      </button>
    </div>
  )
}
