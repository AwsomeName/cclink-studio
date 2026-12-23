import { isCurrentProjectFile } from '@shared/local-open'
import { workspaceRefKey } from '@shared/workspace-ref'
import type { Command } from '../../../stores/command-store'
import { useCommandStore } from '../../../stores/command-store'
import { useAgentStore } from '../../../stores/agent-store'
import { useBrowserStore } from '../../../stores/browser-store'
import { useTabStore } from '../../../stores/tab-store'
import { useUIStore } from '../../../stores/ui-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { useToastStore } from '../../../components/common/Toast'
import type { Tab } from '../../../types'
import { getBrowserDisplayTitle } from '../../../components/sidebar/browser-sidebar-view-model'
import { mountFileResource } from '../../agent-conversations/mount-file'
import { toMountedResource } from '../../agent-conversations/payload'
import { tabMounts, type TabMount } from '../../agent-conversations/tab-mounts'
import { buildQuickThreadList, tabResourceCandidate } from '../../agent-conversations/view-model'
import { focusAgentComposer } from '../../markdown/markdown-navigation'
import { StaleContextTargetError, type CommandContext } from '../context-target'
import type { MenuChoice, MenuContribution } from '../menu-contribution-registry'

const NEW_CONVERSATION = 'new'
const REMOTE_REASON = '远程会话暂不支持挂载本地标签'

function targetTab(context?: CommandContext): Tab | null {
  const target = context?.target
  if (target?.kind !== 'tab') return null
  const { tabs, tabScope } = useTabStore.getState()
  return tabs.find((tab) => tab.id === target.tabId && tab.tabScope === tabScope) ?? null
}

const canMount = (context?: CommandContext): boolean => {
  const tab = targetTab(context)
  return Boolean(tab && tabResourceCandidate(tab))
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

function currentConversationReason(): string | undefined {
  if (isRemote()) return REMOTE_REASON
  const { conversations, activeConversationId } = useAgentStore.getState()
  const conversation = conversations[activeConversationId]
  if (!conversation || conversation.archivedAt) return '请先打开会话'
  const ref = conversation.runtime.workspaceRef
  return (ref ? workspaceRefKey(ref) : null) === workspaceRefKey(activeWorkspace())
    ? undefined
    : '当前会话属于其他项目'
}

function mountsOf(context?: CommandContext): TabMount[] {
  const tab = targetTab(context)
  return tab ? tabMounts(tab, useAgentStore.getState().conversations, activeWorkspace()) : []
}

async function sendTab(tab: Tab, conversationId: string): Promise<void> {
  const candidate = tabResourceCandidate(tab)
  if (!candidate) throw new Error('这个标签不能发送到会话')
  const resource = toMountedResource(candidate)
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
    if (
      workspace.kind === 'remote' ||
      conversation?.runtime.location !== 'local' ||
      conversation?.handoff?.remote?.active
    )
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
      useUIStore.getState().showAgentChat()
      requestAnimationFrame(focusAgentComposer)
      await mountConversationResource(resource, id)
    }
  }
  return { cancelled: false, errors }
}

function requireTab(context?: CommandContext): Tab {
  const tab = targetTab(context)
  if (!tab) throw new StaleContextTargetError('标签页已不存在')
  if (!tabResourceCandidate(tab)) throw new StaleContextTargetError('这个标签不能发送到会话')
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
      enabled: () => {
        const reason = currentConversationReason()
        return { enabled: !reason, reason }
      },
      action: async (context) => {
        const tab = requireTab(context)
        const reason = currentConversationReason()
        if (reason) throw new StaleContextTargetError(reason)
        const conversationId = useAgentStore.getState().activeConversationId
        useUIStore.getState().showAgentChat()
        requestAnimationFrame(focusAgentComposer)
        await sendTab(tab, conversationId)
      },
    },
    {
      id: 'workbench.sendTabToOtherConversation',
      label: '发送到其他会话…',
      contextOnly: true,
      category: 'Tab',
      visible: canMount,
      enabled: () => ({ enabled: !isRemote(), reason: isRemote() ? REMOTE_REASON : undefined }),
      action: async (context) => {
        const tab = requireTab(context)
        if (isRemote()) throw new StaleContextTargetError(REMOTE_REASON)
        const choice = context?.inputValue
        if (choice === NEW_CONVERSATION) {
          const before = useAgentStore.getState().activeConversationId
          const result = await useCommandStore
            .getState()
            .executeCommand('agent.newConversation', { source: 'context-menu' })
          if (!result.ok) throw new Error(result.message ?? '新建会话失败')
          const created = useAgentStore.getState().activeConversationId
          if (created === before || currentConversationReason())
            throw new StaleContextTargetError('项目或会话已切换，标签没有发送')
          await sendTab(tab, created)
          return
        }
        if (!choice || !projectThreads().some((thread) => thread.id === choice))
          throw new StaleContextTargetError('会话已不存在')
        useAgentStore.getState().switchConversation(choice)
        useUIStore.getState().showAgentChat()
        requestAnimationFrame(focusAgentComposer)
        await sendTab(tab, choice)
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
        for (const id of mount.resourceIds)
          useAgentStore.getState().removeMountedResource(id, mount.conversationId)
        useToastStore.getState().show(`已从会话「${mount.title}」移除`, 'success')
      },
    },
  ]
}

function otherConversationChoices(): MenuChoice[] {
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
