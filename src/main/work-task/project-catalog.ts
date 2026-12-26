import type { ProjectAffairItem } from '../../shared/work-task/project-affair'
import { isLongtermPath } from '../../shared/work-task/longterm-task-file'
import {
  isWorkTaskPath,
  WORK_TASK_MODE_LABEL,
  WORK_TASK_STATUS_LABEL,
} from '../../shared/work-task/work-task-file'
import type { FileService } from '../fs/file-service'
import type { LongtermTaskService } from './longterm-task-service'
import type { WorkTaskService, WorkTaskSnapshot } from './work-task-service'
import { markConflicts, scanTaskFiles } from './task-file-scan'

type Warn = (message: string) => void
/** The professional sidebar and project catalog must reconcile through the same owners. */
export async function listShortWork(
  service: WorkTaskService,
  root: string,
  reconcile: (path: string, root: string) => Promise<WorkTaskSnapshot>,
  warn: Warn,
  paths?: string[],
) {
  const items = await service.list(root, warn, paths)
  for (const item of items) {
    if (
      item.error ||
      (item.status !== 'running' &&
        (item.mode !== 'publishing' || item.status === 'done' || item.status === 'dropped'))
    )
      continue
    try {
      const snapshot = await reconcile(item.path, root)
      item.status = snapshot.document?.properties.status ?? item.status
    } catch (e) {
      item.error = e instanceof Error ? e.message : '工作状态核对失败'
    }
  }
  return items
}
export async function projectCatalog(
  files: FileService,
  root: string,
  native: ProjectAffairItem[],
  short: (paths: string[]) => ReturnType<typeof listShortWork>,
  longterm: LongtermTaskService,
  warn: Warn,
) {
  // Keep the existing paths, sessions and scheduled_task links. There is no import on read.
  const paths = await scanTaskFiles(
    files,
    root,
    (name) => isWorkTaskPath(name) || isLongtermPath(name),
    warn,
  )
  const work = await short(paths.filter(isWorkTaskPath))
  const duties = await longterm.list(root, warn, paths.filter(isLongtermPath))
  const rows: ProjectAffairItem[] = [
    ...native,
    ...work.map(({ path, title, id, error, mode, status, customMode }) => ({
      path,
      title,
      id,
      error: error ?? undefined,
      kind: 'work' as const,
      mode: mode ?? undefined,
      activity: [
        customMode?.name ?? (mode ? WORK_TASK_MODE_LABEL[mode] : '短工作'),
        status && WORK_TASK_STATUS_LABEL[status],
      ]
        .filter(Boolean)
        .join(' · '),
    })),
    ...duties.map(({ path, title, id, error, scheduledTask }) => ({
      path,
      title,
      id,
      error: error ?? undefined,
      kind: 'longterm' as const,
      activity: scheduledTask ? '周期值守' : '周期值守 · 未关联定时任务',
    })),
  ]
  markConflicts(rows, (item) => item.id)
  return rows
}
