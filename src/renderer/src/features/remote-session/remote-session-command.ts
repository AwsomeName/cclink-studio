import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { useBoundTab } from '../agent-conversations/bound-tab-context'
import { plainMessage } from '@shared/message-parts'
import type { CapabilityBinding } from '@shared/custom-capability/capability-prompt'
import { hostDraftSelection } from '../codexhost-workspace/draft-harness'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { needsApproval } from '../cclink-remote/remote-control-state'
import { findReplyableRemoteQuestion } from '../cclink-remote/remote-question-state'
import { remoteAgentComposerKey, sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useCclinkStore } from '../../stores/cclink-store'
import { useUIStore } from '../../stores/ui-store'
import { useSettingsStore } from '../../stores/settings-store'
import {
  codexHostTabSession,
  codexHostWorkspaceEntry,
  enqueueCodexHostMessage,
  useCodexHostSessionStore as host,
} from '../codexhost-workspace/codexhost-session-store'

export class RemoteDeliveryUnknown extends Error {}
export interface CommandTarget {
  canReveal?: () => boolean
  bindingKey?: string
  capability?: CapabilityBinding
  id: string | null
  name: string
  created?(id: string): void
  enableChat?: () => Promise<void>
}
export class RemoteSessionRebuildRequired extends Error {}
const creating = new Map<string, Promise<string>>()

export function remoteSelection(ref: RemoteWorkspaceRef) {
  return ref.transport === 'codexhost'
    ? (codexHostWorkspaceEntry(host.getState(), ref)?.selectedSessionId ?? null)
    : useCclinkStore.getState().selectedSessionId
}

// Receipts can settle their original command without taking over a newer panel.
export function captureRemoteIntent(ref: RemoteWorkspaceRef) {
  const intent = captureWorkbenchIntent()
  const selection = remoteSelection(ref)
  const binding = useBoundTab.getState()
  return () =>
    intent.current() && remoteSelection(ref) === selection && binding === useBoundTab.getState()
}

function captureReveal(ref: RemoteWorkspaceRef, target: CommandTarget) {
  const current = target.canReveal ?? captureRemoteIntent(ref)
  return (id: string | null) => {
    if (!target.bindingKey || current()) revealRemote(ref, id, target.bindingKey)
  }
}

export function revealRemote(ref: RemoteWorkspaceRef, id: string | null, bindingKey?: string) {
  const binding = useBoundTab.getState()
  if (
    bindingKey &&
    binding?.remote?.key === bindingKey &&
    binding.current() &&
    binding.phase !== 'left'
  ) {
    if (binding.conversationId !== id) binding.retry()
  } else if (ref.transport === 'codexhost') host.getState().select(ref, id)
  else useCclinkStore.getState().selectSession(id)
  const ui = useUIStore.getState()
  ui.setAgentPanelMode('right')
  ui.showAgentChat()
}

