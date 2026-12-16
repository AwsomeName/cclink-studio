import { useEffect, useState } from 'react'
import { WORK_TASK_STATUS_LABEL, type WorkTaskStatus } from '@shared/work-task/work-task-file'
import type { WorkTaskListItemDto } from '@shared/ipc/work-task'
import { StatusDot } from './ShortWorkSidebar'
import { openWorkTaskTab } from './work-task-actions'
import { workModeForMode } from './work-modes'
import './work-task.css'

const ORDER: Partial<Record<WorkTaskStatus, number>> = { waiting: 0, running: 1, draft: 2 }
const MAX_ROWS = 8

/**
 * 项目首页「进行中的工作」: every unfinished work file of the project across 做法, waiting ones
 * first. A read-only view of the work files (their owner is the work-task service); it keeps no
 * state of its own and opens the file's Tab on click.
 */
export function OngoingWork({ root }: { root: string }): React.ReactElement {
  const [items, setItems] = useState<WorkTaskListItemDto[] | null>(null)
  const [warning, setWarning] = useState<string>()
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let generation = 0
    const refresh = (): void => {
      const request = ++generation
      void window.cclinkStudio.workTask
        .list()
        .then((result) => {
          if (request !== generation) return
          if (result.success) {
            setItems(result.data)
            setWarning(result.warning)
            setError(null)
          } else setError(result.error)
        })
        .catch((reason: unknown) => {
          if (request === generation)
            setError(reason instanceof Error ? reason.message : String(reason))
        })
    }
    refresh()
    const unsubscribe = window.cclinkStudio.workTask.onChanged((changed) => {
      if (changed === root) refresh()
    })
    return () => {
      generation++
      unsubscribe()
    }
  }, [root])

  const open = (items ?? [])
    .filter((item) => item.status !== 'done' && item.status !== 'dropped')
    .sort(
      (a, b) =>
        (ORDER[a.status ?? 'draft'] ?? 3) - (ORDER[b.status ?? 'draft'] ?? 3) ||
        a.title.localeCompare(b.title, 'zh'),
    )
  const waiting = open.filter((item) => item.status === 'waiting').length

  return (
    <section className="ongoing-work" aria-label="进行中的工作">
      <h2>
        进行中的工作
        {open.length > 0 && (
          <span className="ongoing-work-count">
            {open.length} 件{waiting > 0 ? ` · ${waiting} 件等你确认` : ''}
          </span>
        )}
      </h2>
      {!error && warning && <p role="alert">{warning}</p>}
      {error ? (
        <p role="alert">{error}</p>
      ) : items === null ? (
        <p>正在读取…</p>
      ) : open.length === 0 ? (
        warning ? null : (
          <p>没有进行中的工作。从左侧「工作模式」选一种做法新建。</p>
        )
      ) : (
        <>
          {open.slice(0, MAX_ROWS).map((item) => (
            <button
              key={item.path}
              type="button"
              className="workspace-home-record ongoing-work-row"
              onClick={() => openWorkTaskTab(item.path, item.title)}
              title={item.relativePath}
            >
              <StatusDot status={item.status} />
              <span className="ongoing-work-title">{item.title}</span>
              <span className="work-task-chip">{workModeForMode(item.mode)?.label ?? '写作'}</span>
              <span className={item.status === 'waiting' ? 'ongoing-work-waiting' : ''}>
                {item.error ? '格式有误' : item.status ? WORK_TASK_STATUS_LABEL[item.status] : ''} →
              </span>
            </button>
          ))}
          {open.length > MAX_ROWS && (
            <p className="ongoing-work-more">
              另有 {open.length - MAX_ROWS} 件，在左侧各做法里查看。
            </p>
          )}
        </>
      )}
    </section>
  )
}
