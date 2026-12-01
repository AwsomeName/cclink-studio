import type { WebAffair } from '@shared/web-affairs/web-affair-types'
import type {
  StartArticlePublishingTaskInput,
  StartArticlePublishingTaskResult,
} from '@shared/article-publishing/article-publishing-types'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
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
  csdn: 'CSDN',
}

export function articlePublishingPlatformLabel(adapterId: string | undefined): string {
  return PLATFORM_LABEL[adapterId ?? 'csdn'] ?? 'CSDN'
}

/** The publishing task's own Agent conversation; created (or restored) on demand. */
export async function ensurePublishingConversation(
  workspaceRef: WorkspaceRef,
  affair: WebAffair,
  conversationId: string,
  activate: boolean,
  revealPanel = true,
): Promise<string> {
  const agent = useAgentStore.getState()
  const existing = agent.conversations[conversationId]
  agent.createConversation({
    id: conversationId,
    runtime: createConversationRuntimeForWorkspace(workspaceRef),
    activate: false,
  })
  if (existing?.archivedAt) await agent.restoreArchivedConversation(conversationId)
  agent.renameConversation(
    conversationId,
    `发布文章 · ${affair.title} · ${articlePublishingPlatformLabel(affair.articlePublishing?.adapterId)}`,
  )
  if (activate) {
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
    revealPanel?: boolean
  } = {},
): Promise<StartArticlePublishingTaskResult> {
  const publishing = affair.articlePublishing
  if (!publishing) throw new Error('这不是文章发布任务')
  const conversationId = `article-publishing-${affair.id}`
  const agent = useAgentStore.getState()
  const revealPanel = options.revealPanel ?? true
  await ensurePublishingConversation(workspaceRef, affair, conversationId, true, revealPanel)
  agent.addUserMessage(
    publishing.execution.status === 'interrupted'
      ? `从已核验的中断位置继续发布：${affair.title}`
      : `开始执行文章发布：${affair.title}`,
    conversationId,
  )
  const result = await window.cclinkStudio.articlePublishing.startTask({
    workspaceRef,
    affairId: affair.id,
    ...(options.retry ?? {}),
  })
  if (!result.success) {
    agent.addSystemMessage(`发布 Runtime 未启动：${result.error.message}`, conversationId)
    throw new Error(result.error.message)
  }
  await ensurePublishingConversation(
    workspaceRef,
    result.data.affair,
    result.data.conversationId,
    true,
    revealPanel,
  )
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
