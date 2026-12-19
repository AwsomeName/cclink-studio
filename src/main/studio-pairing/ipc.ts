import { clipboard, dialog } from 'electron'
import { z } from 'zod'
import { bindIpcParser } from '../../shared/ipc/contract'
import { studioPairingIpc, type PairResult } from '../../shared/ipc/studio-pairing'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { StudioPairing } from './pairing'
const id = z.string().uuid()
const schema = z.union([
  z.object({ action: z.enum(['status', 'invite', 'cancel', 'choose', 'copy']) }).strict(),
  z.object({ action: z.literal('connect'), code: z.string().regex(/^\d{6}$/u) }).strict(),
  z.object({ action: z.literal('approve'), id, remember: z.boolean() }).strict(),
  z.object({ action: z.enum(['remove', 'reconnect', 'askAI', 'allowAI', 'denyAI']), id }).strict(),
])
export function registerPairing(get: () => StudioPairing | null, guard: TrustedRendererGuard) {
  const invalid = (): PairResult => ({
    state: { name: 'Studio', devices: [] },
    error: '配对暂不可用，请重试。',
  })
  const watched = new WeakSet<Electron.WebContents>()
  registerTrustedIpcContract(
    bindIpcParser(studioPairingIpc.manage, (args) => z.tuple([schema]).parse(args), invalid),
    guard,
    async ({ sender }, action) => {
      const service = get()
      if (!service) return invalid()
      if (!watched.has(sender)) {
        watched.add(sender)
        const cancel = () => service.cancel()
        sender.once('destroyed', cancel)
        sender.on('render-process-gone', cancel)
        sender.on('did-start-navigation', (details) => {
          if (details.isMainFrame && !details.isSameDocument) cancel()
        })
      }
      try {
        await service.run(
          action,
          async () => {
            const result = await dialog.showOpenDialog({
              title: '选择允许对方只读访问的文件夹',
              buttonLabel: '选择共享目录',
              properties: ['openDirectory'],
            })
            return result.canceled ? undefined : result.filePaths[0]
          },
          (code) => clipboard.writeText(code),
        )
        return { state: service.state() }
      } catch {
        const error =
          action.action === 'allowAI'
            ? '本机 CodexHost 尚未就绪。请在下方「CodexHost 主机」检查本机安装和启动状态，再点「允许本次 AI 访问」重试。Studio 仅使用本机已安装的 CodexHost，不会自动安装或重启。文件仍可浏览。'
            : action.action === 'choose'
              ? '该目录不可共享，请选择可读取的具体项目文件夹。'
              : action.action === 'reconnect'
                ? '对方离线或已取消授权。请检查本地网络，或重新配对。'
                : '操作未完成，请检查连接和授权后重试。'
        return { state: service.state(), error }
      }
    },
  )
}