export async function selectRemote(
  ref: RemoteWorkspaceRef,
  target: CommandTarget,
  current: () => boolean,
  mode: 'reveal' | 'bound' | 'restore' = 'reveal',
) {
  const bound = mode === 'bound'
  const reveal = captureReveal(ref, target)
  const label = target.capability ? '能力' : bound ? '专属' : '稿件'
  let id = target.id
  if (!current()) return
  if (mode === 'restore') {
    // Returning to the empty composer must never create a session.
    if (ref.transport === 'codexhost') host.getState().select(ref, id)
    else useCclinkStore.getState().selectSession(id)
    return id ?? ''
  }
  if (bound && id?.startsWith('deleted:'))
    throw new RemoteSessionRebuildRequired('原专属会话已删除')
  if (ref.transport === 'codexhost') {
    if (id) {
      await host.getState().loadSession(id)
      if (!current()) return
      if (bound) {
        const state = host.getState()
        const view = state.views[id]
        if (state.viewErrors[id]) throw Error(state.viewErrors[id])
        if (
          !view ||
          view.session.id !== id ||
          view.session.machineId !== ref.endpointId ||
          view.session.workspacePath !== ref.path
        )
          throw Error('未能核对专属会话归属')
        if (view.threadDeleted) throw new RemoteSessionRebuildRequired('原专属会话已删除')
        if (view.removed) throw Error('远端线程暂不可用，请重试')
        if (
          view.session.archivedAt ||
          codexHostWorkspaceEntry(state, ref)?.data?.sessions.find((s) => s.id === id)?.archivedAt
        ) {
          if (typeof window.cclinkStudio.codexHostWorkspace.updateSession !== 'function')
            throw new RemoteSessionRebuildRequired('原专属会话已归档，当前主机不支持恢复')
          await state.updateSession({ sessionId: id, archived: false })
          if (!current()) return
          await state.loadSession(id)
          if (!current()) return
        }
        const latest = host.getState()
        if (
          latest.viewErrors[id] ||
          latest.views[id]?.session.archivedAt ||
          latest.views[id]?.removed ||
          !latest.views[id]
        )
          throw Error(latest.viewErrors[id] || '未能恢复原专属会话')
      }
      if (!codexHostTabSession(host.getState(), ref, id))
        throw Error(label + '会话不可用，请核对连接或恢复会话')
    }
  } else {
    const state = useCclinkStore.getState()
    const lookup = () =>
      useCclinkStore
        .getState()
        .sessions.find((s) => s.id === id && sessionMatchesRemoteWorkspace(s, ref))
    const needsReconcile = () =>
      !!id &&
      useCclinkStore.getState().remoteMessageQueues[remoteAgentComposerKey(ref, id)]?.needsReconcile
    if (
      id &&
      (!lookup() ||
        (bound &&
          (state.sessionsStale || needsReconcile() || lookup()?.statusUnconfirmed === true)))
    ) {
      await state.loadSessions(ref, bound)
      if (current() && bound && lookup()?.statusUnconfirmed === true)
        throw Error('设备尚未确认会话状态，请重试')
    }
    if (!current()) return
    if (id) {
      const row = lookup()
      if (!row)
        throw Error(useCclinkStore.getState().error || '未找到原' + label + '会话，请核对连接')
      if (row.status === 'archived') {
        if (bound && typeof window.cclinkStudio.cclink.setSessionArchived !== 'function')
          throw new RemoteSessionRebuildRequired('原专属会话已归档，当前远端不支持恢复')
        if (!bound || !(await state.setSessionArchived(id, false)))
          throw Error(useCclinkStore.getState().error || '请恢复原' + label + '会话')
        if (!current()) return
      }
    } else {
      const create = async () => {
        const session = await state.createSession(ref, target.name, {
          select: false,
          ...(target.capability ? { capability: target.capability } : {}),
        })
        if (!sessionMatchesRemoteWorkspace(session, ref)) throw Error(label + '会话不属于此项目')
        target.created?.(session.id)
        return session.id
      }
      const key = target.bindingKey
      if (key && !creating.has(key))
        creating.set(
          key,
          create().finally(() => creating.delete(key)),
        )
      id = await (key ? creating.get(key)! : create())
      if (!current()) return
    }
    if (bound) {
      if (!lookup()) await state.loadSessions(ref)
      if (!current()) return
      await state.loadMessages(id, ref, true)
      if (!current()) return
      const row = lookup()
      if (!row || row.status === 'archived' || needsReconcile())
        throw Error('未能核对原专属会话，请检查远程连接后重试')
    }
  }
  if (current()) {
    if (bound && target.bindingKey && localStorage.getItem(target.bindingKey) !== id)
      throw Error('专属会话已变更，请重试')
    if (!bound) reveal(id)
    else if (ref.transport === 'codexhost') host.getState().select(ref, id, false, 'verified')
    else useCclinkStore.getState().selectSession(id, true)
    return id ?? ''
  }
}

