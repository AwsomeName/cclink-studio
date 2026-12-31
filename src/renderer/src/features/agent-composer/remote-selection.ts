import { remoteSendBlocked } from '../agent-conversations/bound-tab-context'
import { remoteAgentComposerKey } from '@shared/cclink-runtime'
import {
  sameWorkspaceIdentity,
  workspaceRefKey,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { selectRemoteComposerSession, useCclinkStore } from '../../stores/cclink-store'
import {
  codexHostWorkspaceEntry,
  codexHostTabSession,
  useCodexHostSessionStore,
} from '../codexhost-workspace/codexhost-session-store'
import { useTabStore } from '../../stores/tab-store'
import { codexHostComposerDraft } from '../codexhost-workspace/codexhost-composer-draft'
import { useCapabilities } from '../custom-capability/capability-projection'
import { isElementShown } from '../markdown/markdown-navigation'
import { composerHandleOf } from './composer-handle'
import { insertIntoDraft } from './insert-composer-reference'
import { remoteReferenceError } from '../agent-conversations/payload'
import type { AgentMountedResource } from '../../types'

export function remoteSelectionTarget(ref: RemoteWorkspaceRef) {
  if (ref.transport === 'codexhost') {
    const state = useCodexHostSessionStore.getState()
    const entry = codexHostWorkspaceEntry(state, ref)
    if (!entry) throw Error('远程会话仍在读取，请稍后再添加')
    const id = entry.selectedSessionId
    if (id && !codexHostTabSession(state, ref, id))
      throw Error('当前远程会话已失效，请先选择其他会话')
    if (remoteSendBlocked(ref, id)) throw Error('正在核对专属会话')
    const tab = useTabStore.getState().getActiveTab()
    const { root, pages } = useCapabilities.getState()
    const page = tab?.capabilityId ? pages[tab.capabilityId] : undefined
    if (
      (tab?.type === 'custom-capability' || tab?.capabilityId) &&
      (!page ||
        !root ||
        !sameWorkspaceIdentity(root, ref) ||
        (tab.workspaceRef && !sameWorkspaceIdentity(tab.workspaceRef, ref)) ||
        page.pending ||
        page.id !== tab.capabilityId ||
        page.conversationId !== (id ?? ''))
    )
      throw Error('当前能力会话尚未确认，请稍后再添加')
    const { draftKey: key } = codexHostComposerDraft(ref, id, page)
    if (!id && state.pendingActions[key]) throw Error('正在创建会话，请稍后再添加选区')
    return {
      key,
      value: state.drafts[key]?.text ?? '',
      mounted: state.terminalMounts[key] ?? [],
      write: (text: string) => state.updateDraft(key, (draft) => ({ ...draft, text })),
    }
  }
  const state = useCclinkStore.getState()
  const id = selectRemoteComposerSession(state, ref)?.id ?? null
  if (remoteSendBlocked(ref, id)) throw Error('正在核对专属会话')
  const key = remoteAgentComposerKey(ref, id)
  return {
    key,
    value: state.remoteAgentDrafts[key] ?? '',
    mounted: state.remoteTerminalMounts[key] ?? [],
    write: (text: string) => state.setRemoteAgentDraft(key, text),
  }
}
export function insertRemoteSelection(
  ref: RemoteWorkspaceRef,
  item: AgentMountedResource,
  expected?: string,
  switching = false,
) {
  const target = remoteSelectionTarget(ref)
  if (expected && expected !== target.key) throw Error('当前会话已切换')
  if (item.ref.workspaceKey !== workspaceRefKey(ref)) throw Error('此选区属于其他工作空间')
  // A pinned workbench conversation can be visible next to the project panel.
  const inputs =
    typeof document === 'undefined'
      ? []
      : Array.from(
          document.querySelectorAll<HTMLElement>(
            ':is(.agent-panel-side, .agent-panel-center) .agent-input',
          ),
        ).filter((node) => !node.closest('[data-workbench-content-tab]') && isElementShown(node))
  const matching = inputs.filter((node) => node.dataset.draftKey === target.key)
  const editor = composerHandleOf(matching[0] ?? null)
  if (
    inputs.length &&
    (!switching || matching.length) &&
    (matching.length !== 1 || !editor || editor.disabled)
  )
    throw Error('当前会话的输入框尚未就绪，请重新选择')
  return insertIntoDraft(
    {
      ...target,
      scope: target.key,
      editor,
      validate: (v) =>
        remoteReferenceError(v, target.mounted, workspaceRefKey(ref)!, ref.transport),
    },
    item,
  )
}
