import {
  botSupervisorIpcEvents,
  type BotProjectRequest,
  type BotResult,
} from '../../shared/ipc/bot-supervisor'
import { botSupervisorIpcContracts } from '../../shared/ipc/bot-supervisor-contract'
import type { FileService } from '../fs/file-service'
import {
  captureForegroundWorkspace,
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { BotSupervisorRuntime } from './bot-supervisor-runtime'

export function notifySupervisor(
  window: Electron.BrowserWindow | null,
  projectId: string,
  taskId?: string,
) {
  if (window && !window.isDestroyed())
    window.webContents.send(botSupervisorIpcEvents.changed, { scope: 'project', projectId, taskId })
}
export function registerBotSupervisorIpc(options: {
  runtime: BotSupervisorRuntime
  fileService: FileService
  guard: TrustedRendererGuard
  projectId: (root: string) => Promise<string | null>
}) {
  const { runtime, fileService, guard } = options
  const access = async <T>(
    event: Electron.IpcMainInvokeEvent,
    input: Pick<BotProjectRequest, 'rootPath'> & { projectId?: string },
    run: (p: ReturnType<BotSupervisorRuntime['open']>) => Promise<T> | T,
  ): Promise<BotResult<T>> => {
    try {
      const current = captureForegroundWorkspace(guard, event)
      return await fileService.withAccess({ rendererId: event.sender.id }, async () => {
        const root = fileService.getCurrentAccessRoot()
        const projectId = root === input.rootPath ? await options.projectId(root) : null
        if (
          !root ||
          root !== input.rootPath ||
          !projectId ||
          (input.projectId !== undefined && projectId !== input.projectId) ||
          root !== fileService.getCurrentAccessRoot() ||
          !current()
        )
          throw Error('当前本地项目与请求不匹配')
        return { success: true as const, data: await run(runtime.open(projectId, root)) }
      })
    } catch (e) {
      return {
        success: false,
        error:
          e instanceof Error && !('syscall' in e) && !('cmd' in e)
            ? e.message
            : '项目 Bot 操作失败，请核对项目文件与权限',
      }
    }
  }
  registerTrustedIpcContract(botSupervisorIpcContracts.snapshot, guard, (e, i) =>
    access(e, i, (p) => runtime.snapshot(p)),
  )
  registerTrustedIpcContract(botSupervisorIpcContracts.setEnabled, guard, (e, i) =>
    access(e, i, (p) => runtime.setEnabled(p, i.enabled)),
  )
  registerTrustedIpcContract(botSupervisorIpcContracts.setSlots, guard, (e, i) =>
    access(e, i, (p) => runtime.setSlots(p, i.slots)),
  )
  registerTrustedIpcContract(botSupervisorIpcContracts.exclude, guard, (e, i) =>
    access(e, i, (p) => p.store.excludeFromGit()),
  )
  registerTrustedIpcContract(botSupervisorIpcContracts.create, guard, (e, i) =>
    access(e, i, (p) => runtime.create(p, i.goal, i.verifyCommands)),
  )
  registerTrustedIpcContract(botSupervisorIpcContracts.confirmTask, guard, (e, i) =>
    access(e, i, (p) => runtime.confirm(p, i.taskId, i.expectedHash)),
  )
  registerTrustedIpcContract(botSupervisorIpcContracts.save, guard, (e, i) =>
    access(e, i, (p) => runtime.saveSource(p, i.taskId, i.expectedHash, i.source)),
  )
  registerTrustedIpcContract(botSupervisorIpcContracts.command, guard, (e, i) =>
    access(e, i, (p) => runtime.command(p, i.taskId, i.expectedHash, i.action, i.instruction)),
  )
  registerTrustedIpcContract(botSupervisorIpcContracts.diff, guard, (e, i) =>
    access(e, i, (p) => runtime.diff(p, i.taskId, i.expectedHash)),
  )
  registerTrustedIpcContract(botSupervisorIpcContracts.merge, guard, (e, i) =>
    access(e, i, (p) => runtime.merge(p, i.taskId, i.expectedHash, i.revision)),
  )
}
