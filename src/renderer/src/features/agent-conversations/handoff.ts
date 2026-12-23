import { isOpenCode, OPEN_CODE_BINDING } from '@shared/agent-runtime'
import {
  allowsHandoffTarget,
  handoffKinds,
  handoffLabels,
  ordinaryAgentChat,
  type HandoffKind,
  type RemoteGrant,
  type ReviewReceipt,
  type HandoffRequest,
} from '@shared/agent-handoff'
import type { CodexHostMachine } from '@shared/codexhost-workspace'
import { workspaceRefKey } from '@shared/workspace-ref'
import { dispatchReview, quotaMaterial, returnImageRefs } from './remote-review'
import type { AgentRuntimeRunRecord } from '@shared/agent-protocol'
import { useAgentStore, type AgentConversationState } from '../../stores/agent-store'
import {
  createConversationRunController,
  waitForSendAcceptance,
} from './conversation-run-controller'
import { conversationBusyStatus } from './conversation-state'
import { matchesQuotaDraft, readHistoryImages } from './handoff-images'
import { imageImportBlockReason } from './image-import-jobs'

import { reserveHandoff, settleHandoff, type HandoffReservation } from './handoff-reservation'
const store = useAgentStore.getState
export interface HandoffOptions {
  /** In flight only. The workspace snapshot saves the grant, never an unconfirmed send. */
  submission?: import('./conversation-submission').SubmissionPreview
  auto?: boolean
  remote?: RemoteGrant
  api?: HandoffRequest['api']
  pending?: HandoffReservation<HandoffKind>
  switching?: boolean
  handled?: string
  localImageRunId?: string
  attempts?: { messageId: string; exhausted: HandoffKind[]; withImages?: boolean }
}
export function canHandoff(c?: AgentConversationState, target?: HandoffKind) {
  return (
    !!c &&
    ordinaryAgentChat(c.id) &&
    (!target || allowsHandoffTarget(!!c.hubSource, target)) &&
    c.runtime.location === 'local' &&
    c.runtime.workspaceRef?.kind !== 'remote' &&
    !c.archivedAt &&
    (c.runtimeBinding?.kind !== 'acp' || isOpenCode(c.runtimeBinding))
  )
}
export function nextTargets(c: AgentConversationState) {
  if (isOpenCode(c.runtimeBinding)) return []
  const order = c.handoffOrder ?? handoffKinds
  const current = c.handoff?.remote?.active ? 'codexhost' : c.runtimeBinding?.kind
  return order.slice(order.findIndex((kind) => kind === current) + 1)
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
    !canHandoff(c, 'codexhost') ||
    c.remoteReview ||
    c.handoff?.remote?.active ||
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
  quotaRunId?: string,
  remoteQuota?: { imageCount: number },
) {
  const c = store().conversations[id]
  const from = isOpenCode(c?.runtimeBinding)
    ? 'opencode'
    : (c?.runtimeBinding?.kind ?? 'claude-code')
  if (!canHandoff(c) || c.remoteReview || from === 'acp' || c.handoff?.switching) return
  if (
    targets.some(
      (target) => !allowsHandoffTarget(!!c.hubSource, target, !!quotaRunId || !!remoteQuota),
    )
  )
    return
  if (c.queuedMessageDispatchId || conversationBusyStatus(c, store().pendingConfirmations)) {
    store().addSystemMessage('还有任务或审批未结束，请确认后再切换。', id)
    return
  }
  const grant = c.handoff?.remote
  const last = c.messages
    .slice()
    .reverse()
    .find((m) => m.role === 'user')
  const authorized =
    quotaRunId &&
    c.handoff?.auto &&
    grant &&
    !grant.active &&
    last &&
    grant.conversationId === id &&
    grant.workspaceKey === (c.runtime.workspaceRef ? workspaceRefKey(c.runtime.workspaceRef) : null)
  const manualImages = !remoteQuota && grant?.images ? grant.active?.imageIds : undefined
  if (grant?.active && targets[0] === from && !remoteQuota) {
    const localImageIds = from === 'codex' ? manualImages : undefined
    changeHandoff(id, { remote: { ...grant, active: undefined, localImageIds } })
    store().addSystemMessage(
      '手动切换 · CodexHost → ' +
        handoffLabels[from] +
        (localImageIds?.length ? '。下一条普通消息将带入近期图片。' : ''),
      id,
      {
        origin: 'handoff',
      },
    )
    return from
  }
  if (
    remoteQuota?.imageCount ||
    (quotaRunId &&
      (c.handoff?.localImageRunId === quotaRunId ||
        last?.resources?.some((r) => r.kind === 'image')))
  ) {
    // Claude CLI and API can point to custom, text-only providers. Do not assume vision support.
    const eligible = targets.filter(
      (kind) => kind === 'codex' || (kind === 'codexhost' && authorized && grant.images),
    )
    if (!eligible.length) {
      store().addSystemMessage(
        '额度耗尽，后面没有已授权且可接收图片的算力位。请核对图片授权或手动切换。',
        id,
      )
      return
    }
    if (eligible.length !== targets.length)
      store().addSystemMessage('带图消息已跳过未授权图片或未确认支持图片的算力位。', id)
    targets = eligible
  }
  if (!authorized && targets.includes('codexhost')) {
    targets = targets.filter((kind) => kind !== 'codexhost')
    if (quotaRunId && !targets.length) {
      store().addSystemMessage('额度耗尽，未授权本会话 CodexHost 接力。请手动选择。', id)
      return
    }
  }
  if (!targets.length) {
    store().addSystemMessage('已到算力位列表末尾，请手动选择。', id)
    return
  }
  changeHandoff(id, { switching: true, pending: undefined })
  try {
    while (targets.length) {
      const { target, skipped, binding } = await window.cclinkStudio.agent.handoff(id, {
        from,
        targets,
        workspaceRef: c.runtime.workspaceRef,
        quotaRunId,
        ...(grant?.active ? { returningFromHost: true as const } : {}),
        api: c.handoff?.api,
      })
      const now = store().conversations[id]
      if (!now?.handoff?.switching || now.activeRunId || now.lastRunId !== c.lastRunId) return
      if (!targets.includes(target)) throw Error('算力位选择已变化')
      if (target === 'codexhost') {
        if (
          !authorized ||
          !quotaRunId ||
          !now.handoff.auto ||
          now.handoff.remote !== grant ||
          (now.runtime.workspaceRef ? workspaceRefKey(now.runtime.workspaceRef) : null) !==
            grant.workspaceKey ||
          !matchesQuotaDraft(now, last) ||
          now.queuedMessages?.length ||
          now.mountedResources.length ||
          now.mountedSkills.length ||
          now.scope.kind !== 'all'
        )
          return
        const material = quotaMaterial(now, last.rawText, last.id)
        if (!material) {
          store().addSystemMessage('本次请求无法交给远端，请核对长度和附件。', id)
          return
        }
        if (skipped.length) store().addSystemMessage(skipped.map((s) => '跳过 ' + s).join('\n'), id)
        const status = await dispatchReview(id, grant.machine, material.text, {
          grant,
          quotaRunId,
          prompt: last.rawText,
          images: now.pendingImages,
          history: material.history,
          missing: material.missing,
        })
        if (status !== 'not-sent') return
        targets = targets.slice(targets.indexOf(target) + 1)
        const live = store().conversations[id]
        if (
          !live?.handoff?.auto ||
          live.activeRunId ||
          live.lastRunId !== quotaRunId ||
          !matchesQuotaDraft(live, last) ||
          live.queuedMessages?.length
        )
          return
        continue
      }
      // Main has committed the local binding. Keep it in sync even if a new draft
      // arrived during the readiness check, but never replay over that draft.
      const pause =
        remoteQuota &&
        (!grant ||
          !last ||
          !canResumeRemote(now, last.id, grant) ||
          now.handoffOrder !== c.handoffOrder)
      const localImageIds = target === 'codex' ? manualImages : undefined
      store().updateHandoff(id, {
        ...((grant?.active || grant?.localImageIds) && now.handoff.remote === grant
          ? { handoff: { ...now.handoff, remote: { ...grant, active: undefined, localImageIds } } }
          : {}),
        runtimeBinding: binding ?? (target === 'opencode' ? OPEN_CODE_BINDING : { kind: target }),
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
          (quotaRunId || remoteQuota ? '额度耗尽，自动交接' : '会话交接') +
            ' · ' +
            (grant?.active ? 'CodexHost' : handoffLabels[from]) +
            ' → ' +
            label +
            '。保留历史，新会话段将参考原始需求、近期消息和待办。' +
            (pause
              ? '会话已变化，未自动发送。请核对后手动继续。'
              : remoteQuota?.imageCount
                ? '本轮带入 ' + remoteQuota.imageCount + ' 张会话图片。'
                : localImageIds?.length
                  ? '下一条普通消息将带入近期图片。'
                  : '历史附件需重新添加。'),
        ].join('\n'),
        id,
        { origin: 'handoff' },
      )
      return pause ? undefined : target
    }
  } catch (error) {
    store().addSystemMessage(
      '未切换算力位 · ' + (error instanceof Error ? error.message : String(error)),
      id,
    )
  } finally {
    changeHandoff(id, { switching: false })
  }
}

