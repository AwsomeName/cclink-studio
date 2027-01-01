import { cadIpcContracts } from '../../../shared/ipc/workbench-contract'
import type { TaskResult } from '../../../shared/ipc/task-common'
import type { DesignResult } from '../../../shared/cad/speaker-fit'
import { remoteViewOnly } from '../../../shared/project-view'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../../ipc/trusted-renderer-guard'
import type { FileService } from '../../fs/file-service'
import { ProjectFiles } from '../../fs/project-files'
import { cadProjectSource } from '../cad-ipc'
import { designStep } from './step-design'
import type { DesignDocuments } from './design-documents'

export function registerProductDesignIpc(
  guard: TrustedRendererGuard,
  fileService: FileService,
  service: DesignDocuments,
  inWorkspace: <T>(
    event: Electron.IpcMainInvokeEvent,
    operation: (root: string) => Promise<T>,
    changes: boolean,
  ) => Promise<TaskResult<T>>,
  projects = new ProjectFiles(fileService),
) {
  const pending = new Map<string, AbortController>()
  registerTrustedIpcContract(
    cadIpcContracts.designStep,
    guard,
    async (event, input): Promise<TaskResult<DesignResult>> => {
      const scope = 'ref' in input ? input : undefined
      const action = 'ref' in input ? input.action : input
      const id = scope && event.sender.id + ':' + scope.id
      if (action.kind === 'cancel') {
        if (id) pending.get(id)?.abort()
        return { success: true, data: { kind: 'cancel' } }
      }
      if (id && pending.has(id)) return { success: false, error: '重复请求' }
      const controller = new AbortController()
      const cancel = () => controller.abort()
      if (id) pending.set(id, controller)
      event.sender.once('destroyed', cancel)
      event.sender.once('did-start-navigation', cancel)
      try {
        const active = projects.options?.activation?.()
        if (!scope && active?.ref.kind === 'remote') throw Error(remoteViewOnly)
        const source = scope ? cadProjectSource(projects, scope) : undefined
        const run = async (root: string) => {
          const files = source ?? projects.open({ kind: 'local', path: root })
          const signal = files.scope(controller.signal)
          const result = await designStep(
            fileService,
            service,
            root,
            action,
            signal,
            undefined,
            files,
          )
          signal.throwIfAborted()
          files.project.assertCurrent()
          return result
        }
        if (scope?.ref.kind === 'remote') return { success: true, data: await run(scope.ref.path) }
        return await inWorkspace(
          event,
          async (root) => {
            if (scope && root !== scope.ref.path) throw Error('操作目标与当前项目不一致')
            return run(root)
          },
          (action.kind === 'migrate' && !action.preview) ||
            ['relink', 'import', 'export', 'trial', 'bench', 'saveVersion', 'formSave'].includes(
              action.kind,
            ),
        )
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : '结构设计读取失败' }
      } finally {
        if (id) pending.delete(id)
        event.sender.removeListener('destroyed', cancel)
        event.sender.removeListener('did-start-navigation', cancel)
      }
    },
  )
}
