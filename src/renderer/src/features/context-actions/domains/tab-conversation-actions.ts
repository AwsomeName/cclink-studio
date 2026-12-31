import { IconPin, IconSend } from '../../../components/common/Icons'
import { remoteAgentComposerKey, sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import { selectRemoteComposerSession, useCclinkStore } from '../../../stores/cclink-store'
import { isCurrentProjectFile } from '@shared/local-open'
import { sameWorkspaceIdentity, workspaceRefKey } from '@shared/workspace-ref'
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
import { cclinkSideTerminalTarget } from '../../cclink-remote/terminal-target'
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
import { remoteSelectionTarget } from '../../agent-composer/remote-selection'
import { insertCurrentReference, showInserted } from '../../agent-composer/current-reference'
import {
  insertFileReference,
  mountFileResource,
  mountCurrentResource,
} from '../../agent-conversations/mount-file'
import { toMountedResource } from '../../agent-conversations/payload'
import { tabMounts, type TabMount } from '../../agent-conversations/tab-mounts'
import { buildQuickThreadList, tabResourceCandidate } from '../../agent-conversations/view-model'
import { revealAgentChatAndFocus } from '../../agent-conversations/project-conversations'
import { StaleContextTargetError, type CommandContext } from '../context-target'
import type { MenuChoice, MenuContribution } from '../menu-contribution-registry'

const NEW_CONVERSATION = 'new'
export const REMOTE_REASON = '远程会话仅支持终端和选区'

function targetTab(context?: CommandContext): Tab | null {
  const target = context?.target
  if (target?.kind !== 'tab') return null
  const { tabs, tabScope } = useTabStore.getState()
  return tabs.find((tab) => tab.id === target.tabId && inTabScope(tab, tabScope)) ?? null
}

const canMount = (context?: CommandContext): boolean => {
  const tab = targetTab(context)
  return Boolean(
    tab &&
    tab.type !== 'android' &&
    (tabResourceCandidate(tab, useTabStore.getState().tabScope) ||
      (tab.type === 'remote-file' && isRemote())),
  )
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
  if (ref) {
    try {
      return sideTerminalTarget(ref, remoteSelectionTarget(ref).key).unavailable
    } catch (error) {
      return error instanceof Error ? error.message : '请先确认当前远程会话'
    }
  }
  const workspace = activeWorkspace()
  if (
    tab?.type === 'terminal' &&
    workspace.kind === 'remote' &&
    workspace.transport === 'cclink' &&
    tab.terminal?.sessionId &&
    sameWorkspaceIdentity(workspace, tab.terminal.runtime.workspaceRef)
  )
    return
  const reason = localTabReason(tab)
  if (reason) return reason
  const { conversations, activeConversationId } = useAgentStore.getState()
  const conversation = conversations[activeConversationId]
  if (!conversation || conversation.archivedAt) return '请先打开会话'
  if (conversation.runtime.location !== 'local') return REMOTE_REASON
  const source = conversation.runtime.workspaceRef
  return (source ? workspaceRefKey(source) : null) === workspaceRefKey(workspace)
    ? undefined
    : '当前会话属于其他项目'
}

function remoteTabTarget(tab: Tab | null) {
  const ref = activeWorkspace()
  if (
    ref.kind !== 'remote' ||
    tab?.type !== 'terminal' ||
    !tab.terminal?.sessionId ||
    !sameWorkspaceIdentity(tab.terminal.runtime.workspaceRef, ref)
  )
    return
  return ref.transport === 'codexhost'
    ? sideTerminalTarget(ref, remoteSelectionTarget(ref).key)
    : cclinkSideTerminalTarget(ref)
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

async function sendTab(tab: Tab, mount = false, otherConversationId?: string): Promise<void> {
  const candidate = tabResourceCandidate(tab, useTabStore.getState().tabScope)
  if (!candidate || tab.type === 'android') throw new Error('这个标签不能发送到会话')
  const workspace = activeWorkspace()
  const source = tab.terminal?.runtime.workspaceRef ?? tab.workspaceRef
  if (source && !sameWorkspaceIdentity(source, workspace)) throw Error('这个标签属于其他项目')
  if (tab.type === 'terminal' && !tab.terminal?.sessionId) throw Error('请等待终端启动后再添加')
  if (tab.type === 'browser')
    candidate.label = getBrowserDisplayTitle(
      tab.title,
      useBrowserStore.getState().tabs[tab.id]?.title,
    )
  const id = useAgentStore.getState().activeConversationId
  const current = () =>
    useAgentStore.getState().activeConversationId === id &&
    useTabStore
      .getState()
      .tabs.some(
        (t) =>
          t.id === tab.id &&
          t.filePath === tab.filePath &&
          t.type === tab.type &&
          t.terminal?.sessionId === tab.terminal?.sessionId &&
          inTabScope(t, useTabStore.getState().tabScope),
      )
  if (!current()) throw new StaleContextTargetError('标签已切换')
  if (mount) {
    if (tab.type === 'data-source-query' || candidate.lifetime === 'next-message')
      throw Error('此引用仅限本条消息')
    if (workspace.kind === 'remote') {
      const target = remoteTabTarget(tab)
      if (!target || target.unavailable) throw Error(target?.unavailable ?? REMOTE_REASON)
      const actions = remoteTerminalActions(target)
      const item = actions.candidate(tab)
      if (!item || !(await actions.pick(item))) return
      revealAgentChatAndFocus()
      return
    }
    return mountCurrentResource(candidate, current)
  }
  if (otherConversationId && workspace.kind !== 'remote' && otherConversationId !== id)
    throw new StaleContextTargetError('会话已切换，请重新选择')
  const resource = toMountedResource(candidate)
  resource.ref = { ...resource.ref, workspaceKey: workspaceRefKey(workspace) }
  if (resource.kind === 'file' || resource.kind === 'folder')
    return insertFileReference(resource, current)
  if (
    insertCurrentReference(
      resource,
      undefined,
      workspace.kind === 'remote' ? otherConversationId : undefined,
    ) === true
  )
    showInserted()
}

async function resolveAttachment(path: string, workspace: ReturnType<typeof activeWorkspace>) {
  const info = await window.cclinkStudio.fs.resolveLocalFile(path, 'attachment')
  if (info.path.length > 1024) throw Error('路径太长，请缩短文件路径')
  const inside =
    workspace.kind === 'local' &&
    isCurrentProjectFile(info.path, workspace.path, info.workspacePath)
  return { ...info, inside }
}

export async function attachLocalEntry(path: string, dropConversationId: string) {
  const result = await attachLocalFiles([path], dropConversationId)
  if (result.errors.length) throw Error(result.errors.join('、'))
}

export interface AttachFilesResult {
  cancelled: boolean
  errors: string[]
}

/** Checks each pasted or picked file once; `outside` lists those beyond the current project. */
export async function checkLocalAttachments(paths: string[], validate: () => unknown) {
  const workspace = activeWorkspace()
  const errors: string[] = []
  const files = new Map<string, number>()
  const outside: string[] = []
  for (const path of paths) {
    validate()
    try {
      const info = await resolveAttachment(path, workspace)
      if (files.has(info.path)) continue
      if (!info.inside) outside.push(info.path)
      files.set(info.path, info.size)
    } catch (error) {
      errors.push(path.split('/').at(-1) + '：' + (error as Error).message)
    }
  }
  return { files, outside, errors }
}

export async function confirmLocalAttachments(
  message: string,
  detail: string,
  paths: string[],
  imageNames: string[],
  errors: string[],
) {
  const answer = await window.cclinkStudio.dialog.showMessageBox({
    type: 'question',
    title: '附加本机文件',
    message,
    detail: [
      detail,
      ...paths,
      imageNames.length ? '同批图片附件：' + imageNames.join('、') : '',
      ...errors,
    ]
      .filter(Boolean)
      .join('\n'),
    buttons: ['附加', '取消'],
    defaultId: 1,
    cancelId: 1,
  })
  return answer.response === 0
}

/** Attachment gestures are scoped to one draft. Resource menu commands go through localResourceActions. */
export async function attachLocalFiles(
  paths: string[],
  conversationId: string,
  imageNames: string[] = [],
  current = () => true,
): Promise<AttachFilesResult> {
  const workspace = activeWorkspace()
  const id = conversationId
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
  const { files, outside, errors } = await checkLocalAttachments(paths, validate)
  const mounted = (path: string) =>
    validate().mountedResources.some((r) => r.kind === 'file' && r.ref.path === path)
  const confirm = outside.filter((path) => !mounted(path))
  if (
    confirm.length &&
    !(await confirmLocalAttachments(
      '将项目外文件引用附加到本条消息？',
      '仅引用原件，不复制到项目。',
      confirm,
      imageNames,
      errors,
    ))
  )
    return { cancelled: true, errors: [] }
  validate()
  for (const [path, size] of files) {
    const label = path.split('/').at(-1)!
    if (mounted(path)) {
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
    await mountFileResource(
      { ...resource, messageOnly: true, detail: path + ' · ' + size + ' B' },
      id,
      workspace.kind === 'local' ? workspace.path : null,
      () => !!validate(),
    )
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
      label: '发送到会话',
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
        if (
          context?.target?.kind !== 'tab' ||
          context.target.workspaceKey !== workspaceRefKey(activeWorkspace())
        )
          throw new StaleContextTargetError('这个标签属于其他项目')
        await sendTab(tab)
      },
    },
    {
      id: 'workbench.mountTabToConversation',
      label: '挂载到会话',
      category: 'Tab',
      contextOnly: true,
      visible: (ctx) => {
        const tab = targetTab(ctx)
        return (
          !!tab &&
          tab.type !== 'data-source-query' &&
          canMount(ctx) &&
          tabResourceCandidate(tab, useTabStore.getState().tabScope)?.lifetime !== 'next-message'
        )
      },
      enabled: (ctx) => {
        const tab = targetTab(ctx)
        const reason = currentConversationReason(tab) || remoteTabTarget(tab)?.unavailable
        return { enabled: !reason, reason }
      },
      action: async (ctx) => {
        const tab = requireTab(ctx)
        const reason = currentConversationReason(tab)
        if (
          reason ||
          ctx?.target?.kind !== 'tab' ||
          ctx.target.workspaceKey !== workspaceRefKey(activeWorkspace())
        )
          throw new StaleContextTargetError(reason)
        await sendTab(tab, true)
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
        const reason = ref
          ? sideTerminalTarget(ref).unavailable
          : remoteTabTarget(tab)
            ? otherConversationChoices(context).length
              ? undefined
              : '当前项目暂无其他会话'
            : localTabReason(tab)
        return { enabled: !reason, reason }
      },
      action: async (context) => {
        const tab = requireTab(context)
        const workspace = activeWorkspace()
        if (
          context?.target?.kind !== 'tab' ||
          context.target.workspaceKey !== workspaceRefKey(workspace)
        )
          throw new StaleContextTargetError('项目已切换')
        const choice = context.inputValue
        if (
          workspace.kind === 'remote' &&
          workspace.transport === 'cclink' &&
          remoteTabTarget(tab)
        ) {
          if (!choice || !otherConversationChoices(context).some((row) => row.value === choice))
            throw new StaleContextTargetError('会话已不存在')
          const id = choice === NEW_CONVERSATION ? null : choice
          useCclinkStore.getState().selectSession(id)
          await sendTab(tab, false, remoteAgentComposerKey(workspace, id))
          return
        }
        const ref = hostTerminalWorkspace(tab, activeWorkspace())
        if (ref) {
          const state = useCodexHostSessionStore.getState()
          const id = choice === NEW_CONVERSATION ? null : choice
          if (
            !otherConversationChoices(context).some((row) => row.value === choice) ||
            id === undefined ||
            (id !== null && !codexHostTabSession(state, ref, id))
          )
            throw new StaleContextTargetError('会话已不存在')
          const reason = sideTerminalTarget(ref).unavailable
          if (reason) throw new StaleContextTargetError(reason)
          state.select(ref, id)
          revealAgentChatAndFocus()
          await sendTab(tab, false, codexHostDraftKey(ref, id))
          return
        }
        const reason = localTabReason(tab)
        if (reason) throw new StaleContextTargetError(reason)
        const target = captureActiveWorkspaceTarget()
        const id = await selectOtherLocalConversation(choice)
        if (!isWorkspaceTargetCurrent(target)) throw new StaleContextTargetError('项目已切换')
        await sendTab(tab, false, id)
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
        const workspace = activeWorkspace()
        const ref = hostTerminalWorkspace(targetTab(context), workspace)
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
    if (
      !choice ||
      choice === useAgentStore.getState().activeConversationId ||
      !projectThreads().some((thread) => thread.id === choice)
    )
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
  const workspace = activeWorkspace()
  if (
    workspace.kind === 'remote' &&
    workspace.transport === 'cclink' &&
    remoteTabTarget(targetTab(context))
  ) {
    const state = useCclinkStore.getState()
    const id = selectRemoteComposerSession(state, workspace)?.id
    return [
      ...(id ? [{ value: NEW_CONVERSATION, label: '新建会话并放入草稿' }] : []),
      ...state.sessions
        .filter(
          (s) =>
            s.id !== id && s.status !== 'archived' && sessionMatchesRemoteWorkspace(s, workspace),
        )
        .map((s) => ({ value: s.id, label: s.name })),
    ]
  }
  const ref = hostTerminalWorkspace(targetTab(context), workspace)
  if (ref) {
    const state = useCodexHostSessionStore.getState()
    const entry = codexHostWorkspaceEntry(state, ref)
    return [
      ...(entry?.selectedSessionId
        ? [{ value: NEW_CONVERSATION, label: '新建会话并放入草稿' }]
        : []),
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
    { value: NEW_CONVERSATION, label: '新建会话并放入草稿' },
    ...projectThreads()
      .filter((thread) => thread.id !== activeId)
      .map((thread) => ({
        value: thread.id,
        label:
          thread.statusKind === 'idle' ? thread.title : `${thread.title} · ${thread.statusLabel}`,
      })),
  ]
}

export function localResourceActions(
  kind: 'file' | 'local-entry' | 'altium-drawing' | 'data-source',
  category: string,
  prefix: string,
  sendId: string,
  sendCommand: string,
  resolve: (ctx?: CommandContext) => Parameters<typeof insertFileReference>[0],
  mountFirst: (ctx: CommandContext) => boolean = () => false,
  eligible: (ctx: CommandContext) => boolean = () => true,
) {
  const commands: Command[] = []
  const contributions: MenuContribution[] = []
  for (const mode of ['send', 'mount', 'other'] as const) {
    const other = mode === 'other'
    const mount = mode === 'mount'
    const commandId =
      mode === 'send'
        ? sendCommand
        : prefix + (mount ? '.mountToConversation' : '.sendToOtherConversation')
    const reason = () => (other ? localTabReason(null) : currentConversationReason())
    commands.push({
      id: commandId,
      contextOnly: true,
      category,
      label: other ? '发送到其他会话…' : mount ? '挂载到会话' : '发送到会话',
      visible: (ctx) => ctx.target?.kind === kind && eligible(ctx),
      enabled: () => ({ enabled: !reason(), reason: reason() }),
      action: async (ctx) => {
        const why = reason()
        if (why) throw new StaleContextTargetError(why)
        if (!ctx || !eligible(ctx)) throw new StaleContextTargetError('来源已失效')
        const resource = resolve(ctx)
        const workspace = captureActiveWorkspaceTarget()
        if (resource.ref.workspaceKey !== workspaceRefKey(workspace.ref))
          throw new StaleContextTargetError('项目已切换')
        const id = other
          ? await selectOtherLocalConversation(ctx?.inputValue)
          : useAgentStore.getState().activeConversationId
        const originalId = resource.id
        if (ctx.target?.kind === 'local-entry') {
          const info = await resolveAttachment(ctx.target.path, workspace.ref)
          if (!info.inside) throw Error('只能添加当前项目内的文件')
          resource.ref.path = resource.detail = info.path
          resource.id = 'file:' + (info.path.length > 500 ? crypto.randomUUID() : info.path)
          resource.label = info.path.split('/').at(-1)!
        }
        const current = () =>
          isWorkspaceTargetCurrent(workspace) &&
          useAgentStore.getState().activeConversationId === id &&
          resolve(ctx).id === originalId
        if (!current()) throw new StaleContextTargetError('项目、会话或来源已切换')
        if (mount) await mountCurrentResource(resource, current)
        else await insertFileReference(resource, current)
      },
    })
    const row: MenuContribution = {
      id: mode === 'send' ? sendId : prefix + '.' + mode,
      targetKinds: [kind],
      group: '10-conversation',
      order: other ? 30 : mount ? 20 : 10,
      commandId,
      ...(other ? { icon: '›' } : { menuIcon: mount ? IconPin : IconSend }),
      hint: other ? '放入目标输入框' : mount ? '每条消息都带' : '仅本条消息',
      ...(other ? { choices: otherConversationChoices } : {}),
    }
    if (mount) {
      contributions.push({ ...row, id: row.id + '-first', order: 5, when: mountFirst })
      row.when = (ctx) => !mountFirst(ctx)
    }
    contributions.push(row)
  }
  return { commands, contributions }
}

export const tabConversationContributions: MenuContribution[] = [
  {
    id: 'tab.send-to-conversation',
    targetKinds: ['tab'],
    group: '10-conversation',
    order: 10,
    commandId: 'workbench.sendTabToConversation',
    menuIcon: IconSend,
    hint: '仅本条消息',
  },
  {
    id: 'tab.mount',
    targetKinds: ['tab'],
    group: '10-conversation',
    order: 15,
    commandId: 'workbench.mountTabToConversation',
    hint: '每条消息都带',
    menuIcon: IconPin,
    when: (ctx) => targetTab(ctx)?.type !== 'part',
  },
  {
    id: 'tab.mount-folder',
    targetKinds: ['tab'],
    group: '10-conversation',
    order: 5,
    commandId: 'workbench.mountTabToConversation',
    hint: '每条消息都带',
    menuIcon: IconPin,
    when: (ctx) => targetTab(ctx)?.type === 'part',
  },
  {
    id: 'tab.send-to-other-conversation',
    hint: '放入目标输入框',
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
