import { isCurrentProjectFile } from '@shared/local-open'
import { workspaceRefKey } from '@shared/workspace-ref'
import type { Command } from '../../../stores/command-store'
import { useCommandStore } from '../../../stores/command-store'
import { useAgentStore } from '../../../stores/agent-store'
import { useBrowserStore } from '../../../stores/browser-store'
import { inTabScope, useTabStore } from '../../../stores/tab-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../../stores/workspace-store'
import { useToastStore } from '../../../components/common/Toast'
import type { Tab } from '../../../types'
import { getBrowserDisplayTitle } from '../../../components/sidebar/browser-sidebar-view-model'
import { mountTerminal } from '../../agent-conversations/mount-terminal'
import { remoteTerminalActions } from '../../agent-conversations/remote-terminal-mounts'
import {
  hostTabMounts,
  hostTerminalWorkspace,
  sideTerminalTarget,
  hostTerminalTarget,
} from '../../codexhost-workspace/codexhost-terminal-target'
import {
  useCodexHostSessionStore,
  codexHostWorkspaceEntry,
  codexHostDraftKey,
  codexHostTabSession,
} from '../../codexhost-workspace/codexhost-session-store'
import { mountFileResource } from '../../agent-conversations/mount-file'
import { toMountedResource } from '../../agent-conversations/payload'
import { tabMounts, type TabMount } from '../../agent-conversations/tab-mounts'
import { buildQuickThreadList, tabResourceCandidate } from '../../agent-conversations/view-model'
import { revealAgentChatAndFocus } from '../../agent-conversations/project-conversations'
import { StaleContextTargetError, type CommandContext } from '../context-target'
import type { MenuChoice, MenuContribution } from '../menu-contribution-registry'

const NEW_CONVERSATION = 'new'
export const REMOTE_REASON = '远程会话暂不支持挂载本地标签'

function targetTab(context?: CommandContext): Tab | null {
  const target = context?.target
  if (target?.kind !== 'tab') return null
  const { tabs, tabScope } = useTabStore.getState()
  return tabs.find((tab) => tab.id === target.tabId && inTabScope(tab, tabScope)) ?? null
}

const canMount = (context?: CommandContext): boolean => {
  const tab = targetTab(context)
  return Boolean(tab && tabResourceCandidate(tab, useTabStore.getState().tabScope))
}

const activeWorkspace = () => useWorkspaceStore.getState().activeWorkspaceRef
const isRemote = (): boolean => activeWorkspace().kind === 'remote'

function projectThreads() {
  const { conversations, conversationOrder, activeConversationId } = useAgentStore.getState()
  return buildQuickThreadList({
    conversations,
    conversationOrder,
    activeConversationId,
    activeWorkspaceRef: activeWorkspace(),
    expanded: true,
  })
}

function localTabReason(tab: Tab | null) {
  if (isRemote()) return REMOTE_REASON
  if (
    tab?.type === 'app-development' &&
    (tab.workspaceRef?.kind !== 'local' ||
      tab.workspaceRef.path !== workspaceRefKey(activeWorkspace()))
  )
    return '这个标签属于其他项目'
}

export function currentConversationReason(tab: Tab | null = null): string | undefined {
  const ref = hostTerminalWorkspace(tab, activeWorkspace())
  if (ref) return sideTerminalTarget(ref).unavailable
  const reason = localTabReason(tab)
  if (reason) return reason
  const { conversations, activeConversationId } = useAgentStore.getState()
  const conversation = conversations[activeConversationId]
  if (!conversation || conversation.archivedAt) return '请先打开会话'
  if (conversation.runtime.location !== 'local') return REMOTE_REASON
  const workspace = conversation.runtime.workspaceRef
  return (workspace ? workspaceRefKey(workspace) : null) === workspaceRefKey(activeWorkspace())
    ? undefined
    : '当前会话属于其他项目'
}

