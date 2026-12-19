/**
 * 微信公众号转换及独立的个人微信只读查询
 */

import { wechatIpcContracts } from '../../shared/ipc/workbench-contract'
import type { RuntimeComponentManager } from '../runtime-components/runtime-component-manager'
import { InboxReader } from '../wechat/inbox'
import { convertMarkdownDocumentToWechatHTML } from '../wechat/convert'
import { registerTrustedIpcContract, type TrustedRendererGuard } from './trusted-renderer-guard'

export function registerWechatIPC(
  trustedRendererGuard: TrustedRendererGuard,
  components?: RuntimeComponentManager | null,
): void {
  const reader = new InboxReader(components)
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
