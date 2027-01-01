import type { WebSearchResult } from '../../shared/web-search/web-search-types'
import { webSearchIpcContracts } from '../../shared/ipc/web-search-contract'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import { queryGlobalSource } from './query-global-source'
import type { WebSearchService } from './web-search-service'

async function run<T>(operation: () => T | Promise<T>): Promise<WebSearchResult<T>> {
  try {
    return { success: true, data: await operation() }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : '联网搜索操作失败' }
  }
}

export function registerWebSearchIpc(
  getService: () => WebSearchService | null,
  guard: TrustedRendererGuard,
): void {
  const service = (): WebSearchService => {
    const current = getService()
    if (!current) throw new Error('联网搜索当前不可用，其他本地功能可继续使用')
    return current
  }
  const pending = new Map<string, AbortController>()
  guard.ipcRegistrations?.onDispose(() => {
    for (const controller of pending.values()) controller.abort()
    pending.clear()
  })
  registerTrustedIpcContract(webSearchIpcContracts.query, guard, ({ sender }, input) =>
    run(async () => {
      if (input.source !== 'web' || input.requestId === undefined)
        return queryGlobalSource(input, service)
      const key = sender.id + '/' + input.requestId
      if (pending.has(key)) throw Error('重复的联网搜索请求')
      const controller = new AbortController()
      pending.set(key, controller)
      const cancel = () => controller.abort()
      sender.once('destroyed', cancel)
      try {
        return await queryGlobalSource(input, service, undefined, controller.signal)
      } finally {
        pending.delete(key)
        sender.off('destroyed', cancel)
      }
    }),
  )
  registerTrustedIpcContract(webSearchIpcContracts.cancelQuery, guard, ({ sender }, id) =>
    run(async () => pending.get(sender.id + '/' + id)?.abort()),
  )
  registerTrustedIpcContract(webSearchIpcContracts.provider, guard, (_event, input) =>
    run(() => service().provider(input)),
  )
  registerTrustedIpcContract(webSearchIpcContracts.getStatus, guard, () =>
    run(() => service().getStatus()),
  )
  registerTrustedIpcContract(webSearchIpcContracts.saveSettings, guard, (_event, input) =>
    run(() => service().saveSettings(input)),
  )
  registerTrustedIpcContract(webSearchIpcContracts.verify, guard, (_event, input) =>
    run(() => service().verify(input)),
  )
  registerTrustedIpcContract(webSearchIpcContracts.getUsage, guard, (_event, month) =>
    run(() => service().getUsage(month)),
  )
}