function mountsOf(context?: CommandContext): TabMount[] {
  const tab = targetTab(context)
  const ref = hostTerminalWorkspace(tab, activeWorkspace())
  if (tab && ref) return hostTabMounts(useCodexHostSessionStore.getState(), tab, ref)
  const { conversations, activeConversationId } = useAgentStore.getState()
  return tab
    ? tabMounts(
        tab,
        conversations,
        activeWorkspace(),
        conversations[activeConversationId]?.hubSource,
      )
    : []
}

async function sendTab(tab: Tab, conversationId: string): Promise<void> {
  const candidate = tabResourceCandidate(tab, useTabStore.getState().tabScope)
  if (!candidate) throw new Error('这个标签不能发送到会话')
  const ref = hostTerminalWorkspace(tab, activeWorkspace())
  if (ref) {
    const target = sideTerminalTarget(ref)
    const actions = remoteTerminalActions(target)
    const item = actions.candidate(tab)
    if (!item || target.scopeKey !== conversationId || target.unavailable)
      throw new StaleContextTargetError(target.unavailable ?? '项目或会话已切换，标签没有发送')
    if (await actions.pick(item))
      useToastStore.getState().show('终端已挂到会话，发送消息时附带近期输出', 'success')
    return
  }
  const resource =
    candidate.kind === 'terminal'
      ? await mountTerminal(candidate, conversationId)
      : toMountedResource(candidate)
  if (!resource) return
  if (tab.type === 'browser') {
    resource.label = getBrowserDisplayTitle(
      tab.title,
      useBrowserStore.getState().tabs[tab.id]?.title,
    )
  }
  await mountConversationResource(resource, conversationId)
}

async function mountConversationResource(
  resource: Parameters<typeof mountFileResource>[0],
  conversationId: string,
) {
  const workspace = activeWorkspace()
  const note = await mountFileResource(
    resource,
    conversationId,
    workspace.kind === 'local' ? workspace.path : null,
  )
  const title = useAgentStore.getState().conversations[conversationId]?.title || '新会话'
  useToastStore
    .getState()
    .show(`已挂到会话「${title}」，发送消息时使用${note ? `；${note}` : ''}`, 'success')
}

export async function attachLocalEntry(path: string, dropConversationId?: string) {
  const result = await attachLocalFiles([path], dropConversationId)
  if (result.errors.length) throw Error(result.errors.join('、'))
}

/** Attachment gestures are scoped to one draft. Explicit resource commands stay pinned. */
export async function attachLocalFiles(
  paths: string[],
  conversationId?: string,
  imageNames: string[] = [],
  current = () => true,
) {
  const workspace = activeWorkspace()
  const id = conversationId ?? useAgentStore.getState().activeConversationId
  const validate = () => {
    const conversation = useAgentStore.getState().conversations[id]
    if (workspace.kind === 'remote' || conversation?.runtime.location !== 'local')
      throw Error(REMOTE_REASON)
    if (
      !current() ||
      activeWorkspace() !== workspace ||
      conversation.archivedAt ||
      workspaceRefKey(conversation.runtime.workspaceRef ?? { kind: 'global' }) !==
        workspaceRefKey(workspace)
    )
      throw Error('会话已切换，未附加文件')
    return conversation
  }
  validate()
  const errors: string[] = []
  const files = new Map<string, number>()
  const outside: string[] = []
  for (const path of paths) {
    validate()
    try {
      const info = await window.cclinkStudio.fs.resolveLocalFile(path, 'attachment')
      if (info.path.length > 1024) throw Error('路径太长，请缩短文件路径')
      if (files.has(info.path)) continue
      const inside =
        workspace.kind === 'local' &&
        isCurrentProjectFile(info.path, workspace.path, info.workspacePath)
      if (!inside) {
        if (!conversationId) throw Error('只能添加当前项目内的文件')
        outside.push(info.path)
      }
      files.set(info.path, info.size)
    } catch (error) {
      errors.push(path.split('/').at(-1) + '：' + (error as Error).message)
    }
  }
  const mounted = (path: string) =>
    validate().mountedResources.some((r) => r.kind === 'file' && r.ref.path === path)
  const confirm = outside.filter((path) => !mounted(path))
  if (confirm.length) {
    const answer = await window.cclinkStudio.dialog.showMessageBox({
      type: 'question',
      title: '附加本机文件',
      message: '将项目外文件引用附加到本条消息？',
      detail: [
        '仅引用原件，不复制到项目。',
        ...confirm,
        imageNames.length ? '同批图片附件：' + imageNames.join('、') : '',
        ...errors,
      ]
        .filter(Boolean)
        .join('\n'),
      buttons: ['附加', '取消'],
      defaultId: 1,
      cancelId: 1,
    })
    if (answer.response !== 0) return { cancelled: true, errors: [] }
  }
  validate()
  for (const [path, size] of files) {
    const label = path.split('/').at(-1)!
    if (conversationId && mounted(path)) {
      errors.push(label + ' 已在当前草稿中')
      continue
    }
    const resource = {
      id: path.length > 500 ? 'file:' + crypto.randomUUID() : 'file:' + path,
      kind: 'file' as const,
      label,
      detail: path,
      ref: { type: 'file' as const, path },
    }
    if (conversationId)
      await mountFileResource(
        { ...resource, messageOnly: true, detail: path + ' · ' + size + ' B' },
        id,
        workspace.kind === 'local' ? workspace.path : null,
      )
    else {
      revealAgentChatAndFocus()
      await mountConversationResource(resource, id)
    }
  }
  return { cancelled: false, errors }
}

