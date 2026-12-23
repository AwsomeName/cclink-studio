import { app, clipboard, dialog, type BrowserWindow } from 'electron'
import type {
  CodexHostConnectionInput,
  VerifiedCodexHostManifest,
  ComputeSlotResult,
} from '../../shared/compute-slots'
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
  retryConnection?: (machineId: string) => boolean | void,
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
    result((service) => {
      if (
        input.nodeId?.startsWith('codexhost:') &&
        retryConnection?.(input.nodeId.slice('codexhost:'.length))
      )
        return service.getBoard()
      return service.refresh(input.nodeId, input.scope)
    }),
  )
  registerTrustedIpcContract(computeSlotsIpc.cancel, guard, (_event, input) =>
    result(async (service) => {
      service.cancel(input.nodeId)
      return null
    }),
  )
  let draft:
    | {
        id: string
        connection: CodexHostConnectionInput
        valid: boolean
        verifiedManifest?: VerifiedCodexHostManifest
        tokenDraftId?: string
        controller?: AbortController
        expires: number
      }
    | undefined
  let expiration: ReturnType<typeof setTimeout> | undefined
  function clearDraft(): void {
    draft?.controller?.abort()
    clearTimeout(expiration)
    draft = undefined
  }
  function readDraft(id: string) {
    if (!draft || !draft.valid || draft.id !== id || Date.now() >= draft.expires)
      throw new Error('请重新粘贴登录信息')
    return draft
  }
  registerTrustedIpcContract(computeSlotsIpc.editRoutes, guard, (_event, input) =>
    result(async (service) => {
      const current = input.action === 'link' ? readDraft(input.draftId) : undefined
      await service.routes.edit(
        input,
        async (name, addresses, peer) => {
          const { response } = await dialog.showMessageBox({
            type: 'warning',
            buttons: ['取消', peer ? '信任并检查' : '保存并检查'],
            defaultId: 0,
            cancelId: 0,
            message: peer ? '确认这是可信局域网中的原电脑' : '为「' + name + '」添加连接地址',
            detail:
              addresses.join('\n') +
              '\n\n' +
              (peer
                ? '本机网络接口和对端设备标识为 ' +
                  peer +
                  '。HTTP 将明文传输整机访问令牌。仅在可信网络中确认。'
                : '仅添加由这台电脑提供的地址。' +
                  (current
                    ? '将使用该链接自带的凭据。'
                    : '检查时会向这些地址发送已配对主机的整机访问令牌。') +
                  '局域网 HTTP 首次可达时还需确认设备。'),
          })
          return response === 1
        },
        current?.connection,
      )
      if (current && draft === current) clearDraft()
      return service.getBoard()
    }),
  )
  registerTrustedIpcContract(computeSlotsIpc.previewCodexHostInput, guard, (_event, input) =>
    result(async (service) => {
      const previous = draft
      const conn = input.connection
      let connection: CodexHostConnectionInput

      if ('text' in conn) {
        let text = conn.text
        if (conn.edit) {
          if (!previous || previous.id !== conn.edit.previousId || previous.expires <= Date.now())
            throw new Error('输入已过期，请重新填写')
          const raw =
            previous.connection.kind === 'paste'
              ? previous.connection.text
              : previous.connection.token
          if (conn.edit.end > raw.length || conn.edit.start > conn.edit.end)
            throw new Error('输入已变化，请重新填写')
          text = raw.slice(0, conn.edit.start) + text + raw.slice(conn.edit.end)
        }
        if (text.length > 8192) throw new Error('输入过长')
        connection =
          conn.origin === undefined
            ? { kind: 'paste', text }
            : { kind: 'manual', origin: conn.origin, token: text }
      } else if ('token' in conn) {
        connection = { kind: 'manual', origin: conn.origin, token: conn.token }
      } else if ('tokenDraftId' in conn) {
        if (
          !previous ||
          previous.tokenDraftId !== conn.tokenDraftId ||
          previous.expires <= Date.now()
        )
          throw new Error('请重新粘贴远程访问令牌')
        const token =
          previous.connection.kind === 'manual'
            ? previous.connection.token
            : previous.connection.text.trim()
        connection = { kind: 'manual', origin: conn.origin, token }
      } else {
        clearDraft()
        const value = clipboard.readText()
        if (value.length > 8192) throw new Error('剪贴板内容过长，请复制单条登录信息')
        if (conn.origin !== undefined) {
          if (!value.trim()) {
            return {
              ok: false as const,
              issue: 'empty' as const,
              maskedEcho: '',
              detectedLabel: '空内容',
              message: '剪贴板为空，请先复制远程访问令牌',
              host: null,
              prefillOrigin: null,
            }
          }
          connection = { kind: 'manual', origin: conn.origin, token: value }
        } else {
          connection = { kind: 'paste', text: value }
        }
      }

      const preview = service.previewCodexHostInput(connection)
      clearDraft()
      const tokenDraftId =
        'tokenDraftId' in conn
          ? conn.tokenDraftId
          : connection.kind === 'manual' || (!preview.ok && preview.issue === 'bare-token')
            ? conn.draftId
            : undefined
      draft = {
        id: conn.draftId,
        valid: preview.ok,
        connection,
        tokenDraftId,
        expires: Date.now() + 300000,
      }
      expiration = setTimeout(clearDraft, 300000)
      expiration.unref()
      return preview
    }),
  )
  registerTrustedIpcContract(computeSlotsIpc.clearCodexHostDraft, guard, (_event, { draftId }) =>
    result(async () => {
      if (!draftId || draft?.id === draftId) clearDraft()
      return null
    }),
  )
  registerTrustedIpcContract(computeSlotsIpc.verifyCodexHostInput, guard, (_event, input) =>
    result(async (service) => {
      const current = readDraft(input.connection.draftId)
      current.controller?.abort()
      const controller = new AbortController()
      current.controller = controller
      current.verifiedManifest = undefined

      const verified = await service.verifyCodexHostInput(current.connection, controller.signal)
      if (draft !== current || current.controller !== controller) throw new Error('请重新测试连接')
      if (verified.ok) current.verifiedManifest = verified.manifest
      return verified
    }),
  )
  registerTrustedIpcContract(computeSlotsIpc.addCodexHost, guard, (_event, input) =>
    result(async (service) => {
      const current = readDraft(input.connection.draftId)
      const outcome = await service.addCodexHost(
        {
          connection: current.connection,
          ...(input.name ? { name: input.name } : {}),
        },
        current.verifiedManifest,
      )
      if (draft === current && outcome.status === 'saved') {
        clearDraft()
      }
      return outcome
    }),
  )
  registerTrustedIpcContract(computeSlotsIpc.renameNode, guard, (_event, input) =>
    result((service) => service.renameNode(input.nodeId, input.name)),
  )
  registerTrustedIpcContract(computeSlotsIpc.updateCodexHostConnection, guard, (_event, input) =>
    result(async (service) => {
      const current = readDraft(input.connection.draftId)
      const outcome = await service.updateCodexHostConnection(
        input.nodeId,
        current.connection,
        current.verifiedManifest,
      )
      if (draft === current && outcome.status === 'saved') {
        clearDraft()
      }
      return outcome
    }),
  )
  registerTrustedIpcContract(computeSlotsIpc.removeNode, guard, (_event, input) =>
    result((service) => service.removeNode(input.nodeId)),
  )
  registerTrustedIpcContract(computeSlotsIpc.loginStartup, guard, (event, input) =>
    result((service) => service.loginStartup.run(input, app, () => guard.isTrusted(event))),
  )
  registerTrustedIpcContract(computeSlotsIpc.localAccess, guard, (event, input) =>
    result((service) =>
      service.localAccess.run(
        input,
        () => guard.isTrusted(event),
        (link) => {
          clipboard.writeText(link)
          return clipboard.readText() === link
        },
      ),
    ),
  )
  registerTrustedIpcContract(computeSlotsIpc.localDesktop, guard, (event, action) =>
    result((service) => service.localDesktop.run(action, () => guard.isTrusted(event))),
  )
  registerTrustedIpcContract(computeSlotsIpc.discoverLocalCodexHost, guard, () =>
    result((service) => service.discoverLocalCodexHost()),
  )
  registerTrustedIpcContract(computeSlotsIpc.importLocalCodexHost, guard, (_event, input) =>
    result((service) => service.importLocalCodexHost(input.origin)),
  )
}
