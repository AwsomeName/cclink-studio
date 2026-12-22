import { useRef, useState } from 'react'
import { allowsAccountNavigation } from '@shared/web-resources/browser-site-key'
import type { BrowserTaskRun } from '@shared/ipc/browser'
import { useBrowserTaskStore } from '../../stores/browser-task-store'
import { useTabStore, currentTabWorkspace } from '../../stores/tab-store'
import { FloatingSurface } from '../common/FloatingSurface'
import { useToastStore } from '../common/Toast'
import { IconStop } from '../common/Icons'

export function usePageTask(tabId: string) {
  return useBrowserTaskStore((state) => {
    const task = state.getLatestTaskForTab(tabId)
    return task?.status === 'running' || task?.status === 'paused' ? task : null
  })
}

export function BrowserTaskControls({
  task,
  url,
}: {
  task: BrowserTaskRun
  url: string
}): React.ReactElement {
  const [panel, setPanel] = useState<'info' | 'stop' | 'resume' | null>(null)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const paused = task.status === 'paused'
  const affair = task.correlation?.affairId
  const last = useBrowserTaskStore((state) => state.actionLogs[task.id]?.at(-1))
  const origin = URL.parse(url)?.origin
  const label = paused ? '已暂停' : 'Agent 操作中'
  const action = paused ? (affair ? '查看任务' : '继续任务') : '暂停任务'
  const run = async (kind: 'pauseTask' | 'resumeTask' | 'cancelTask') => {
    if (busy) return
    setBusy(true)
    try {
      const state = useBrowserTaskStore.getState()
      const current = state.getLatestTaskForTab(task.tabId)
      if (current?.id !== task.id || current.status !== task.status)
        throw new Error('任务状态已变化')
      if (kind === 'resumeTask' && task.correlation?.accountId && (!origin || origin === 'null'))
        throw new Error('请返回账号网站再继续')
      const result =
        kind === 'resumeTask'
          ? await window.cclinkStudio.browser.resumeTask(
              task.id,
              task.correlation?.accountId ? origin : undefined,
            )
          : await window.cclinkStudio.browser[kind](task.id)
      if (state.tasks[task.id] === useBrowserTaskStore.getState().tasks[task.id])
        state.upsertTask(result)
      setPanel(null)
    } catch (error) {
      useToastStore
        .getState()
        .show(error instanceof Error ? error.message : '网页任务操作失败', 'error')
    } finally {
      setBusy(false)
    }
  }
  const primary = () => {
    if (!paused) return void run('pauseTask')
    if (affair) {
      setPanel(null)
      useTabStore.getState().openTab({
        type: 'web-affair',
        webAffair: { affairId: affair },
        workspaceRef: currentTabWorkspace(),
        title: '网页事务',
        icon: '🌐',
      })
    } else if (task.correlation?.accountId && !allowsAccountNavigation(task.correlation, url))
      setPanel('resume')
    else void run('resumeTask')
  }
  return (
    <div ref={ref} className={'browser-task-controls' + (paused ? ' paused' : '')}>
      <button
        className="task-info"
        title={label + ' · 查看任务'}
        aria-label={label + ' · 查看任务'}
        onClick={() => setPanel(panel ? null : 'info')}
      >
        <i />
        <span>{label}</span>
      </button>
      <button title={action} aria-label={action} disabled={busy} onClick={primary}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
          <path
            d={
              !paused
                ? 'M4 2h3v12H4zm5 0h3v12H9z'
                : affair
                  ? 'M2 2h12v3H2zm0 5h12v2H2zm0 4h12v3H2z'
                  : 'M4 2l10 6-10 6z'
            }
          />
        </svg>
      </button>
      <button
        title="终止网页任务"
        aria-label="终止网页任务"
        className="task-stop"
        disabled={busy}
        onClick={() => setPanel('stop')}
      >
        <IconStop size={13} />
      </button>
      <FloatingSurface
        open={!!panel}
        anchorRef={ref}
        onRequestClose={() => setPanel(null)}
        initialFocusRef={cancel}
        placement="bottom-end"
        role="dialog"
        className="browser-action-panel"
      >
        <strong>
          {panel === 'stop'
            ? '终止本页的网页任务？'
            : panel === 'resume'
              ? '允许 Agent 在此网站继续？'
              : label}
        </strong>
        <p>{task.goal}</p>
        {panel === 'info' ? (
          <p>
            {paused
              ? task.takeoverReason || '继续前将重新读取网页'
              : last
                ? '最近动作 · ' + last.action
                : '正在操作当前网页'}
          </p>
        ) : (
          <p>
            {panel === 'stop'
              ? '已完成的操作不会撤销，终止后无法继续这个任务。网页将保留。'
              : origin}
          </p>
        )}
        <div className="browser-action-footer">
          <button ref={cancel} onClick={() => setPanel(null)}>
            {panel === 'info' ? '关闭' : '取消'}
          </button>
          {panel === 'info' ? (
            <button disabled={busy} onClick={primary}>
              {action}
            </button>
          ) : panel === 'stop' ? (
            <button disabled={busy} className="danger" onClick={() => void run('cancelTask')}>
              终止任务
            </button>
          ) : (
            <button disabled={busy || !origin} onClick={() => void run('resumeTask')}>
              允许并继续
            </button>
          )}
        </div>
      </FloatingSurface>
    </div>
  )
}
