import { parseMessageParts } from '@shared/message-parts'
import { localOrder } from '@shared/runtime-order'
import { useSettingsStore } from '../../stores/settings-store'
import { isOpenCode, isRetiredRuntimeBinding } from '@shared/agent-runtime'
import {
  handoffBinding,
  handoffKindOf,
  handoffLabels,
  ordinaryAgentChat,
  type HandoffKind,
  type HandoffRequest,
} from '@shared/agent-handoff'
import type { CodexHostMachine } from '@shared/codexhost-workspace'
import { dispatchReview } from './remote-review'
import type { AgentRuntimeRunRecord } from '@shared/agent-protocol'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import {
  createConversationRunController,
  waitForSendAcceptance,
} from './conversation-run-controller'
import { conversationBusyStatus } from './conversation-state'
import { matchesQuotaDraft } from './handoff-images'

import { reserveHandoff, settleHandoff, type HandoffReservation } from './handoff-reservation'
const store = useAgentStore.getState
export interface HandoffOptions {
  replay?: { runId: string; message: string; draft: string }
  auto?: boolean
  api?: HandoffRequest['api']
  openCode?: HandoffRequest['openCode']
  pending?: HandoffReservation<HandoffKind> & { next?: true }
  switching?: boolean
  handled?: string
  attempts?: { messageId: string; exhausted: HandoffKind[] }
}
export function canHandoff(c?: AgentConversationState) {
  return (
    !!c &&
    ordinaryAgentChat(c.id) &&
    c.runtime.location === 'local' &&
    c.runtime.workspaceRef?.kind !== 'remote' &&
    !c.archivedAt &&
    !isRetiredRuntimeBinding(c.runtimeBinding)
  )
}
/** One-off text review on a paired host. It never becomes the conversation's executor. */
export function canReview(c?: AgentConversationState) {
  return canHandoff(c)
}
export function nextTargets(c: AgentConversationState) {
  if (!canHandoff(c)) return []
  const order = localOrder(useSettingsStore.getState().settings.runtimeOrders)
  const current = handoffKindOf(c.runtimeBinding)
  return order
    .slice(order.findIndex((kind) => kind === current) + 1)
    .filter((kind) => kind !== 'opencode' || !!c.handoff?.openCode)
}
export function changeHandoff(id: string, update: Partial<HandoffOptions>) {
  const c = store().conversations[id]
  if (c) store().updateHandoff(id, { handoff: { ...c.handoff, ...update } })
}

export async function startReview(id: string, machine: CodexHostMachine, material: string) {
  const c = store().conversations[id]
  const text = material.trim()
  if (
    !text ||
    !canReview(c) ||
    c.remoteReview ||
    c.handoff?.switching ||
    c.queuedMessages?.length ||
    conversationBusyStatus(c, store().pendingConfirmations)
  )
    return
  changeHandoff(id, { switching: true })
  try {
    await dispatchReview(id, machine, text)
  } finally {
    changeHandoff(id, { switching: false })
  }
}

export async function switchAgent(
  id: string,
  targets: HandoffKind[],
  { quotaRunId, next }: Pick<HandoffRequest, 'quotaRunId' | 'next'> = {},
) {
  const c = store().conversations[id]
  if (!canHandoff(c) || c.remoteReview || c.handoff?.switching) return
  const from = handoffKindOf(c.runtimeBinding) ?? 'claude-code'
  if (c.queuedMessageDispatchId || conversationBusyStatus(c, store().pendingConfirmations)) {
    store().addSystemMessage('还有任务或审批未结束，请确认后再切换。', id)
    return
  }
  const last = c.messages.findLast((m) => m.role === 'user')
  if (quotaRunId && last?.resources?.some((r) => r.kind === 'image')) {
    // Claude CLI and API can point to custom, text-only providers. Do not assume vision support.
    const eligible = targets.filter((kind) => kind === 'codex' || kind === 'agy')
    if (!eligible.length) {
      store().addSystemMessage('额度耗尽，后面没有确认支持图片的算力位。请手动切换。', id)
      return
    }
    if (eligible.length !== targets.length)
      store().addSystemMessage('带图消息已跳过未确认支持图片的算力位。', id)
    targets = eligible
  }
  if (!targets.length) {
    store().addSystemMessage('已到算力位列表末尾，请手动选择。', id)
    return
  }
  changeHandoff(id, { switching: true, pending: undefined })
  try {
    const { target, skipped, binding } = await window.cclinkStudio.agent.handoff(id, {
      from,
      targets,
      workspaceRef: c.runtime.workspaceRef,
      quotaRunId,
      api: c.handoff?.api,
      openCode: c.handoff?.openCode,
      next,
    })
    const now = store().conversations[id]
    if (!now?.handoff?.switching || now.activeRunId || now.lastRunId !== c.lastRunId) return
    if (!targets.includes(target)) throw Error('算力位选择已变化')
    store().updateHandoff(id, {
      runtimeBinding: binding ?? handoffBinding(target),
      sessionId: null,
      sessionCompatibilityFingerprint: null,
      lastRunConfigurationReceipt: null,
      contextUsage: null,
      supplementSupported: false,
      messageQueuePauseReason: now.queuedMessages?.length ? '算力位已变化，请核对队列' : null,
    })
    const label = target === 'claude-code' ? c.handoff?.api?.modelName : handoffLabels[target]
    store().addSystemMessage(
      [
        ...skipped.map((s) => '跳过 ' + s),
        (quotaRunId ? '额度耗尽，自动交接' : '会话交接') +
          ' · ' +
          handoffLabels[from] +
          ' → ' +
          label +
          '。保留历史，新会话段将参考原始需求、近期消息和待办。历史附件需重新添加。',
      ].join('\n'),
      id,
      { origin: 'handoff' },
    )
    return target
  } catch (error) {
    store().addSystemMessage(
      '未切换算力位 · ' + (error instanceof Error ? error.message : String(error)),
      id,
    )
  } finally {
    changeHandoff(id, { switching: false })
  }
}

