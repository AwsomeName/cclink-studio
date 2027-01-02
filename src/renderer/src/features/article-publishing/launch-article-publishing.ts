import {
  publishingConversationId,
  platformReviewLabel,
} from '@shared/article-publishing/submission'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import type { WebAffair } from '@shared/web-affairs/web-affair-types'
import type {
  StartArticlePublishingTaskInput,
  StartArticlePublishingTaskResult,
} from '@shared/article-publishing/article-publishing-types'
import { sameWorkspaceIdentity, workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useUIStore } from '../../stores/ui-store'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'

const PLATFORM_LABEL: Record<string, string> = {
  bilibili: 'B站动态',
  jike: '即刻',
  toutiao: '头条微头条',
  weibo: '微博',
  xiaohongshu: '小红书',
  juejin: '掘金',
  zhihu: '知乎',
  wechat: '公众号',
  csdn: 'CSDN',
}

export function articlePublishingPlatformLabel(adapterId: string | undefined): string {
  return PLATFORM_LABEL[adapterId ?? 'csdn'] ?? 'CSDN'
}

/** The publishing task's own Agent conversation; created (or restored) on demand. */
export async function ensurePublishingConversation(
  workspaceRef: WorkspaceRef,
  affair: Pick<WebAffair, 'workspaceRef' | 'title' | 'articlePublishing' | 'submission'>,
  conversationId: string,
  activate: boolean,
  revealPanel = true,
): Promise<string> {
  const intent = captureWorkbenchIntent(workspaceRef)
  if (!affair.workspaceRef || !sameWorkspaceIdentity(affair.workspaceRef, workspaceRef))
    throw Error('发布任务不属于此工作空间')
  if (activate) intent.assertCurrent()
  const agent = useAgentStore.getState()
  const existing = agent.conversations[conversationId]
  agent.createConversation({
    id: conversationId,
    runtime: createConversationRuntimeForWorkspace(workspaceRef),
    activate: false,
  })
  if (existing?.archivedAt)
    await agent.restoreArchivedConversation(conversationId, {
      archivedAt: existing.archivedAt,
      updatedAt: existing.updatedAt,
      activate: false,
    })
  if (!existing || (!affair.submission && affair.articlePublishing))
    agent.renameConversation(
      conversationId,
      !affair.articlePublishing
        ? affair.title
        : `发布文章 · ${affair.title} · ${articlePublishingPlatformLabel(affair.articlePublishing?.adapterId)}`,
    )
  if (
    activate &&
    intent.workspaceCurrent() &&
    (intent.current() || useAgentStore.getState().activeConversationId === conversationId)
  ) {
    agent.switchConversation(conversationId)
    useUIStore
      .getState()
      .setAgentPanelMode(revealPanel ? 'right' : 'hidden', revealPanel ? 'user' : 'system')
  }
  return conversationId
}

/**
 * Starts or resumes a publishing task through main (the WebAffair stays the only owner of its
 * progress) and mounts its account page into the task's conversation.
 */
export async function launchArticlePublishing(
  workspaceRef: WorkspaceRef,
  affair: WebAffair,
  options: {
    retry?: Pick<StartArticlePublishingTaskInput, 'csdnRetry' | 'bilibiliRetry'>
    fromPromotion?: true
    revealPanel?: boolean
  } = {},
): Promise<StartArticlePublishingTaskResult> {
  const publishing = affair.articlePublishing
  if (!publishing) throw new Error('这不是文章发布任务')
  const conversationId = publishingConversationId(affair)
  const agent = useAgentStore.getState()
  const revealPanel = options.revealPanel ?? true
  const intent = captureWorkbenchIntent(workspaceRef)
  await ensurePublishingConversation(workspaceRef, affair, conversationId, true, revealPanel)
  if (
    !intent.workspaceCurrent() ||
    useAgentStore.getState().activeConversationId !== conversationId
  )
    throw Error('发布会话已切换')
  agent.addUserMessage(
    platformReviewLabel(publishing) ||
      (publishing.execution.status === 'result-unknown' &&
        (affair.submission || options.fromPromotion))
      ? `只读核查发布结果：${affair.title}`
      : publishing.execution.status === 'interrupted'
        ? `从已核验的中断位置继续发布：${affair.title}`
        : `开始执行文章发布：${affair.title}`,
    conversationId,
  )
  const result = await window.cclinkStudio.articlePublishing.startTask({
    workspaceRef,
    affairId: affair.id,
    ...(options.fromPromotion && { fromPromotion: true as const }),
    ...(options.retry ?? {}),
  })
  if (!result.success) {
    agent.addSystemMessage(`发布 Runtime 未启动：${result.error.message}`, conversationId)
    throw new Error(result.error.message)
  }
  // The initial action selected the conversation. The receipt may mount the
  // original page but has no authority to restore or select a second time.
  const original = useAgentStore.getState().conversations[conversationId]
  if (
    result.data.affair.id !== affair.id ||
    result.data.conversationId !== conversationId ||
    !sameWorkspaceIdentity(result.data.affair.workspaceRef, workspaceRef)
  )
    throw Error('发布回执来源不匹配，请核对原任务')
  if (
    !original?.runtime.workspaceRef ||
    original.archivedAt ||
    !sameWorkspaceIdentity(original.runtime.workspaceRef, workspaceRef)
  )
    return result.data
  agent.addMountedResource(
    {
      id: `browser-${result.data.browserTabId}`,
      kind: 'browser',
      label: `${articlePublishingPlatformLabel(publishing.adapterId)}发布页`,
      ref: {
        type: 'browser',
        tabId: result.data.browserTabId,
        workspaceKey: workspaceRefKey(workspaceRef),
      },
    },
    result.data.conversationId,
  )
  return result.data
}
