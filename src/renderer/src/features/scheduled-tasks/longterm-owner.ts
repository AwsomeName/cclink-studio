import { useEffect, useState } from 'react'

export interface LongtermOwner {
  /** Absolute path of the `.longterm.md` that defines this scheduled task. */
  path: string
  title: string
}

/**
 * The 周期值守 that a scheduled task was registered for, read from the `.longterm.md` files (their
 * `scheduled_task` link is the only fact). While one exists, the definition belongs to it and
 * 定时调度 only starts, stops and runs the task.
 */
export function useLongtermOwner(
  workspacePath: string | null,
  taskId: string | undefined,
): LongtermOwner | null {
  const [owner, setOwner] = useState<LongtermOwner | null>(null)
  useEffect(() => {
    setOwner(null)
    if (!workspacePath || !taskId) return
    let disposed = false
    const refresh = (): void => {
      void window.cclinkStudio.workTask
        .listLongterm()
        .then((result) => {
          if (disposed || !result.success) return
          const item = result.data.find((candidate) => candidate.scheduledTask === taskId)
          setOwner(item ? { path: item.path, title: item.title } : null)
        })
        .catch(() => undefined)
    }
    refresh()
    const unsubscribe = window.cclinkStudio.workTask.onChanged((root) => {
      if (root === workspacePath) refresh()
    })
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [workspacePath, taskId])
  return owner
}
