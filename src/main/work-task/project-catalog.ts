import type { ProjectAffairItem } from '../../shared/project-affair/project-affair'
import {
  isWorkTaskPath,
  WORK_TASK_MODE_LABEL,
  WORK_TASK_STATUS_LABEL,
} from '../../shared/work-task/work-task-file'
import type { FileService } from '../fs/file-service'
import type { WorkTaskService, WorkTaskSnapshot } from './work-task-service'
import { markConflicts } from './mark-conflicts'
import { scanWorkspaceFiles } from '../workspace/scan-workspace-files'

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
      item.error = e instanceof Error ? e.message : '任务状态核对失败'
    }
  }
  return items
}
export async function projectCatalog(
  files: FileService,
  root: string,
  native: ProjectAffairItem[],
  short: (paths: string[]) => ReturnType<typeof listShortWork>,
  warn: Warn,
) {
  const work = await short(await scanWorkspaceFiles(files, root, isWorkTaskPath, warn))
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
        customMode
          ? '旧版自定义工作 · ' + customMode.name
          : mode
            ? WORK_TASK_MODE_LABEL[mode]
            : '能力',
        status && WORK_TASK_STATUS_LABEL[status],
      ]
        .filter(Boolean)
        .join(' · '),
    })),
  ]
  markConflicts(rows, (item) => item.id)
  return rows
}