export interface Receipt {
  marker: string
  session?: string
  turn?: string
}
export async function dispatchRemote(
  ref: RemoteWorkspaceRef,
  target: CommandTarget,
  prompt: string,
  check: () => void,
  record: (id: string, turn?: string) => void,
  markSubmitted: () => void,
) {
  const text = plainMessage(prompt)
  let id = target.id
  check()
  if (ref.transport === 'cclink') {
    const session = await selectRemote(ref, target, () => {
      check()
      return true
    })
    check()
    if (!session) throw Error('未找到远程会话')
    record(session)
    const state = useCclinkStore.getState()
    if (!state.submitRemoteAgentDraft(ref, session, false, text))
      throw Error(useCclinkStore.getState().error || '远程会话未接受指令')
    markSubmitted()
    return
  }
  const reveal = captureReveal(ref, target)
  const store = host.getState()
  if (!codexHostWorkspaceEntry(store, ref)?.data) await store.loadWorkspace(ref, true)
  check()
  const api = window.cclinkStudio.codexHostWorkspace
  if (!codexHostWorkspaceEntry(host.getState(), ref)?.data?.chatEnabled) {
    if (!target.enableChat) throw Error('请先在右栏开启远程对话')
    await target.enableChat()
    check()
    await store.loadWorkspace(ref, true)
    check()
  }
  if (!id) {
    const workspaceKey = workspaceRefKey(ref)!
    const choice = host.getState().draftHarness[workspaceKey]
    const probe = await api.listSessions({ ref, probeHarnesses: true })
    check()
    if (choice !== host.getState().draftHarness[workspaceKey])
      throw Error('远程算力位已切换，请重新确认')
    const { harness, draftChoice, ready } = hostDraftSelection(
      ref,
      choice,
      useWorkspaceStore.getState().generation,
      probe.success
        ? probe.value.harnesses
        : codexHostWorkspaceEntry(host.getState(), ref)?.data?.harnesses,
      {
        orders: useSettingsStore.getState().settings.runtimeOrders,
        connected: true,
        probe: probe.success ? 'done' : 'failed',
      },
    )
    if (!ready) throw Error('请先在项目会话面板选择并确认可用的远程算力位')
    markSubmitted()
    const result = await api.createSession({
      ref,
      harness,
      ...(target.capability ? { capability: target.capability } : {}),
      ...(draftChoice?.model && { model: draftChoice.model }),
      text,
    })
    check()
    if (
      result.success &&
      (result.value.workspacePath !== ref.path || result.value.machineId !== ref.endpointId)
    )
      throw Error('远程会话不属于当前项目，请核对发送结果')
    if (target.capability && !result.success) {
      if (result.error.pendingMessageId || result.error.code === 'DELIVERY_UNKNOWN')
        throw new RemoteDeliveryUnknown(result.error.message)
      throw Error(result.error.message)
    }
    id = result.success ? result.value.id : (result.error.createdSessionId ?? null)
    if (id) {
      record(id, result.success ? result.value.turnId : undefined)
      check()
      reveal(id)
      void store.loadWorkspace(ref, true)
    }
    if (!result.success) throw Error(result.error.message)
    return
  }
  await store.loadSession(id)
  check()
  const latest = host.getState()
  if (
    !codexHostTabSession(latest, ref, id) ||
    !latest.views[id] ||
    latest.viewErrors[id] ||
    latest.held[id] ||
    latest.views[id].delivery?.state === 'unknown'
  )
    throw Error('远程会话不可用或有待核对的发送，请检查原会话')
  record(id)
  reveal(id)
  enqueueCodexHostMessage(id, text, [], latest.views[id], undefined, [])
  markSubmitted()
  await store.advance(id)
  check()
}

