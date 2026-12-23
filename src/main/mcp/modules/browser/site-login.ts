import {
  allowsAccountNavigation,
  browserSiteKey,
} from '../../../../shared/web-resources/browser-site-key'
import type { ToolExecutionContext } from '../../types'
import { browserWorkspaceError } from '../../../browser/browser-task-errors'
import type { BrowserManager } from '../../../browser/browser-manager'
import type { WebResourceService } from '../../../web-resources/web-resource-service'
import { accountNavigationOrigins } from '../../../web-resources/account-navigation-origins'

/** Only the host's interactive local run can use the project's ordinary site login. */
export function interactiveBrowserWorkspace(context?: ToolExecutionContext) {
  const workspace = context?.trustedWorkspace
  if (
    workspace?.kind !== 'local' ||
    workspace.workspaceKey !== context?.workspaceKey ||
    workspace.rootPath !== workspace.workspaceKey ||
    !context.conversationId ||
    !context.agentRunId ||
    context.scheduledTaskPolicy ||
    context.ownerExecutionId ||
    context.ownerSession ||
    context.ownerAllowedTools ||
    context.workTaskPolicy ||
    context.webSearchSource ||
    context.articlePublishingPolicy ||
    context.imageResearchPolicy
  )
    return
  return workspace
}

export function accountNavigationScope(entryUrl: string, interactive: boolean) {
  const origin = new URL(entryUrl).origin
  const site = interactive && browserSiteKey(origin)
  return {
    allowedOrigins: accountNavigationOrigins(origin),
    ...(site && { allowedSiteKey: site }),
  }
}

export async function resolveAgentSiteLogin(
  service: WebResourceService,
  manager: BrowserManager,
  workspaceKey: string,
  workspaceId: string,
  url: string,
  blankDraftId: string | undefined,
  assertCurrent: () => void,
  reportWait: (waiting: boolean) => void,
  signal?: AbortSignal,
) {
  assertCurrent()
  if (!url || url === 'about:blank') {
    const result = await service.beginDraft(workspaceId)
    if (!result.success) throw new Error(result.error.message)
    return { profileId: result.data.browserProfileId, draftId: result.data.draftId }
  }
  const target = new URL(url)
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password)
    throw new Error('仅支持不含凭证的 HTTP 或 HTTPS 网址')
  const origin = target.origin
  const input = { origin, blankDraftId }
  const first = await service.resolveSiteLogin(workspaceId, input)
  if (!first.success) throw new Error(first.error.message)
  assertCurrent()
  let binding = first.data
  if (binding.kind === 'choose') {
    // Wait without prompting in a different project. Once shown, even A → B → A
    // invalidates the choice. Ordinary opens do not depend on the foreground.
    const switched = new AbortController()
    const choiceSignal = signal ? AbortSignal.any([signal, switched.signal]) : switched.signal
    let unsubscribe: (() => void) | undefined
    try {
      let ready = false
      reportWait(true)
      await new Promise<void>((resolve, reject) => {
        choiceSignal.throwIfAborted()
        const cancel = () => reject(choiceSignal.reason)
        choiceSignal.addEventListener('abort', cancel, { once: true })
        unsubscribe = manager.onMainWorkspaceChanged((key) => {
          if (key === workspaceKey) {
            ready = true
            choiceSignal.removeEventListener('abort', cancel)
            resolve()
          } else if (ready) switched.abort(browserWorkspaceError('switched'))
        })
      })
      assertCurrent()
      choiceSignal.throwIfAborted()
      const selectedAccountId = await manager.chooseAgentSiteAccount(
        workspaceKey,
        origin,
        binding.accounts,
        choiceSignal,
      )
      choiceSignal.throwIfAborted()
      if (manager.getHostWorkspaceKey() !== workspaceKey) throw browserWorkspaceError('switched')
      assertCurrent()
      if (!selectedAccountId) throw new Error('已取消选择账号，未打开网页')
      const result = await service.resolveSiteLogin(workspaceId, { ...input, selectedAccountId })
      choiceSignal.throwIfAborted()
      if (manager.getHostWorkspaceKey() !== workspaceKey) throw browserWorkspaceError('switched')
      if (!result.success) throw new Error(result.error.message)
      assertCurrent()
      binding = result.data
      if (binding.kind !== 'account' || binding.accountId !== selectedAccountId)
        throw new Error('所选账号已变化，未打开网页')
    } finally {
      unsubscribe?.()
      reportWait(false)
    }
  }
  const profileId = binding.browserProfileId
  if (binding.kind === 'draft') return { profileId, draftId: binding.draftId }
  const launch = service.resolveLaunch(binding.accountId)
  if (!launch.success || launch.data.browserProfileId !== profileId)
    throw new Error('默认账号已归档或登录环境已改变')
  if (!allowsAccountNavigation(accountNavigationScope(launch.data.entryUrl, true), origin))
    throw new Error('目标网址超出登记账号边界，请挂载已登录的目标网页')
  return { profileId, accountId: binding.accountId }
}
