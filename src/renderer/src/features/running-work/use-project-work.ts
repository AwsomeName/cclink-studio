import { useEffect, useRef, useState } from 'react'
import { getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import type { ProjectWork } from './background-work'

const fallback = '暂时读不到，打开项目后再看'
const identity = '需要先打开项目确认身份'
export async function readProjectWork(path: string): Promise<ProjectWork | null> {
  const result: ProjectWork = { path, tasks: [], affairs: [] }
  try {
    // getSnapshot resolves a project identity. Check the known folder read-only first.
    const tasks = await window.cclinkStudio.scheduledTasks.inspect(path)
    if (tasks.success) result.tasks = tasks.tasks
    else {
      switch (tasks.error?.code) {
        case 'SCHEDULED_TASK_WORKSPACE_MISSING':
          return null
        case 'SCHEDULED_TASK_WORKSPACE_DENIED':
          return { ...result, reason: '没有读取项目的权限' }
        case 'SCHEDULED_TASK_WORKSPACE_UNAVAILABLE':
          return { ...result, reason: identity }
        case 'SCHEDULED_TASK_STORE_INVALID':
          result.reason = '本机任务记录无法读取'
          break
        default:
          result.reason = fallback
      }
    }
    const web = await window.cclinkStudio.webAffairs.getSnapshot({
      workspaceRef: { kind: 'local', path },
    })
    if (web.success) result.affairs = web.data.affairs
    else
      result.reason =
        web.error.code === 'WORKSPACE_REQUIRED'
          ? identity
          : web.error.code === 'STORAGE_UNAVAILABLE'
            ? '项目记录暂时不可用'
            : fallback
  } catch {
    result.reason = fallback
  }
  return result
}

// Conversations and Bot affairs are read live from their stores; project files are re-read only
// when their owners report a change, the active project changes, or the panel opens.
export function useProjectWork(open: boolean, workspace: unknown) {
  const [projects, setProjects] = useState<ProjectWork[]>([])
  const [unavailable, setUnavailable] = useState(false)
  const [loading, setLoading] = useState(true)
  const request = useRef(() => {})
  useEffect(() => {
    let disposed = false,
      reading = false,
      queued = false
    let next = 0,
      timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      timer = undefined
      queued = false
      reading = true
      next = Date.now() + 2000
      setLoading(true)
      try {
        const known = await window.cclinkStudio.workspaceState.listLocalWorkspaces(
          getWorkspaceStateOwnerKey(),
        )
        const values = await Promise.all(known.map((p) => readProjectWork(p.workspacePath)))
        if (!disposed) {
          setProjects(values.filter((p) => p !== null))
          setUnavailable(false)
        }
      } catch {
        if (!disposed) setUnavailable(true)
      } finally {
        reading = false
        if (!disposed) {
          setLoading(false)
          if (queued) schedule()
        }
      }
    }
    function schedule() {
      queued = true
      if (!reading && !timer && !disposed)
        timer = setTimeout(() => void read(), Math.max(0, next - Date.now()))
    }
    request.current = schedule
    const offTasks = window.cclinkStudio.scheduledTasks.onChanged(schedule)
    const offWeb = window.cclinkStudio.webAffairs.onChanged(schedule)
    schedule()
    return () => {
      disposed = true
      clearTimeout(timer)
      offTasks()
      offWeb()
    }
  }, [])
  useEffect(() => {
    request.current()
  }, [workspace])
  useEffect(() => {
    if (open) request.current()
  }, [open])
  return { projects, unavailable, loading }
}
