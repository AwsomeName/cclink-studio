import { registerProductDesignIpc } from '../cad/product-design/product-design-ipc'
import { registerProjectAffairIpc } from '../project-affair/project-affair-ipc'
import { listShortWork, projectCatalog } from '../work-task/project-catalog'
import type { ProjectAffairHarness } from '../project-affair/project-affair-harness'
import type { FileService } from '../fs/file-service'
import type { GitWorkspaceService } from '../git/git-workspace-service'
import { type TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import type { PublishingTaskFollower } from '../work-task/publishing-task-follower'
import type { WorkTaskService } from '../work-task/work-task-service'
import type { WorkTaskAgentBinding } from '../work-task/work-task-agent-binding'

import { notifyWorkTask, registerWorkTaskIpc } from '../work-task/work-task-ipc'
import type { WorkTaskResult } from '../../shared/ipc/work-task'
async function run<T>(operation: () => Promise<T>): Promise<WorkTaskResult<T>> {
  try {
    return { success: true, data: await operation() }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : '能力任务操作失败' }
  }
}

export function registerTaskIpc(options: {
  affairs: ProjectAffairHarness
  notifyAffair: (root: string) => void
  notify?: (root: string) => void
  service: WorkTaskService
  fileService: FileService
  git: () => GitWorkspaceService | null
  binding: WorkTaskAgentBinding
  publishing: PublishingTaskFollower
  getMainWindow: () => Electron.BrowserWindow | null
  guard: TrustedRendererGuard
}): () => Promise<void> {
  let stopped = false
  const { service, fileService, guard, binding } = options
  const notify = (root: string): void => {
    if (stopped) return
    if (options.notify) options.notify(root)
    else notifyWorkTask(options.getMainWindow(), root)
  }
  const affairs = options.affairs
  const reconcile = async (path: string, root: string) => {
    const snapshot = await service.read(path, root)
    return binding.reconcile(snapshot, root)
  }
  const inWorkspace = <T>(
    event: Electron.IpcMainInvokeEvent,
    operation: (root: string) => Promise<T>,
    changes = true,
    onChange = notify,
  ): Promise<WorkTaskResult<T>> =>
    run(() =>
      fileService.withAccess({ rendererId: event.sender.id }, async () => {
        if (stopped) throw Error('能力服务已停止')
        const root = fileService.getCurrentAccessRoot()
        if (!root) throw new Error('能力任务必须属于当前本地项目')
        try {
          // Pin the authorized root across every await. Browsing another
          // registered project's tree must never authorize its task bindings.
          return await binding.withRoot(root, () => operation(root))
        } finally {
          if (changes) onChange(root)
        }
      }),
    )

  registerProjectAffairIpc({
    guard,
    inWorkspace: (event, operation, changes) =>
      inWorkspace(event, operation, changes, options.notifyAffair),
    affairs,
    files: binding.affairFiles,
    binding,
    catalog: (root, native, warn) =>
      projectCatalog(
        fileService,
        root,
        native,
        (paths) => listShortWork(service, root, reconcile, warn, paths),
        warn,
      ),
  })

  registerProductDesignIpc(guard, fileService, service, inWorkspace)
  registerWorkTaskIpc({ ...options, inWorkspace, reconcile })
  // Subscribe only after every handler registered, so registration failures leave no listeners.
  const offBinding = binding.onChanged(notify)
  let stopping: Promise<void> | undefined
  return () => {
    if (stopping) return stopping
    stopped = true
    offBinding()
    stopping = Promise.all([affairs.stop(), options.publishing.stop()]).then(() => {})
    return stopping
  }
}