export async function scheduleHandoff(id: string, targets: HandoffKind[], stop: boolean) {
  const c = store().conversations[id]
  if (!canHandoff(c) || !c.activeRunId || targets.some((target) => !canHandoff(c, target))) return
  changeHandoff(id, { pending: reserveHandoff(c.activeRunId, targets, stop) })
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
  if (c.handoff?.remote?.active) return
  if (
    record.status === 'succeeded' &&
    c.handoff?.localImageRunId === record.runId &&
    c.handoff.remote
  ) {
    changeHandoff(id, {
      localImageRunId: undefined,
      remote: { ...c.handoff.remote, localImageIds: undefined },
    })
  }
  const pending = c.handoff?.pending
  if (pending?.runId === record.runId) {
    changeHandoff(id, { pending: undefined, handled: record.runId })
    if (settleHandoff(pending, record.runId, record.status) === 'cancel') {
      store().addSystemMessage('原任务未确认取消，已保留当前算力位。', id)
      return
    }
    if (await switchAgent(id, pending.targets)) {
      if (record.status !== 'succeeded')
        store().addSystemMessage('已交接。请核对中断前的操作，发送「继续」接手剩余任务。', id)
    }
  } else if (
    !c.hubSource &&
    c.handoff?.auto &&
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
      before.runtimeBinding?.kind !== c.runtimeBinding?.kind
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
      last.rawText.trim().startsWith('/') ||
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
    if (prior?.messageId === last.id && prior.withImages) {
      // A text-only follow-up may have carried Host history into local Codex.
      // Neither verified vision slot can handle this request a second time.
      store().addSystemMessage('远端和本机 Codex 均已耗尽，保留图文记录，请手动切换。', id)
      return
    }
    const from = before.runtimeBinding?.kind
    if (from && from !== 'acp') exhausted.push(from)
    changeHandoff(id, { attempts: { messageId: last.id, exhausted } })
    const target = await switchAgent(
      id,
      nextTargets(before).filter((kind) => !exhausted.includes(kind)),
      record.runId,
    )
    const current = store().conversations[id]
    if (
      !target ||
      !current?.handoff?.auto ||
      current.activeRunId ||
      current.lastRunId !== record.runId ||
      !matchesQuotaDraft(current, last) ||
      current.runtimeBinding?.kind !== target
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
      current.pendingImages,
    )
    if (result.status === 'ignored') store().addSystemMessage('现场已变化，请确认后手动继续。', id)
  }
}

