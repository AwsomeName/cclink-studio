import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { ProjectAdvance, ProjectAffairSnapshot } from '@shared/work-task/project-affair'
import { useAffairPanel } from './affair-panel'
import { useTabStore } from '../../stores'
export const executionLabels = {
  ready: '待确认',
  running: '执行中',
  stopping: '暂停中',
  paused: '已暂停',
  decision: '待你决定',
  done: '已完成',
}
export function ProjectExecutionCard({
  task,
  disabled,
  refresh,
  openReport,
}: {
  task: ProjectAffairSnapshot
  disabled: boolean
  refresh: () => Promise<void>
  openReport: () => void
}) {
  const slot = useAffairPanel((s) => s.slot)
  const active = useTabStore(
    (s) => s.tabs.find((t) => t.id === s.activeTabId)?.filePath === task.path,
  )
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const run = task.execution
  if (!run || !active) return null
  const running = run.status === 'running' || run.status === 'stopping'
  const advance = async (action: ProjectAdvance['action']) => {
    setError('')
    setPending(true)
    try {
      const result = await window.cclinkStudio.workTask.advanceProjectAffair({
        path: task.path,
        id: task.id,
        revision: run.revision,
        action,
      })
      if (!result.success) setError(result.error)
      await refresh()
    } catch (e) {
      setError(String(e))
    } finally {
      setPending(false)
    }
  }
  const card = (
    <section className="affair-decision" aria-label="交办推进" data-status={run.status}>
      <strong>
        {run.status === 'running' && run.reviewing ? '独立验收中' : executionLabels[run.status]} ·{' '}
        {task.title}
      </strong>
      {!!run.steps.length && (
        <div>
          第 {run.step + 1}/{run.steps.length} 步　{run.steps[run.step]}
          {run.attempt > 0 && ' · 已尝试 ' + run.attempt + ' 次'}
          {run.stalls > 0 && ' · 无进展 ' + run.stalls + '/2'}
        </div>
      )}
      <div className="affair-message">
        {run.status === 'stopping'
          ? '等待在途调用结束，不再派发新动作。'
          : (run.blocked ?? run.message)}
      </div>
      {!running && run.status !== 'done' && !run.blocked && (
        <>
          <div>发送给模型的只读资料　{run.sources.join('、')}</div>
          <div>
            本次仅处理原话、已保存方案和上述资料。Studio
            只写当前交办的记录、进度、轮次、中间结果及产出，不浏览网页、不执行命令或对外提交。
          </div>
          {disabled && <div>请先核对并保存方案。</div>}
          <div className="affair-actions">
            <button disabled={pending || disabled} onClick={() => void advance('single')}>
              确认并执行一步
            </button>
            <button
              className="primary"
              disabled={pending || disabled}
              onClick={() => void advance('auto')}
            >
              {run.status === 'ready' ? '确认方案并开始' : '确认并继续自动推进'}
            </button>
          </div>
        </>
      )}
      {running && (
        <button
          disabled={pending || run.status === 'stopping'}
          onClick={() => void advance('pause')}
        >
          暂停推进
        </button>
      )}
      {run.status === 'done' && <button onClick={openReport}>查看报告</button>}
      {error && <div role="alert">{error}</div>}
    </section>
  )
  return slot ? createPortal(card, slot) : card
}
