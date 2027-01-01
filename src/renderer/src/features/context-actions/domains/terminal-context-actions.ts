import { insertCurrentReference } from '../../agent-composer/current-reference'
import { macShortcut } from '@shared/keybindings'
import { sameWorkspaceIdentity, workspaceRefKey } from '@shared/workspace-ref'
import type { AgentMountedResource } from '../../../types'
import {
  isTerminalFinalStatus,
  sameTerminalRuntime,
  TERMINAL_SELECTION_LIMIT,
} from '@shared/terminal'
import type { Command } from '../../../stores/command-store'

import { useTabStore } from '../../../stores/tab-store'
import { useUIStore } from '../../../stores/ui-store'
import { useToastStore } from '../../../components/common/Toast'

import { recordTerminalLifecycleEvent } from '../../../utils/terminal-lifecycle'
import type { TerminalSessionSnapshot, TerminalSessionSummary } from '@shared/ipc/terminal'
import type { TerminalTabRef } from '@shared/terminal'
import { ensureTerminalAvailable } from '../../workspace-open/project-tools'
import {
  useWorkspaceStore,
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../../stores/workspace-store'
import { buildTerminalTabDraft, createTerminalId } from '../../../utils/terminal-tab'
import { terminalInputBlockReason } from '../../../utils/terminal-access'
import { newTerminal } from '../../../bootstrap/commands/terminal-navigation'
import type { CommandContext } from '../context-target'
import { getTerminalContextSurface } from '../terminal-context-surface'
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
  await resumeTerminal(tab.terminal!, {
    auto: false,
    tabId: tab.id,
    origin: context?.source === 'toolbar' ? '工具栏' : '上下文菜单',
  })
}

type ResumeSource = TerminalTabRef | TerminalSessionSnapshot | TerminalSessionSummary
const attempted = new Set<string>()
const resuming = new Set<string>()

export function canAutoResume(source: ResumeSource) {
  const { runtime } = source
  return (
    'endedByApp' in source &&
    source.endedByApp === true &&
    isTerminalFinalStatus(source.status) &&
    runtime.workspaceRef.kind === 'local' &&
    runtime.location === 'local' &&
    runtime.transport === 'local' &&
    runtime.backend === 'local-shell' &&
    !runtime.hostId &&
    !('codeBlockSource' in source && source.codeBlockSource) &&
    !('fromCodeBlock' in source && source.fromCodeBlock)
  )
}

// terminatePty acknowledges only after registry removal and the persisted final transition.
async function terminateForRestart(id: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      window.cclinkStudio.terminal.terminatePty(id),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 2000)
      }),
    ])
    if (result && !result.success) throw Error(result.error ?? 'Terminal 重启前终止失败')
    return result !== null
  } finally {
    clearTimeout(timer)
  }
}

