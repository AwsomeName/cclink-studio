/**
 * 微信公众号转换及独立的个人微信只读查询
 */

import { wechatIpcContracts } from '../../shared/ipc/workbench-contract'
import { InboxReader } from '../wechat/inbox'
import { convertMarkdownDocumentToWechatHTML } from '../wechat/convert'
import { registerTrustedIpcContract, type TrustedRendererGuard } from './trusted-renderer-guard'

export function registerWechatIPC(trustedRendererGuard: TrustedRendererGuard): void {
  const reader = new InboxReader()
  trustedRendererGuard.ipcRegistrations?.onDispose(() => reader.dispose())
  registerTrustedIpcContract(wechatIpcContracts.inbox, trustedRendererGuard, (event, request) =>
    reader.request(event.sender, request),
  )
  registerTrustedIpcContract(
    wechatIpcContracts.convert,
    trustedRendererGuard,
    async (_event, input) => {
      try {
        return await convertMarkdownDocumentToWechatHTML(input.markdown, input.documentPath)
      } catch (error) {
        return { error: String(error) }
      }
    },
  )
}
