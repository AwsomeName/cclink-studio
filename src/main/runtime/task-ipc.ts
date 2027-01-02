import { ProductDesignService } from '../cad/product-design/product-design-service'
import { registerProductDesignIpc } from '../cad/product-design/product-design-ipc'
import { registerProjectAffairIpc } from '../project-affair/project-affair-ipc'
import type { ProjectAffairHarness } from '../project-affair/project-affair-harness'
import type { FileService } from '../fs/file-service'
import { type TrustedRendererGuard } from '../ipc/trusted-renderer-guard'
import type { HistoryReader } from '../history/history-reader'
import type { ProjectAffairBinding } from '../project-affair/project-affair-binding'

import { notifyHistory, registerHistoryIpc } from '../history/history-ipc'
import type { HistoryResult } from '../../shared/ipc/history'
async function run<T>(operation: () => Promise<T>): Promise<HistoryResult<T>> {
  try {
    return { success: true, data: await operation() }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : '能力任务操作失败' }
  }
}

export function registerTaskIpc(options: {
  bambu: import('../cad/product-design/open-bambu').BambuOpenService
  projects?: import('../fs/project-files').ProjectFiles
  affairs: ProjectAffairHarness
  notifyAffair: (root: string) => void
  notify?: (root: string) => void
  service: HistoryReader
  fileService: FileService
  binding: ProjectAffairBinding
  getAffair: (id: string) => import('../../shared/web-affairs/web-affair-types').WebAffair | null
  getMainWindow: () => Electron.BrowserWindow | null
  guard: TrustedRendererGuard
}): () => Promise<void> {
  let stopped = false
  const { fileService, guard, binding } = options
  const notify = (root: string): void => {
    if (stopped) return
    if (options.notify) options.notify(root)
    else notifyHistory(options.getMainWindow(), root)
  }
  const affairs = options.affairs
  const inWorkspace = <T>(
    event: Electron.IpcMainInvokeEvent,
    operation: (root: string) => Promise<T>,
    changes = true,
    onChange = notify,
  ): Promise<HistoryResult<T>> =>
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
  })

  registerProductDesignIpc(
    guard,
    fileService,
    new ProductDesignService(fileService, options.bambu),
    inWorkspace,
    options.projects,
  )
  registerHistoryIpc({ ...options, inWorkspace })
  let stopping: Promise<void> | undefined
  return () => {
    stopped = true
    return (stopping ??= affairs.stop())
  }
}
