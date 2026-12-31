import { projectAffairIpcContracts } from '../../shared/ipc/project-affair-contract'
import { projectAffairIpcEvents } from '../../shared/ipc/project-affair'
import type { TaskResult } from '../../shared/ipc/task-common'
import type {
  ProjectAffairItem,
  ProjectAffairSnapshot,
} from '../../shared/project-affair/project-affair'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { ProjectAffairFiles } from './project-affair-files'
import type { ProjectAffairHarness } from './project-affair-harness'

export function notifyProjectAffair(window: Electron.BrowserWindow | null, root: string) {
  if (window && !window.isDestroyed()) window.webContents.send(projectAffairIpcEvents.changed, root)
}

export function registerProjectAffairIpc({
  guard,
  inWorkspace,
  affairs,
  files,
  binding,
  catalog,
}: {
  guard: TrustedRendererGuard
  inWorkspace: <T>(
    event: Electron.IpcMainInvokeEvent,
    operation: (root: string) => Promise<T>,
    changes?: boolean,
  ) => Promise<TaskResult<T>>
  affairs: ProjectAffairHarness
  files: ProjectAffairFiles
  binding: {
    getSession(snapshot: ProjectAffairSnapshot): Promise<string | null>
    bindSession(snapshot: ProjectAffairSnapshot, root: string, id: string): Promise<void>
  }
  catalog: (
    root: string,
    native: ProjectAffairItem[],
    warn: (message: string) => void,
  ) => Promise<ProjectAffairItem[]>
}) {
  registerTrustedIpcContract(
    projectAffairIpcContracts.listProjectAffairs,
    guard,
    async (event, nativeRoot?: string) => {
      const warnings = new Set<string>()
      const warn = (message: string) => {
        warnings.add(message)
      }
      const result = await inWorkspace(
        event,
        async (root) => {
          if (nativeRoot && nativeRoot !== root) throw Error('交办所属项目已切换')
          const native = await affairs.list(root)
          if (nativeRoot) return native
          try {
            return await catalog(root, native, warn)
          } catch (e) {
            warn(e instanceof Error ? e.message : '任务文件读取失败')
            return native
          }
        },
        false,
      )
      return warnings.size ? { ...result, warning: [...warnings].join('，') } : result
    },
  )
  registerTrustedIpcContract(projectAffairIpcContracts.readProjectAffair, guard, (event, input) =>
    inWorkspace(event, (root) => affairs.read(root, input.path), false),
  )
  registerTrustedIpcContract(
    projectAffairIpcContracts.advanceProjectAffair,
    guard,
    (event, input) =>
      inWorkspace(event, async (root) => {
        await affairs.command(root, input)
        return null
      }),
  )
  registerTrustedIpcContract(projectAffairIpcContracts.createProjectAffair, guard, (event, input) =>
    inWorkspace(event, (root) => files.create(root, input)),
  )
  registerTrustedIpcContract(projectAffairIpcContracts.saveProjectPlan, guard, (event, input) =>
    inWorkspace(event, (root) => files.save(root, input)),
  )
  registerTrustedIpcContract(projectAffairIpcContracts.getSession, guard, (event, input) =>
    inWorkspace(
      event,
      async (root) => binding.getSession(await files.read(root, input.path)),
      false,
    ),
  )
  registerTrustedIpcContract(projectAffairIpcContracts.bindSession, guard, (event, input) =>
    inWorkspace(
      event,
      async (root) => {
        await binding.bindSession(await files.read(root, input.path), root, input.conversationId)
        return null
      },
      false,
    ),
  )
}
