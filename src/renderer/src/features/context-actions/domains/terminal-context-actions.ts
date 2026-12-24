import { macShortcut } from '@shared/keybindings'
import { remoteAgentComposerKey } from '@shared/cclink-runtime'
import { MAX_CODEXHOST_MESSAGE_LENGTH } from '@shared/codexhost-session'
import {
  sameWorkspaceIdentity,
  workspaceRefKey,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { isTerminalFinalStatus } from '@shared/terminal'
import type { Command } from '../../../stores/command-store'
import { useAgentStore } from '../../../stores/agent-store'
import { selectRemoteComposerSession, useCclinkStore } from '../../../stores/cclink-store'
import { useTabStore } from '../../../stores/tab-store'
import { useUIStore } from '../../../stores/ui-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { useToastStore } from '../../../components/common/Toast'
import {
  codexHostDraftKey,
  codexHostWorkspaceEntry,
  useCodexHostSessionStore,
} from '../../codexhost-workspace/codexhost-session-store'
import { focusAgentComposer } from '../../markdown/markdown-navigation'
import { editPastedTextBody } from '../../agent-conversations/pasted-text'
import { recordTerminalLifecycleEvent } from '../../../utils/terminal-lifecycle'
import { createTerminalId } from '../../../utils/terminal-tab'
import { terminalInputBlockReason } from '../../../utils/terminal-access'
import { newTerminal } from '../../../bootstrap/commands/terminal-navigation'
import type { CommandContext } from '../context-target'
import { getTerminalContextSurface, TERMINAL_SELECTION_LIMIT } from '../terminal-context-surface'
import type { MenuContribution } from '../menu-contribution-registry'

function terminalTarget(context?: CommandContext) {
  return context?.target?.kind === 'terminal' ? context.target : null
}

function targetTerminal(context?: CommandContext) {
  const target = terminalTarget(context)
  return useTabStore
    .getState()
    .tabs.find((tab) => tab.id === target?.tabId && tab.terminal?.sessionId === target.sessionId)
    ?.terminal
}

const REMOTE_AGENT_MESSAGE_MAX_BYTES = 8 * 1024

function remoteAgentSizeError(message: string): string | undefined {
  return new TextEncoder().encode(message).byteLength > REMOTE_AGENT_MESSAGE_MAX_BYTES
    ? '选区加上当前输入超过远程消息 8 KiB 限制，请缩小 Terminal 选区'
    : undefined
}

function codexHostSizeError(message: string): string | undefined {
  return message.length > MAX_CODEXHOST_MESSAGE_LENGTH
    ? `选区加上当前输入超过 ${MAX_CODEXHOST_MESSAGE_LENGTH} 个字符，请缩小 Terminal 选区`
    : undefined
}

/** Append to the draft the side panel shows for this workspace, a new session included. */
function appendToRemoteComposer(ref: RemoteWorkspaceRef, selectionText: string): void {
  if (ref.transport === 'codexhost') {
    const state = useCodexHostSessionStore.getState()
    const entry = codexHostWorkspaceEntry(state, ref)
    if (!entry) throw new Error('远程会话仍在读取，请稍后再添加')
    const id = entry.selectedSessionId
    if (id && state.views[id]?.removed) throw new Error('当前远程会话已删除，请先选择其他会话')
    state.updateDraft(codexHostDraftKey(ref, id), (draft) => ({
      ...draft,
      text: appendRemoteTerminalSelectionDraft(draft.text, selectionText, codexHostSizeError),
    }))
    return
  }
  const state = useCclinkStore.getState()
  const session = selectRemoteComposerSession(state, ref)
  const key = remoteAgentComposerKey(ref, session?.id ?? null)
  state.setRemoteAgentDraft(
    key,
    appendRemoteTerminalSelectionDraft(state.remoteAgentDrafts[key] ?? '', selectionText),
  )
}

export function appendRemoteTerminalSelectionDraft(
  currentDraft: string,
  selectionText: string,
  sizeError: (message: string) => string | undefined = remoteAgentSizeError,
): string {
  if (!selectionText.trim()) throw new Error('Terminal 选区为空')
  const normalizedSelection = selectionText.replace(/\r\n/gu, '\n').replace(/\n+$/u, '')
  const terminalContext = [
    '以下是我从当前远程 Terminal 选中的只读输出，请把它作为上下文分析：',
    '<terminal_output>',
    normalizedSelection,
    '</terminal_output>',
  ].join('\n')
  const nextDraft = editPastedTextBody(currentDraft, (body) => {
    const normalizedDraft = body.trimEnd()
    return normalizedDraft ? `${normalizedDraft}\n\n${terminalContext}` : terminalContext
  })
  const error = sizeError(nextDraft.trim())
  if (error) throw new Error(error)
  return nextDraft
}

function resolveTerminal(context?: CommandContext) {
  const target = terminalTarget(context)
  if (!target) throw new Error('Terminal 目标已失效')
  const tabState = useTabStore.getState()
  const tab = tabState.tabs.find((item) => item.id === target.tabId)
  if (
    tabState.activeTabId !== target.tabId ||
    tab?.type !== 'terminal' ||
    tab.terminal?.sessionId !== target.sessionId ||
    workspaceRefKey(tab.terminal.runtime.workspaceRef) !== target.workspaceKey
  ) {
    throw new Error('Terminal session 已切换')
  }
  const surface = getTerminalContextSurface(target.sessionId)
  return { target, tab, surface }
}

async function confirmTerminalAction(title: string, message: string): Promise<boolean> {
  const { response } = await window.cclinkStudio.dialog.showMessageBox({
    type: 'warning',
    title,
    message,
    detail: '该操作会结束当前 Terminal 进程，已产生的输出仍保留在审计记录中。',
    buttons: ['取消', '继续'],
    defaultId: 0,
    cancelId: 0,
  })
  return response === 1
}

async function terminateTerminal(context?: CommandContext): Promise<void> {
  const initial = resolveTerminal(context)
  if (!(await confirmTerminalAction('终止 Terminal', '确认终止当前 Terminal 进程？'))) return
  const { tab } = resolveTerminal(context)
  // Without input control the Host only detaches this view; never report that as terminated.
  const blocked = terminalInputBlockReason(tab.terminal)
  if (blocked) throw new Error(blocked)
  const result = await window.cclinkStudio.terminal.terminatePty(initial.target.sessionId)
  if (!result.success) throw new Error(result.error ?? 'Terminal 终止失败')
  await recordTerminalLifecycleEvent(tab.terminal, 'terminated', '由上下文菜单终止')
  useTabStore.getState().updateTabTerminal(tab.id, {
    ...tab.terminal!,
    status: 'exited',
    processId: undefined,
  })
}

async function restartTerminal(context?: CommandContext): Promise<void> {
  const initial = resolveTerminal(context)
  if (
    !isTerminalFinalStatus(initial.tab.terminal!.status) &&
    !(await confirmTerminalAction('重启 Terminal', '确认结束当前进程并启动新 Terminal？'))
  ) {
    return
  }
  const { tab } = resolveTerminal(context)
  const shouldTerminate = !isTerminalFinalStatus(tab.terminal!.status)
  const source = context?.source === 'toolbar' ? '工具栏' : '上下文菜单'
  if (shouldTerminate) {
    const blocked = terminalInputBlockReason(tab.terminal)
    if (blocked) throw new Error(blocked)
    const result = await window.cclinkStudio.terminal.terminatePty(initial.target.sessionId)
    if (!result.success) throw new Error(result.error ?? 'Terminal 重启前终止失败')
  }
  if (tab.terminal!.runtime.transport === 'codexhost') {
    // The ended tab stays as history; the replacement goes through the normal target check.
    if (shouldTerminate) {
      useTabStore
        .getState()
        .updateTabTerminal(tab.id, { ...tab.terminal!, status: 'exited', processId: undefined })
      await recordTerminalLifecycleEvent(tab.terminal, 'terminated', `由${source}重启`)
    }
    await newTerminal(tab.terminal!.runtime)
    return
  }
  const nextTerminal = {
    ...tab.terminal!,
    sessionId: createTerminalId('terminal-session'),
    auditLogId: createTerminalId('terminal-audit'),
    status: 'idle' as const,
    processId: undefined,
  }
  useTabStore.getState().updateTabTerminal(tab.id, nextTerminal)
  if (shouldTerminate) {
    await recordTerminalLifecycleEvent(tab.terminal, 'terminated', `由${source}重启`)
  }
  await recordTerminalLifecycleEvent(nextTerminal, 'created', `由${source}重新启动`)
}

function mountTerminalSelection(context?: CommandContext): void {
  const { target, tab, surface } = resolveTerminal(context)
  const selectionText = surface?.getSelectionText() ?? ''
  if (selectionText.length > TERMINAL_SELECTION_LIMIT) {
    throw new Error(`Terminal 选区最多 ${TERMINAL_SELECTION_LIMIT} 个字符，请缩小选区`)
  }
  if (!selectionText || selectionText !== target.selectionText) {
    throw new Error('Terminal 选区已变化')
  }
  if (tab.terminal!.runtime.workspaceRef.kind === 'remote') {
    const activeWorkspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
    if (
      !target.workspaceKey ||
      activeWorkspaceRef.kind !== 'remote' ||
      !sameWorkspaceIdentity(activeWorkspaceRef, tab.terminal!.runtime.workspaceRef)
    ) {
      throw new Error('当前远程 Agent 已切换到其他项目')
    }
    appendToRemoteComposer(activeWorkspaceRef, selectionText)
    useUIStore.getState().setAgentPanelMode('right', 'user')
    useToastStore.getState().show('已将 Terminal 选区加入远程 Agent 输入', 'success')
    requestAnimationFrame(focusAgentComposer)
    return
  }
  const agentStore = useAgentStore.getState()
  const conversation = agentStore.conversations[agentStore.activeConversationId]
  const conversationWorkspaceKey = conversation?.runtime.workspaceRef
    ? workspaceRefKey(conversation.runtime.workspaceRef)
    : null
  if (!conversation || conversationWorkspaceKey !== target.workspaceKey) {
    throw new Error('当前 Agent 会话属于其他项目')
  }
  agentStore.addMountedResource(
    {
      id: `terminal-selection:${target.sessionId}:${Date.now()}`,
      kind: 'terminal',
      label: 'Terminal 选区',
      detail: `Terminal ${target.sessionId.slice(0, 24)} 的选中文本`,
      ref: {
        type: 'terminal',
        tabId: target.tabId,
        workspaceKey: target.workspaceKey,
        selectedText: selectionText,
      },
    },
    agentStore.activeConversationId,
  )
  useUIStore.getState().setAgentPanelMode('right', 'user')
  useToastStore.getState().show('已将 Terminal 选区挂到 Agent，未执行任何命令', 'success')
  requestAnimationFrame(focusAgentComposer)
}

export function createTerminalContextCommands(): Command[] {
  return [
    {
      id: 'terminal.copySelection',
      label: '复制',
      contextOnly: true,
      category: 'Terminal',
      enabled: (context) => Boolean(terminalTarget(context)?.selectionText),
      action: (context) => {
        const { target, surface } = resolveTerminal(context)
        if (!surface || surface.getSelectionText() !== target.selectionText) {
          throw new Error('Terminal 选区已变化')
        }
        return surface.copy()
      },
    },
    {
      id: 'terminal.paste',
      label: '粘贴',
      contextOnly: true,
      category: 'Terminal',
      risk: 'local-write',
      enabled: (context) => {
        const target = terminalTarget(context)
        const blocked = terminalInputBlockReason(targetTerminal(context))
        if (blocked) return { enabled: false, reason: blocked }
        return Boolean(target && getTerminalContextSurface(target.sessionId))
      },
      action: (context) => {
        const surface = resolveTerminal(context).surface
        if (!surface) throw new Error('Terminal 操作面已销毁')
        return surface.paste()
      },
    },
    {
      id: 'terminal.clear',
      label: '清屏',
      contextOnly: true,
      category: 'Terminal',
      risk: 'local-write',
      action: (context) => {
        const surface = resolveTerminal(context).surface
        if (!surface) throw new Error('Terminal 操作面已销毁')
        surface.clear()
      },
    },
    {
      id: 'terminal.sendSelectionToAgent',
      label: '添加到会话',
      contextOnly: true,
      category: 'Terminal',
      ...macShortcut('terminal', { code: 'KeyL', modifiers: ['primary'] }),
      enabled: (context) => {
        return terminalTarget(context)?.selectionText.trim()
          ? true
          : { enabled: false, reason: '先在 Terminal 里选中要添加到会话的内容' }
      },
      action: mountTerminalSelection,
    },
    {
      id: 'terminal.restart',
      label: '重启 Terminal…',
      contextOnly: true,
      category: 'Terminal',
      risk: 'destructive',
      enabled: (context) => {
        const status = terminalTarget(context)?.status
        const terminal = targetTerminal(context)
        const blocked =
          terminal && !isTerminalFinalStatus(terminal.status) && terminalInputBlockReason(terminal)
        if (blocked) return { enabled: false, reason: blocked }
        return {
          enabled: Boolean(status && !['idle', 'starting'].includes(status)),
          reason: 'Terminal 正在启动',
        }
      },
      action: restartTerminal,
    },
    {
      id: 'terminal.terminate',
      label: '终止 Terminal…',
      contextOnly: true,
      category: 'Terminal',
      risk: 'destructive',
      enabled: (context) => {
        const status = terminalTarget(context)?.status
        const blocked = terminalInputBlockReason(targetTerminal(context))
        if (blocked) return { enabled: false, reason: blocked }
        return {
          enabled: Boolean(status && ['starting', 'running', 'blocked'].includes(status)),
          reason: 'Terminal 当前没有运行中的进程',
        }
      },
      action: terminateTerminal,
    },
  ]
}

export const terminalMenuContributions: MenuContribution[] = [
  {
    id: 'terminal.copy',
    targetKinds: ['terminal'],
    group: '20-edit',
    order: 10,
    commandId: 'terminal.copySelection',
  },
  {
    id: 'terminal.paste',
    targetKinds: ['terminal'],
    group: '20-edit',
    order: 20,
    commandId: 'terminal.paste',
  },
  {
    id: 'terminal.find',
    targetKinds: ['terminal'],
    group: '30-view',
    order: 10,
    commandId: 'workbench.find',
  },
  {
    id: 'terminal.clear',
    targetKinds: ['terminal'],
    group: '30-view',
    order: 20,
    commandId: 'terminal.clear',
  },
  {
    id: 'terminal.send-selection',
    targetKinds: ['terminal'],
    group: '40-send',
    order: 10,
    commandId: 'terminal.sendSelectionToAgent',
  },
  {
    id: 'terminal.restart',
    targetKinds: ['terminal'],
    group: '80-manage',
    order: 10,
    commandId: 'terminal.restart',
  },
  {
    id: 'terminal.terminate',
    targetKinds: ['terminal'],
    group: '99-danger',
    order: 10,
    commandId: 'terminal.terminate',
  },
]