function requireTab(context?: CommandContext): Tab {
  const tab = targetTab(context)
  if (!tab) throw new StaleContextTargetError('标签页已不存在')
  if (!tabResourceCandidate(tab, useTabStore.getState().tabScope))
    throw new StaleContextTargetError('这个标签不能发送到会话')
  return tab
}

export function createTabConversationCommands(): Command[] {
  return [
    {
      id: 'workbench.sendTabToConversation',
      label: '发送到当前会话',
      contextOnly: true,
      category: 'Tab',
      visible: canMount,
      enabled: (context) => {
        const reason = currentConversationReason(targetTab(context))
        return { enabled: !reason, reason }
      },
      action: async (context) => {
        const tab = requireTab(context)
        const reason = currentConversationReason(tab)
        if (reason) throw new StaleContextTargetError(reason)
        const ref = hostTerminalWorkspace(tab, activeWorkspace())
        const conversationId = ref
          ? sideTerminalTarget(ref).scopeKey
          : useAgentStore.getState().activeConversationId
        revealAgentChatAndFocus()
        await sendTab(tab, conversationId)
      },
    },
    {
      id: 'workbench.sendTabToOtherConversation',
      label: '发送到其他会话…',
      contextOnly: true,
      category: 'Tab',
      visible: canMount,
      enabled: (context) => {
        const tab = targetTab(context)
        const ref = hostTerminalWorkspace(tab, activeWorkspace())
        const reason = ref ? sideTerminalTarget(ref).unavailable : localTabReason(tab)
        return { enabled: !reason, reason }
      },
      action: async (context) => {
        const tab = requireTab(context)
        const choice = context?.inputValue
        const ref = hostTerminalWorkspace(tab, activeWorkspace())
        if (ref) {
          const state = useCodexHostSessionStore.getState()
          const id = choice === NEW_CONVERSATION ? null : choice
          if (id === undefined || (id !== null && !codexHostTabSession(state, ref, id)))
            throw new StaleContextTargetError('会话已不存在')
          state.select(ref, id)
          revealAgentChatAndFocus()
          await sendTab(tab, codexHostDraftKey(ref, id))
          return
        }
        const reason = localTabReason(tab)
        if (reason) throw new StaleContextTargetError(reason)
        const id = await selectOtherLocalConversation(choice)
        await sendTab(tab, id)
      },
    },
    {
      id: 'workbench.removeTabFromConversation',
      label: '从会话移除',
      contextOnly: true,
      category: 'Tab',
      contextLabel: (context) => {
        const mounts = mountsOf(context)
        return mounts.length === 1 ? `从会话「${mounts[0].title}」移除` : '从会话移除…'
      },
      visible: (context) => mountsOf(context).length > 0,
      action: (context) => {
        const mounts = mountsOf(context)
        const mount = context?.inputValue
          ? mounts.find((item) => item.conversationId === context.inputValue)
          : mounts.length === 1
            ? mounts[0]
            : undefined
        if (!mount) throw new StaleContextTargetError('标签已不在这个会话里')
        const ref = hostTerminalWorkspace(targetTab(context), activeWorkspace())
        const host = ref
          ? remoteTerminalActions(
              hostTerminalTarget(
                ref,
                mount.conversationId.startsWith('new:') ? null : mount.conversationId,
                () => false,
                mount.conversationId,
              ),
            )
          : null
        for (const id of mount.resourceIds) {
          if (host) host.remove(id)
          else useAgentStore.getState().removeMountedResource(id, mount.conversationId)
        }
        useToastStore.getState().show(`已从会话「${mount.title}」移除`, 'success')
      },
    },
  ]
}