function canResumeRemote(c: AgentConversationState, messageId: string, grant: RemoteGrant) {
  return (
    canHandoff(c, 'codexhost') &&
    c.handoff?.auto &&
    c.handoff.remote === grant &&
    !c.remoteReview &&
    !c.activeRunId &&
    !c.input &&
    !c.pendingImages?.length &&
    !imageImportBlockReason('local:' + c.id) &&
    !c.mountedResources.length &&
    !c.mountedSkills.length &&
    c.scope.kind === 'all' &&
    !c.queuedMessages?.length &&
    !c.messageQueuePauseReason &&
    c.messages.findLast((m) => m.role === 'user')?.id === messageId &&
    grant.workspaceKey === (c.runtime.workspaceRef ? workspaceRefKey(c.runtime.workspaceRef) : null)
  )
}

// Called only for a live, correlated Host turn with a typed hard limit and no tool or output.
export async function onRemoteQuota(id: string, receipt: ReviewReceipt) {
  const messageId = receipt.messageId
  if (!messageId) return
  await waitForSendAcceptance(id)
  const c = store().conversations[id]
  const grant = c?.handoff?.remote
  const last = c?.messages.findLast((m) => m.role === 'user')
  if (
    grant?.active?.blocked !== 'quota' ||
    grant.active.sessionId !== receipt.sessionId ||
    grant.machine.id !== receipt.machineId ||
    (receipt.turnId && receipt.turnId !== grant.active.lastTurnId) ||
    !last ||
    last.resources?.some((r) => r.kind !== 'image') ||
    !canResumeRemote(c, messageId, grant)
  ) {
    store().addSystemMessage('远端额度耗尽，请确认后手动切换。', id)
    return
  }
  const refs = returnImageRefs(c, messageId)
  // The first submitted turn can include older images, later turns send only new ones.
  const expectedCount = receipt.previousTurnId ? (last.resources?.length ?? 0) : refs.length
  if (expectedCount !== (receipt.imageCount ?? 0) || (last.resources?.length ?? 0) > refs.length) {
    store().addSystemMessage('图片记录与远端回执不符，未自动重发。请核对后手动切换。', id)
    return
  }
  const exhausted = [...new Set<HandoffKind>([...grant.active.exhausted, 'codexhost'])]
  changeHandoff(id, { attempts: { messageId, exhausted, withImages: refs.length > 0 } })
  const targets = nextTargets(c).filter((k) => !exhausted.includes(k))
  if (!targets.length) {
    store().addSystemMessage('远端额度耗尽，后面没有可用算力位。请手动选择。', id)
    return
  }
  let images
  try {
    images = await readHistoryImages(id, refs)
  } catch {
    store().addSystemMessage('无法读取会话图片，未自动切换。请检查图片后手动继续。', id)
    return
  }
  const ready = store().conversations[id]
  if (!canResumeRemote(ready, messageId, grant) || ready.handoffOrder !== c.handoffOrder) {
    store().addSystemMessage('会话或草稿已变化，未自动发送。请手动继续。', id)
    return
  }
  const target = await switchAgent(id, targets, undefined, { imageCount: images.length })
  const now = store().conversations[id]
  if (
    !target ||
    !now?.handoff?.auto ||
    now.handoff.remote?.active ||
    now.mountedSkills.length ||
    now.scope.kind !== 'all' ||
    now.activeRunId ||
    now.runtimeBinding?.kind !== target ||
    now.messages
      .slice()
      .reverse()
      .find((m) => m.role === 'user')?.id !== messageId
  )
    return
  const result = await createConversationRunController({ conversationId: id }).resumeHandoff(
    last.rawText,
    images,
  )
  if (result.status === 'ignored') store().addSystemMessage('现场已变化，请确认后手动继续。', id)
}
