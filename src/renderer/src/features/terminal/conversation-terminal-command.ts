import { ensureTerminalAvailable, terminalReason } from '../workspace-open/project-tools'
import {
  readRemoteCommandMessage,
  observeRemoteCommandSource,
} from '../cclink-remote/remote-command-source'
import {
  isTerminalFinalStatus,
  terminalCodeBlockSourceKey,
  type TerminalCodeBlockSource,
} from '@shared/terminal'
import { sameWorkspaceIdentity, workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import type { TerminalSessionSnapshot } from '@shared/ipc/terminal'
import type { Command } from '../../stores/command-store'
import { useAgentStore } from '../../stores/agent-store'
import { useTerminalStore } from '../../stores/terminal-store'
import { revealTabScope, useTabStore } from '../../stores/tab-store'
import {
  useWorkspaceStore,
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { activateOrFocusTab, revealTabFromConversation } from '../../utils/activate-or-focus-tab'
import { revealCurrentWorkspaceWorkbench } from '../../stores/app-page-store'
import { cancelScheduledAgentComposerFocus } from '../markdown/markdown-navigation'
import { isSettingsWorkspace } from '../workspace-open/fixed-spaces-store'
import { useToastStore } from '../../components/common/Toast'
import {
  buildTerminalTabDraft,
  buildTerminalTabDraftFromSession,
  buildTerminalRecordTabDraft,
} from '../../utils/terminal-tab'
import type { CommandContext } from '../context-actions/context-target'
import {
  supportsConversationCommands,
  findCommandCodeBlock,
  terminalInteractionPrompt,
} from './conversation-command'

let refreshGeneration = 0
export async function refreshTerminalSessions(): Promise<void> {
  const generation = ++refreshGeneration
  const sessions = await window.cclinkStudio.terminal.listSessions()
  if (generation === refreshGeneration) useTerminalStore.getState().mergeSessions(sessions)
}

export function findCodeBlockSession(
  source: TerminalCodeBlockSource,
  workspaceKey: string | null,
  sessions = useTerminalStore.getState().sessions,
  ref?: WorkspaceRef,
): TerminalSessionSnapshot | undefined {
  const key = terminalCodeBlockSourceKey(source, workspaceKey, ref)
  return sessions.find(
    (session) =>
      session.codeBlockSource &&
      terminalCodeBlockSourceKey(
        session.codeBlockSource,
        workspaceRefKey(session.runtime.workspaceRef),
        session.runtime.workspaceRef,
      ) === key,
  )
}

export function revealConversationTerminal(session: TerminalSessionSnapshot): void {
  if (
    !sameWorkspaceIdentity(
      useWorkspaceStore.getState().activeWorkspaceRef,
      session.runtime.workspaceRef,
    )
  ) {
    useToastStore
      .getState()
      .show('其他工作空间的 Terminal 需要查看，请切回消息所属工作空间', 'info')
    return
  }
  revealCurrentWorkspaceWorkbench(
    isSettingsWorkspace(useWorkspaceStore.getState().activeWorkspaceRef),
  )
  cancelScheduledAgentComposerFocus()
  revealTabFromConversation()
  const tabs = useTabStore.getState()
  const existing = tabs.tabs.find(
    (tab) =>
      tab.terminal?.sessionId === session.sessionId ||
      tab.terminalRecord?.sessionId === session.sessionId,
  )
  revealTabScope(existing)
  if (existing) {
    void activateOrFocusTab(existing.id)
    return
  }
  const draft =
    isTerminalFinalStatus(session.status) || !session.attachable
      ? buildTerminalRecordTabDraft(session)
      : buildTerminalTabDraftFromSession(session)
  tabs.openTab({ ...draft, workspaceRef: session.runtime.workspaceRef })
}

function resolveCodeBlock(context?: CommandContext, pendingApproval = false) {
  const target = context?.target?.kind === 'message' ? context.target : null
  if (!target?.codeBlock) return null
  const remote = target.remoteCommandWorkspace
  const local = remote ? undefined : useAgentStore.getState().conversations[target.conversationId]
  const workspace = useWorkspaceStore.getState()
  if (remote) {
    if (!sameWorkspaceIdentity(remote, workspace.activeWorkspaceRef)) return null
    // Another Terminal opening refreshes the same device. Wait for its receipt
    // before cancelling existing approvals. New launches still require a live PTY.
    if (!(pendingApproval && workspace.remoteStatus === undefined) && terminalReason(workspace))
      return null
  }
  const ref = remote ? workspace.activeWorkspaceRef : local?.runtime.workspaceRef
  if (!ref || workspaceRefKey(ref) !== target.workspaceKey) return null
  if (!remote && (!supportsConversationCommands(local) || ref.kind !== 'local')) return null
  const message = remote
    ? readRemoteCommandMessage(remote, target.conversationId, target.messageId)
    : local?.messages.find((item) => item.id === target.messageId)
  if (!message || message.role !== 'assistant' || message.isStreaming) return null
  const block = message.content[target.codeBlock.contentIndex]
  if (block?.type !== 'text') return null
  const command = findCommandCodeBlock(
    block.text,
    target.codeBlock.line,
    target.codeBlock.inlineIndex,
  )
  if (!command) return null
  const source: TerminalCodeBlockSource = {
    conversationId: target.conversationId,
    messageId: message.id,
    ...target.codeBlock,
  }
  return { source, command, workspaceRef: ref }
}

// 仅用于合并同一用户动作的并发点击；执行事实与跨挂载恢复来自主进程 session。
const pending = new Map<string, Promise<void>>()

async function runCodeBlock(context?: CommandContext): Promise<void> {
  const resolved = resolveCodeBlock(context)
  if (!resolved) throw new Error('命令未完成、会话已变化或设备不可用')
  const target = captureActiveWorkspaceTarget()
  const current = () =>
    isWorkspaceTargetCurrent(target) && sameWorkspaceIdentity(target.ref, resolved.workspaceRef)
  const workspaceKey = workspaceRefKey(resolved.workspaceRef)
  const key = terminalCodeBlockSourceKey(resolved.source, workspaceKey, resolved.workspaceRef)
  const lookup = () =>
    findCodeBlockSession(resolved.source, workspaceKey, undefined, resolved.workspaceRef)
  const existingPromise = pending.get(key)
  if (existingPromise) return existingPromise
  const task = (async () => {
    await refreshTerminalSessions()
    if (!current()) throw Error('项目已切换，请重新确认命令')
    let session = lookup()
    if (session && session.status !== 'idle') {
      revealConversationTerminal(session)
      return
    }
    if (resolved.workspaceRef.kind === 'remote') {
      await ensureTerminalAvailable()
      if (!current() || resolveCodeBlock(context)?.command !== resolved.command)
        throw Error('远程会话或设备已变化，请重新确认命令')
    }
    if (!session) {
      const draft = buildTerminalTabDraft(resolved.workspaceRef)
      const created = await window.cclinkStudio.terminal.recordLifecycleEvent({
        terminalSessionId: draft.terminal.sessionId!,
        kind: 'created',
        runtime: draft.terminal.runtime,
        permissionPolicy: draft.terminal.permissionPolicy,
        closePolicy: 'keep-running',
        workspaceKey: workspaceRefKey(resolved.workspaceRef),
        codeBlockSource: resolved.source,
        message: '用户从 Agent 消息启动命令',
      })
      await refreshTerminalSessions()
      if (!created.success) throw new Error(created.error ?? 'Terminal 创建失败')
      session = lookup()
    }
    if (!current()) throw Error('项目已切换，请重新确认命令')
    if (!session) throw new Error('Terminal session 未登记，未执行命令')
    const canSubmit = (pendingApproval = false) =>
      current() && resolveCodeBlock(context, pendingApproval)?.command === resolved.command
    if (!canSubmit()) throw Error('消息已变化，请重新确认命令')
    const sessionId = session.sessionId
    // Approval may arrive after the source message disappears or the workspace switches.
    const rejectStale = () => {
      const store = useTerminalStore.getState()
      const request = store.pendingConfirmations.find(
        (item) => item.terminalSessionId === sessionId,
      )
      if (!request || canSubmit(true)) return
      store.removePendingConfirmation(request.id)
      void window.cclinkStudio.terminal
        .resolveCommandConfirmation(request.id, false)
        .catch(() => {})
    }
    const unsubscribe = [
      useWorkspaceStore.subscribe(rejectStale),
      resolved.workspaceRef.kind === 'remote'
        ? observeRemoteCommandSource(resolved.workspaceRef, rejectStale)
        : useAgentStore.subscribe((state, previous) => {
            if (
              state.conversations[resolved.source.conversationId] !==
              previous.conversations[resolved.source.conversationId]
            )
              rejectStale()
          }),
      useTerminalStore.subscribe((state, previous) => {
        if (state.pendingConfirmations !== previous.pendingConfirmations) rejectStale()
      }),
    ]
    const result = await window.cclinkStudio.terminal
      .submitCommand({
        terminalSessionId: session.sessionId,
        command: resolved.command,
        actor: 'user',
        workspaceKey: workspaceRefKey(resolved.workspaceRef),
        permissionPolicy: {
          mode: 'ask-risky-command',
          requireConfirmationFor: ['write', 'network', 'destructive', 'privileged', 'unknown'],
        },
      })
      .finally(() => {
        unsubscribe.forEach((off) => off())
        // 超时、窗口重建或服务拒绝同样结束此确认，不能留下永远禁用的按钮。
        const store = useTerminalStore.getState()
        store.pendingConfirmations
          .filter((request) => request.terminalSessionId === sessionId)
          .forEach((request) => store.removePendingConfirmation(request.id))
      })
    await refreshTerminalSessions()
    if (!current()) return
    const latest = lookup() ?? session
    if (!result.success) throw new Error(result.error)
    if (result.execution !== 'started') {
      revealConversationTerminal(latest)
      throw new Error(latest.errorMessage ?? 'Terminal 启动失败，命令未执行')
    }
    revealConversationTerminal(latest)
  })()
  pending.set(key, task)
  try {
    await task
  } finally {
    pending.delete(key)
  }
}

export function createConversationTerminalCommands(): Command[] {
  return [
    {
      id: 'terminal.runConversationCodeBlock',
      label: '在 Terminal 运行代码块',
      category: 'Terminal',
      contextOnly: true,
      risk: 'external-side-effect',
      enabled: (context) => Boolean(resolveCodeBlock(context)),
      action: runCodeBlock,
    },
  ]
}

export function createConversationTerminalAttentionObserver(): (
  sessionId: string,
  data: string,
) => void {
  const tails = new Map<string, { text: string; prompt: string | null }>()
  return (sessionId, data) => {
    const session = useTerminalStore
      .getState()
      .sessions.find((item) => item.sessionId === sessionId)
    if (!session?.codeBlockSource) return
    const previous = tails.get(sessionId)
    const text = ((previous?.text ?? '') + data).slice(-2048)
    const prompt = terminalInteractionPrompt(text)
    tails.set(sessionId, { text, prompt })
    if (tails.size > 300) tails.delete(tails.keys().next().value!)
    if (prompt && prompt !== previous?.prompt) {
      revealConversationTerminal(session)
      useToastStore.getState().show('Terminal 出现交互提示，请在终端中接管', 'info')
    }
  }
}