export async function resumeTerminal(
  source: ResumeSource,
  {
    auto,
    tabId,
    recordTabId,
    origin = auto ? '应用恢复' : '终端历史',
  }: { auto: boolean; tabId?: string; recordTabId?: string; origin?: string },
) {
  const { sessionId: id, runtime } = source
  if (!id || resuming.has(id)) return
  const currentTab = () => useTabStore.getState().getActiveTab()
  const matches = () =>
    !tabId || (currentTab()?.id === tabId && currentTab()?.terminal?.sessionId === id)
  if (!matches()) return
  if (auto) {
    const terminal = currentTab()?.terminal
    if (
      !tabId ||
      attempted.has(id) ||
      !canAutoResume(source) ||
      !terminal ||
      !isTerminalFinalStatus(terminal.status) ||
      !sameTerminalRuntime(terminal.runtime, runtime) ||
      terminal.codeBlockSource
    )
      return
    attempted.add(id)
  }
  resuming.add(id)
  try {
    const workspace = captureActiveWorkspaceTarget()
    if (!sameWorkspaceIdentity(workspace.ref, runtime.workspaceRef))
      throw Error('终端与工作空间不匹配')
    const codexHost = runtime.transport === 'codexhost'
    if (!codexHost && runtime.location === 'remote') await ensureTerminalAvailable()
    const current = () =>
      isWorkspaceTargetCurrent(workspace) &&
      matches() &&
      (!recordTabId || currentTab()?.id === recordTabId)
    if (!current()) return
    let withHistory = true
    if (!isTerminalFinalStatus(source.status)) {
      const terminal = currentTab()?.terminal
      if (!tabId || terminal?.sessionId !== id) throw Error('终端仍在运行')
      const blocked = terminalInputBlockReason(terminal)
      if (blocked) throw Error(blocked)
      withHistory = await terminateForRestart(id)
      if (!current()) return
      if (withHistory) {
        useTabStore
          .getState()
          .updateTabTerminal(tabId, { ...terminal, status: 'exited', processId: undefined })
        // terminatePty already removed the registry entry. A slow audit write must not stall replacement.
        void recordTerminalLifecycleEvent(terminal, 'terminated', `由${origin}重启`)
      }
    }
    if (!current()) return
    if (codexHost) {
      await newTerminal(runtime)
    } else {
      // Build from scratch: never inherit a code-block binding, process, audit id or command.
      const draft = buildTerminalTabDraft(runtime.workspaceRef)
      const next = draft.terminal
      next.runtime = runtime
      if (withHistory) next.resumedFromSessionId = id
      if (tabId) {
        const previous = currentTab()!.terminal!
        next.permissionPolicy = previous.permissionPolicy
        next.closePolicy = previous.closePolicy
        useTabStore.getState().updateTabTerminal(tabId, next)
      } else useTabStore.getState().openTab(draft)
      if (currentTab()?.terminal?.sessionId !== next.sessionId)
        throw Error('终端未打开，项目或标签已切换')
      await recordTerminalLifecycleEvent(next, 'created', `由${origin}重新启动`)
    }
    if (recordTabId && isWorkspaceTargetCurrent(workspace))
      useTabStore.getState().closeTab(recordTabId)
  } finally {
    resuming.delete(id)
  }
}

export function mountTerminalSelection(context?: CommandContext): void {
  const { target, tab, surface } = resolveTerminal(context)
  const selectionText = surface?.getSelectionText() ?? ''
  if (selectionText.length > TERMINAL_SELECTION_LIMIT) {
    throw new Error(`Terminal 选区最多 ${TERMINAL_SELECTION_LIMIT} 个字符，请缩小选区`)
  }
  if (!selectionText || selectionText !== target.selectionText) {
    throw new Error('Terminal 选区已变化')
  }
  if (!selectionText.trim()) throw new Error('Terminal 选区为空')
  const resource: AgentMountedResource = {
    id: createTerminalId('terminal-selection:' + target.sessionId),
    kind: 'terminal',
    label: 'Terminal 选区',
    detail: `Terminal ${target.sessionId.slice(0, 24)} 的选中文本`,
    ref: {
      type: 'terminal',
      tabId: target.tabId,
      sourceId: target.sessionId,
      workspaceKey: target.workspaceKey,
      selectedText: selectionText,
    },
  }
  const ref = tab.terminal!.runtime.workspaceRef
  if (!sameWorkspaceIdentity(useWorkspaceStore.getState().activeWorkspaceRef, ref))
    throw new Error(
      ref.kind === 'remote' ? '当前远程 Agent 已切换到其他项目' : '当前会话属于其他项目',
    )
  if (!insertCurrentReference(resource)) return
  useUIStore.getState().setAgentPanelMode('right', 'user')
  useToastStore.getState().show('已将 Terminal 选区插入输入框，未执行任何命令', 'success')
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
      label: '发送到会话',
      contextOnly: true,
      category: 'Terminal',
      // Keep explicit legacy overrides. The shared selection command owns the default.
      ...macShortcut('terminal'),
      enabled: (context) => {
        return terminalTarget(context)?.selectionText.trim()
          ? true
          : { enabled: false, reason: '先在 Terminal 里选中要发送到会话的内容' }
      },
      action: mountTerminalSelection,
    },
    {
      id: 'terminal.restart',
      label: '重新启动',
      contextLabel: (context) => {
        const terminal = targetTerminal(context)
        return terminal && isTerminalFinalStatus(terminal.status)
          ? terminal.runtime.transport === 'codexhost'
            ? '另开终端'
            : '继续'
          : '重新启动'
      },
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
    hint: '仅本条消息',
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
