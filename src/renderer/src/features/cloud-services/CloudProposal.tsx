import { isOwnerConversationId } from '@shared/owner/profile'
import { useEffect, useState } from 'react'
import { create } from 'zustand'
import type { Review, CloudItem } from '@shared/ipc/cloud-services'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useUIStore } from '../../stores/ui-store'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { focusAgentComposer } from '../markdown/markdown-navigation'
import { openHosting } from '../personal-app/hosting-navigation'

// Navigation only. The main process owns the proposal and its expiration.
export const useCloudLink = create<{
  request?: { root: string; generation: number; ticket: string; conversation: string; run: string }
}>(() => ({}))
export function CloudProposal({ conversation }: { conversation: string }) {
  const generation = useWorkspaceStore((s) => s.generation)
  const active = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const ref = useAgentStore((s) => s.conversations[conversation]?.runtime.workspaceRef)
  const run = useAgentStore((s) => {
    const session = s.conversations[conversation]
    if (session?.activeRunId || session?.hubSource || isOwnerConversationId(conversation)) return
    return session?.lastRunId
  })
  const root =
    ref?.kind === 'local' && active.kind === 'local' && ref.path === active.path
      ? ref.path
      : undefined
  const [review, display] = useState<Review>()
  useEffect(() => {
    display(undefined)
    const api = window.cclinkStudio?.cloudServices
    if (!api || !root || !run) return
    let live = true
    void api.workspace(root, { action: 'proposal', conversation, run }).then(
      (response) => {
        if (live && response.ok) display(response.value.review)
      },
      () => {},
    )
    const timer = setTimeout(() => {
      live = false
      display(undefined)
    }, 300000)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [generation, root, run, conversation])
  if (!root || !review || !run || review.proposedRun !== run || review.proposedBy !== conversation)
    return null
  return (
    <div className="ai-reviews ai-reviews-inline">
      <div className="ai-review-row">
        {review.rollback ? '回滚' : '部署'}提案 · {review.binding.alias} ·{' '}
        {review.binding.environment === 'production' ? '生产' : '测试'}
        <button
          className="settings-secondary-btn"
          onClick={() => {
            useCloudLink.setState({
              request: { root, generation, ticket: review.ticket, conversation, run },
            })
            openHosting(root, 'cloud')
            display(undefined)
          }}
        >
          审查并确认
        </button>
      </div>
    </div>
  )
}

export function askCloudAgent(
  root: string,
  item: CloudItem,
  action: 'usage' | 'logs' | 'versions' | 'status' | 'deploy' | { rollback: string },
) {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  if (ref.kind !== 'local' || ref.path !== root) return
  const s = useAgentStore.getState()
  const current = s.conversations[s.activeConversationId]
  const prompt =
    '请用 cloud_service 核对当前项目' +
    (item.environment === 'production' ? '生产' : '测试') +
    '环境的服务 ID ' +
    item.id +
    (typeof action === 'object'
      ? '，评估回滚风险，并用 propose_rollback 提出回滚到 ' +
        action.rollback +
        ' 的提案，等我在 Studio 审查。'
      : action === 'deploy'
        ? '，评估部署风险，并用 propose_deploy 提出部署 main 最新提交的提案，等我在 Studio 审查。'
        : '，查询' +
          {
            usage: '用量并分析变化',
            logs: '脱敏日志并分析异常',
            versions: '历史版本并评估回滚风险',
            status: '状态与最近发布结果',
          }[action] +
          '。仅分析，不执行变更。')
  const workspace = current?.runtime.workspaceRef
  if (
    !current ||
    isOwnerConversationId(current.id) ||
    current.input ||
    current.activeRunId ||
    current.archivedAt ||
    current.hubSource ||
    workspace?.kind !== 'local' ||
    workspace.path !== root ||
    current.scope.kind !== 'all'
  )
    s.createConversation({
      runtime: createConversationRuntimeForWorkspace(ref),
      activate: true,
      input: prompt,
    })
  else s.setInput(prompt, current.id)
  useUIStore.getState().showAgentChat()
  requestAnimationFrame(focusAgentComposer)
}