export async function scheduleHandoff(
  id: string,
  targets: HandoffKind[],
  stop: boolean,
  next?: true,
) {
  const c = store().conversations[id]
  if (!canHandoff(c) || !c.activeRunId) return
  changeHandoff(id, { pending: { ...reserveHandoff(c.activeRunId, targets, stop), next } })
  if (!stop) {
    store().addSystemMessage('已安排本轮结束后交接，可在算力位菜单取消。', id)
    return
  }
  const result = await createConversationRunController({ conversationId: id }).abort()
  if (
    result.status !== 'accepted' &&
    store().conversations[id]?.handoff?.pending?.runId === c.activeRunId
  ) {
    changeHandoff(id, { pending: undefined })
    store().addSystemMessage('未确认原任务停止，未交接。', id)
  }
}

export async function onHandoffTerminal(record: AgentRuntimeRunRecord) {
  if (record.status === 'running' || record.status === 'cancelling') return
  const id = record.conversationId
  const c = store().conversations[id]
  if (!canHandoff(c) || c.lastRunId !== record.runId || c.activeRunId) return
  if (c.handoff?.handled === record.runId) return
  const pending = c.handoff?.pending
  if (pending?.runId === record.runId) {
    changeHandoff(id, { pending: undefined, handled: record.runId })
    if (settleHandoff(pending, record.runId, record.status) === 'cancel') {
      store().addSystemMessage('原任务未确认取消，已保留当前算力位。', id)
      return
    }
    if (await switchAgent(id, pending.targets, { next: pending.next })) {
      if (record.status !== 'succeeded')
        store().addSystemMessage('已交接。请核对中断前的操作，发送「继续」接手剩余任务。', id)
    }
  } else if (
    c.handoff?.auto &&
    // OpenCode currently has no verified quota-exhaustion signal.
    !isOpenCode(c.runtimeBinding) &&
    record.status === 'failed' &&
    (record.errorCode === 'quota_exhausted' || record.errorCode === 'quota_exhausted_review')
  ) {
    changeHandoff(id, { handled: record.runId })
    await waitForSendAcceptance(id)
    const before = store().conversations[id]
    if (
      !before?.handoff?.auto ||
      before.lastRunId !== record.runId ||
      before.activeRunId ||
      handoffKindOf(before.runtimeBinding) !== handoffKindOf(c.runtimeBinding)
    )
      return
    const last = before.messages
      .slice()
      .reverse()
      .find((m) => m.role === 'user')
    if (
      record.errorCode === 'quota_exhausted_review' ||
      !last ||
      last.supplement ||
      !matchesQuotaDraft(before, last) ||
      parseMessageParts(last.rawText).body.trim().startsWith('/') ||
      before.queuedMessages?.length ||
      before.mountedResources.length ||
      before.mountedSkills.length ||
      before.scope.kind !== 'all'
    ) {
      store().addSystemMessage(
        '额度耗尽，本轮有工具操作、附件、草稿或特殊上下文。请核对后手动交接，未自动重发。',
        id,
      )
      return
    }
    const prior = before.handoff.attempts
    const exhausted = prior?.messageId === last.id ? [...prior.exhausted] : []
    const from = handoffKindOf(before.runtimeBinding)
    if (from) exhausted.push(from)
    changeHandoff(id, { attempts: { messageId: last.id, exhausted } })
    const target = await switchAgent(
      id,
      nextTargets(before).filter((kind) => !exhausted.includes(kind)),
      { quotaRunId: record.runId },
    )
    const current = store().conversations[id]
    if (
      !target ||
      !current?.handoff?.auto ||
      current.activeRunId ||
      current.lastRunId !== record.runId ||
      !matchesQuotaDraft(current, last) ||
      handoffKindOf(current.runtimeBinding) !== target
    )
      return
    if (current.pendingImages?.length) {
      store().setInput('', id)
      store().clearTransientResources(
        id,
        current.pendingImages.map((img) => img.id),
      )
      store().setMessageQueuePauseReason(null, id)
    }
    const result = await createConversationRunController({ conversationId: id }).resumeHandoff(
      last.rawText,
      record.runId,
      current.pendingImages,
    )
    if (result.status === 'ignored') store().addSystemMessage('现场已变化，请确认后手动继续。', id)
  }
}
