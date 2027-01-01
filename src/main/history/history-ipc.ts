import { historyIpcContracts } from '../../shared/ipc/history-contract'
import { historyIpcEvents, type HistoryResult } from '../../shared/ipc/history'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { HistoryReader } from './history-reader'
import type { ProjectAffairBinding } from '../project-affair/project-affair-binding'
import type { WebAffair } from '../../shared/web-affairs/web-affair-types'
export function notifyHistory(window: Electron.BrowserWindow | null, root: string) {
  if (window && !window.isDestroyed()) window.webContents.send(historyIpcEvents.changed, root)
}

export function registerHistoryIpc(options: {
  service: HistoryReader
  getAffair: (id: string) => WebAffair | null
  binding: ProjectAffairBinding
  guard: TrustedRendererGuard
  inWorkspace: <T>(
    event: Electron.IpcMainInvokeEvent,
    operation: (root: string) => Promise<T>,
    changes?: boolean,
  ) => Promise<HistoryResult<T>>
}) {
  const { guard, service, binding, inWorkspace } = options
  registerTrustedIpcContract(historyIpcContracts.list, guard, async (event) => {
    let warning: string | undefined
    const result = await inWorkspace(
      event,
      (root) =>
        service.list(root, (message) => {
          warning = message
        }),
      false,
    )
    return warning ? { ...result, warning } : result
  })
  registerTrustedIpcContract(historyIpcContracts.read, guard, (event, { path }) =>
    inWorkspace(event, (root) => service.read(path, root), false),
  )
  registerTrustedIpcContract(historyIpcContracts.getSession, guard, (event, { path }) =>
    inWorkspace(event, async (root) => binding.getSession(await service.read(path, root)), false),
  )
  registerTrustedIpcContract(historyIpcContracts.getAffair, guard, (event, { path }) =>
    inWorkspace(
      event,
      async (root) => {
        const snapshot = await service.read(path, root)
        if (snapshot.document?.properties.mode !== 'publishing') throw Error('请选择历史发布记录')
        const id = await binding.getAffair(snapshot)
        if (!id) return null
        const affair = options.getAffair(id)
        if (
          affair?.id !== id ||
          !affair.articlePublishing ||
          affair.workspaceRef?.kind !== 'local' ||
          affair.workspaceRef.path !== root
        )
          throw Error('发布任务来源与当前工作空间不一致或暂不可用')
        return id
      },
      false,
    ),
  )
}