export async function selectOtherLocalConversation(choice?: string): Promise<string> {
  if (isRemote()) throw new StaleContextTargetError(REMOTE_REASON)
  const workspace = captureActiveWorkspaceTarget()
  const before = useAgentStore.getState().conversations
  if (choice === NEW_CONVERSATION) {
    const result = await useCommandStore.getState().executeCommand('agent.newConversation', {
      source: 'context-menu',
      workspaceTarget: workspace,
    })
    if (!result.ok) throw new Error(result.message ?? '新建会话失败')
  } else {
    if (!choice || !projectThreads().some((thread) => thread.id === choice))
      throw new StaleContextTargetError('会话已不存在')
    useAgentStore.getState().switchConversation(choice)
  }
  const id = useAgentStore.getState().activeConversationId
  if (
    !isWorkspaceTargetCurrent(workspace) ||
    currentConversationReason() ||
    (choice === NEW_CONVERSATION ? !!before[id] : id !== choice)
  )
    throw new StaleContextTargetError('项目或会话已切换，标签没有发送')
  revealAgentChatAndFocus()
  return id
}

export function otherConversationChoices(context: CommandContext): MenuChoice[] {
  const ref = hostTerminalWorkspace(targetTab(context), activeWorkspace())
  if (ref) {
    const state = useCodexHostSessionStore.getState()
    const entry = codexHostWorkspaceEntry(state, ref)
    return [
      { value: NEW_CONVERSATION, label: '新建会话并发送' },
      ...(entry?.data?.sessions ?? [])
        .filter(
          (session) =>
            session.id !== entry?.selectedSessionId &&
            !session.archivedAt &&
            !state.views[session.id]?.removed,
        )
        .map((session) => ({ value: session.id, label: session.title || '新会话' })),
    ]
  }
  const activeId = useAgentStore.getState().activeConversationId
  return [
    { value: NEW_CONVERSATION, label: '新建会话并发送' },
    ...projectThreads()
      .filter((thread) => thread.id !== activeId)
      .map((thread) => ({
        value: thread.id,
        label:
          thread.statusKind === 'idle' ? thread.title : `${thread.title} · ${thread.statusLabel}`,
      })),
  ]
}

export const tabConversationContributions: MenuContribution[] = [
  {
    id: 'tab.send-to-conversation',
    targetKinds: ['tab'],
    group: '10-conversation',
    order: 10,
    commandId: 'workbench.sendTabToConversation',
    icon: '@',
  },
  {
    id: 'tab.send-to-other-conversation',
    targetKinds: ['tab'],
    group: '10-conversation',
    order: 20,
    commandId: 'workbench.sendTabToOtherConversation',
    icon: '›',
    choices: otherConversationChoices,
  },
  {
    id: 'tab.remove-from-conversation',
    targetKinds: ['tab'],
    group: '10-conversation',
    order: 30,
    commandId: 'workbench.removeTabFromConversation',
    icon: '−',
    choices: (context) => {
      const mounts = mountsOf(context)
      return mounts.length > 1
        ? mounts.map((mount) => ({ value: mount.conversationId, label: mount.title }))
        : null
    },
  },
]
