import { cadIpcContracts } from '../../../shared/ipc/workbench-contract'
import type { TaskResult } from '../../../shared/ipc/task-common'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../../ipc/trusted-renderer-guard'
import type { FileService } from '../../fs/file-service'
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
) {
  registerTrustedIpcContract(cadIpcContracts.designStep, guard, (event, input) =>
    inWorkspace(
      event,
      async (root) => {
        const controller = new AbortController()
        const cancel = () => controller.abort()
        event.sender.once('destroyed', cancel)
        try {
          return await designStep(fileService, service, root, input, controller.signal)
        } finally {
          event.sender.removeListener('destroyed', cancel)
        }
      },
      (input.kind === 'migrate' && !input.preview) ||
        ['relink', 'import', 'export', 'trial', 'bench', 'saveVersion', 'formSave'].includes(
          input.kind,
        ),
    ),
  )
}