type Observation = { unknown?: boolean; message: string; done?: boolean; failed?: boolean }
export function observe(
  ref: RemoteWorkspaceRef,
  { marker, session: id, turn }: Receipt,
  detailed = false,
): Observation {
  if (!id) return { message: '等待远程会话回执' }
  if (ref.transport === 'codexhost') {
    const s = host.getState()
    if (s.links[ref.endpointId] !== 'online' || s.viewErrors[id])
      return { unknown: true, message: s.viewErrors[id] || '远程连接中断，等待重连核验' }
    const view = s.views[id]
    if (!view || !codexHostTabSession(s, ref, id)) return { message: '正在核对远程会话' }
    const t = view.turns.find((row) =>
      turn ? row.id === turn : row.items.some((i) => i.kind === 'user' && i.text.includes(marker)),
    )
    if (detailed) {
      if (t?.state === 'unknown') return { unknown: true, message: '投递结果未知，未重发' }
      if (t?.state === 'interrupted')
        return { failed: true, message: t.error || '远端已停止，操作中断' }
      if (t?.state === 'stopping') return { message: '正在停止' }
      if (t?.state === 'waiting-question' || view.interactions.some((i) => i.questions))
        return { message: '等待回答，请查看远程会话' }
      if (t?.state === 'waiting-approval' || view.interactions.length)
        return { message: '审批中，请查看远程会话' }
    }
    if (t?.state === 'completed') return { message: '正在回读核验', done: true }
    if (t?.state === 'interrupted' || t?.state === 'failed')
      return { message: t.error || '远程执行失败或中断', failed: true }
    if (
      view.interactions.length ||
      t?.state === 'waiting-approval' ||
      t?.state === 'waiting-question'
    )
      return { message: '等待审批或回答，请查看远程会话' }
    if (s.held[id] || view.delivery?.state === 'unknown')
      return { unknown: true, message: '指令是否已送达待核对，未重发' }
    return { message: s.outboxes[id]?.pauseReason || (t ? '远程执行中' : '等待远程队列或回执') }
  }
  const s = useCclinkStore.getState()
  const key = remoteAgentComposerKey(ref, id)
  const q = s.remoteMessageQueues[key]
  const session = s.sessions.find((row) => row.id === id && sessionMatchesRemoteWorkspace(row, ref))
  if (s.realtime.state !== 'online' || q?.needsReconcile)
    return { unknown: true, message: '远程连接中断，等待重连核验' }
  const messages = s.messages[key] ?? []
  const index = messages.findIndex((m) => m.type === 'user' && m.content.includes(marker))
  if (
    detailed &&
    index < 0 &&
    !q?.dispatchId &&
    !q?.items.length &&
    s.error &&
    s.remoteAgentDrafts[key]?.includes(marker)
  )
    return { failed: true, message: s.error }
  if (index < 0) return { message: q?.pauseReason || s.error || '等待远程队列或回执' }
  const after = messages.slice(index + 1)
  if (detailed) {
    if (
      after.some(needsApproval) ||
      s.pendingPermissions.some((p) => p.serverId === ref.endpointId && p.sessionId === id)
    )
      return { message: '审批中，请查看远程会话' }
    if (findReplyableRemoteQuestion(after)) return { message: '等待回答，请查看远程会话' }
    if (after.some((m) => m.type === 'agentTool' && m.tool.state === 'denied'))
      return { message: '审批已拒绝', failed: true }
  }
  if (after.some(needsApproval) || findReplyableRemoteQuestion(after))
    return { message: '等待审批或回答，请查看远程会话' }
  if (!session || session.status === 'archived')
    return { message: '原会话暂不可用，请检查远端连接或恢复会话' }
  if (q?.awaitingCompletion || q?.dispatchId || session.status !== 'idle')
    return { message: '远程执行中' }
  if (q?.lastTerminal === 'error' || after.some((m) => m.type === 'system' && m.remoteError))
    return { failed: true, message: '远程执行失败，请查看会话' }
  if (q?.lastTerminal === 'untracked') return { unknown: true, message: '远端执行结果未知，未重发' }
  return { message: '正在回读核验', done: true }
}

export async function waitForRemote(
  ref: RemoteWorkspaceRef,
  item: Receipt,
  check: () => void,
  update: (message: string) => void,
  failed?: (message: string) => void,
  verifyUnknown = false,
) {
  if (!item.session) throw Error('发送回执未知，请核对原会话，未重发')
  const id = item.session
  const reload = async () => {
    if (ref.transport === 'codexhost') await host.getState().loadSession(id, true)
    else {
      const s = useCclinkStore.getState()
      if (!s.sessions.some((row) => row.id === id)) await s.loadSessions(ref)
      check()
      await s.loadMessages(id, ref)
    }
  }
  await reload()
  let lastRead = Date.now()
  while (true) {
    check()

    const state = observe(ref, item, verifyUnknown)
    update(state.message)
    if (state.failed) {
      failed?.(state.message)
      throw Error(state.message)
    }
    if (state.unknown && verifyUnknown) return 'unknown'
    if (state.done) break
    await new Promise((resolve) => setTimeout(resolve, 800))
    check()
    if (Date.now() - lastRead > 8000) {
      await reload()
      lastRead = Date.now()
    }
  }
}
