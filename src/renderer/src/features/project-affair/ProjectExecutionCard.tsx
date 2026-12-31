import { useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  ProjectExecution,
  ProjectAdvance,
  ProjectAffairSnapshot,
} from '@shared/project-affair/project-affair'
import { useAffairPanel } from './affair-panel'
import { useTabStore } from '../../stores'
export const executionLabels = {
  approval: '待验收',
  ready: '待确认',
  running: '执行中',
  stopping: '暂停中',
  paused: '已暂停',
  decision: '待你决定',
  done: '已完成',
}
export function executionLabel(run: ProjectExecution) {
  return executionLabels[run.status]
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
  const [reason, setReason] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const run = task.execution
  if (!run || !active) return null
  const running = run.status === 'running' || run.status === 'stopping'
  const advance = async (action: ProjectAdvance['action']) => {
    setError('')
    setPending(true)
    try {
      const result = await window.cclinkStudio.projectAffair.advanceProjectAffair({
        path: task.path,
        id: task.id,
        revision: run.revision,
        action,
        reason: action === 'reject' ? reason : undefined,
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
        {run.status === 'running' && run.reviewing ? '独立验收中' : executionLabel(run)} ·{' '}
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
      {run.code?.merging && (
        <button disabled={disabled || pending} onClick={() => void advance('reconcile')}>
          核对合入结果
        </button>
      )}
      {run.status === 'approval' && run.code && (
        <>
          <div>
            隔离副本 · 基准 {run.code.base.slice(0, 10)} ·{' '}
            {run.code.gates?.map((g) => g.name + ' exit ' + g.exitCode).join(' · ')}
          </div>
          <button onClick={openReport}>审阅变更 Diff</button>
          {run.code.reviewed && (
            <>
              <input
                placeholder="退回意见（可选）"
                aria-label="退回意见"
                maxLength={1000}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              <small>仅应用本版差异，保留为未暂存改动。</small>
            </>
          )}
          <div className="affair-actions">
            <button
              className="primary"
              disabled={pending || disabled || !run.code.reviewed}
              onClick={() => void advance('merge')}
            >
              确认合入主目录
            </button>
            <button
              disabled={pending || disabled || !run.code.reviewed}
              onClick={() => void advance('reject')}
            >
              退回修改
            </button>
          </div>
        </>
      )}
      {!running &&
        run.status !== 'done' &&
        run.status !== 'approval' &&
        !run.code?.merging &&
        !run.blocked && (
          <>
            {run.code ? (
              <>
                <div>
                  Git 基线 {run.code.base.slice(0, 10)} · 可改文件　{run.sources.join('、')}
                </div>
                <div>
                  向模型提供所列源码、方案、差异与失败摘要。在离线 worktree
                  中运行基线脚本，合入另行确认。
                </div>
                {run.code.sensitive && <strong>包含测试或配置文件，请核对门禁是否被削弱。</strong>}
                <code>
                  typecheck　{run.code.commands[0]}
                  <br />
                  test　{run.code.commands[1]}
                </code>
              </>
            ) : (
              <>
                <div>发送给模型的只读资料　{run.sources.join('、')}</div>
                <div>
                  本次仅处理原话、已保存方案和上述资料。Studio
                  只写当前交办的记录、进度、推进凭据、中间结果及产出，不浏览网页、不执行命令或对外提交。
                </div>
              </>
            )}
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
      {run.status === 'done' && (
        <button onClick={openReport}>{run.code ? '查看差异' : '查看报告'}</button>
      )}
      {error && <div role="alert">{error}</div>}
    </section>
  )
  return slot ? createPortal(card, slot) : card
}
