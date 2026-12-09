import { clipboard, type BrowserWindow } from 'electron'
import type { CodexHostConnectionInput, ComputeSlotResult } from '../../shared/compute-slots'
import { computeSlotsIpcEvents } from '../../shared/ipc/compute-slots'
import { computeSlotsContracts as computeSlotsIpc } from '../../shared/ipc/compute-slots-contract'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { ComputeSlotService } from './compute-slot-service'

export function registerComputeSlotsIpc(
  getService: () => ComputeSlotService | null,
  guard: TrustedRendererGuard,
  mainWindow?: BrowserWindow | null,
): void {
  const service = getService()
  if (service && mainWindow) {
    service.onChanged((revision) => {
      if (!mainWindow.isDestroyed()) {
        mainWindow.webContents.send(computeSlotsIpcEvents.changed, revision)
      }
    })
  }
  async function result<T>(
    action: (service: ComputeSlotService) => Promise<T>,
  ): Promise<ComputeSlotResult<T>> {
    const service = getService()
    if (!service) {
      return {
        success: false,
        error: { code: 'UNAVAILABLE', message: '运行时额度看板当前不可用。' },
      }
    }
    try {
      return { success: true, value: await action(service) }
    } catch (error) {
      // Messages come from Studio's own validation and CodexHost error mapping; never tokens.
      const message = error instanceof Error ? error.message : '操作失败'
      return { success: false, error: { code: 'COMPUTE_SLOTS_FAILED', message } }
    }
  }
  registerTrustedIpcContract(computeSlotsIpc.getBoard, guard, () =>
    result((service) => service.getBoard()),
  )
  registerTrustedIpcContract(computeSlotsIpc.refresh, guard, (_event, input) =>
    result((service) => service.refresh(input.nodeId, input.scope)),
  )
  registerTrustedIpcContract(computeSlotsIpc.cancel, guard, (_event, input) =>
    result(async (service) => {
      service.cancel(input.nodeId)
      return null
    }),
  )
  let draft: { id: string; connection: CodexHostConnectionInput; expires: number } | undefined
  let expiration: ReturnType<typeof setTimeout> | undefined
  function readDraft(id: string) {
    if (!draft || draft.id !== id || Date.now() >= draft.expires)
      throw new Error('请重新粘贴登录信息')
    return draft.connection
  }
  registerTrustedIpcContract(computeSlotsIpc.previewCodexHostInput, guard, (_event, input) =>
    result(async (service) => {
      clearTimeout(expiration)
      draft = undefined
      const value = clipboard.readText()
      if (value.length > 8192) throw new Error('剪贴板内容过长，请复制单条登录信息')
      const connection: CodexHostConnectionInput =
        input.connection.origin === undefined
          ? { kind: 'paste', text: value }
          : { kind: 'manual', origin: input.connection.origin, token: value }
      const preview = service.previewCodexHostInput(connection)
      if (preview.ok) {
        draft = { id: input.connection.draftId, connection, expires: Date.now() + 300000 }
        expiration = setTimeout(() => {
          draft = undefined
        }, 300000)
        expiration.unref()
        return { ...preview, maskedToken: '••••' }
      }
      return preview
    }),
  )
  registerTrustedIpcContract(computeSlotsIpc.addCodexHost, guard, (_event, input) =>
    result((service) =>
      service.addCodexHost({
        connection: readDraft(input.connection.draftId),
        ...(input.name ? { name: input.name } : {}),
      }),
    ),
  )
  registerTrustedIpcContract(computeSlotsIpc.renameNode, guard, (_event, input) =>
    result((service) => service.renameNode(input.nodeId, input.name)),
  )
  registerTrustedIpcContract(computeSlotsIpc.updateCodexHostConnection, guard, (_event, input) =>
    result((service) =>
      service.updateCodexHostConnection(input.nodeId, readDraft(input.connection.draftId)),
    ),
  )
  registerTrustedIpcContract(computeSlotsIpc.removeNode, guard, (_event, input) =>
    result((service) => service.removeNode(input.nodeId)),
  )
  registerTrustedIpcContract(computeSlotsIpc.discoverLocalCodexHost, guard, () =>
    result((service) => service.discoverLocalCodexHost()),
  )
  registerTrustedIpcContract(computeSlotsIpc.importLocalCodexHost, guard, (_event, input) =>
    result((service) => service.importLocalCodexHost(input.origin)),
  )
}
