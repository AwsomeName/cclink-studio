import { homeMatches, homeOf } from '../../owner/affair-home'
import { useHomeLocationStore } from '../../owner/home-locations'
import { useOwners } from '../../owner/owner-store'
import { useFixedSpacesStore } from '../../workspace-open/fixed-spaces-store'
import { ownerDeskConversation } from '@shared/owner/profile'
import type { Command } from '../../../stores/command-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { useAgentStore } from '../../../stores/agent-store'
import { useToastStore } from '../../../components/common/Toast'
import { resolveAffairMenuIds } from '../../owner/owner-affair-context-surface'
import { mountAffairReferences } from '../../owner/owner-workbench'
import { useContextActionDiagnosticsStore } from '../context-action-diagnostics'
import { StaleContextTargetError } from '../context-target'
import type { MenuContribution } from '../menu-contribution-registry'

const commandId = 'ownerAffair.sendToConversation'
const remoteReason = '远程会话暂不支持挂载本地交办引用'
const isRemote = () => useWorkspaceStore.getState().activeWorkspaceRef.kind === 'remote'

export const ownerAffairCommands: Command[] = [
  {
    id: commandId,
    label: '发送到当前会话',
    category: '交办',
    contextOnly: true,
    visible: ({ target }) => target?.kind === 'owner-affair',
    contextLabel: ({ target }) =>
      target?.kind === 'owner-affair'
        ? `发送到当前会话（${target.affairIds.length} 件交办）`
        : '发送到当前会话',
    enabled: () => {
      if (isRemote()) return { enabled: false, reason: remoteReason }
      return (
        !!useAgentStore.getState().activeConversationId || {
          enabled: false,
          reason: '请先打开会话',
        }
      )
    },
    action: async (context) => {
      const target = context?.target
      if (target?.kind !== 'owner-affair') return
      if (isRemote()) throw new StaleContextTargetError(remoteReason)
      const conversationId = useAgentStore.getState().activeConversationId
      const ids = await resolveAffairMenuIds(target)
      if (isRemote()) throw new StaleContextTargetError(remoteReason)
      const toast = useToastStore.getState()
      if (useAgentStore.getState().activeConversationId !== conversationId) {
        throw new StaleContextTargetError('当前会话已切换，请重新选择交办')
      }
      const conversation = useAgentStore.getState().conversations[conversationId]
      const workspace =
        conversation?.runtime.workspaceRef ?? useWorkspaceStore.getState().activeWorkspaceRef
      const locations = useHomeLocationStore.getState().map
      const spaces = useFixedSpacesStore.getState().spaces
      const items = useOwners.getState().items
      const desk = conversationId.startsWith('owner-desk-')
      const valid = ids.filter((id) => {
        if (desk && ownerDeskConversation(target.ownersAtOpen[id] ?? '') !== conversationId)
          return false
        if (!desk && conversationId.startsWith('owner-')) return false
        const affair = items.find((item) => item.id === id)
        return (
          !!affair &&
          workspace.kind === 'local' &&
          homeMatches(homeOf(affair), workspace, spaces, locations[id])
        )
      })
      if (valid.length) mountAffairReferences(valid, conversationId)
      const messages = []
      if (valid.length) messages.push(`当前会话已挂载 ${valid.length} 件交办`)
      if (ids.length !== target.affairIds.length) {
        const message = `${target.affairIds.length - ids.length} 件交办已删除、改派、不可见或无法读取，已跳过`
        if (!ids.length) throw new StaleContextTargetError(message)
        useContextActionDiagnosticsStore
          .getState()
          .record({ kind: 'stale-target', targetKind: target.kind, commandId, message })
        messages.push(message)
      }
      if (valid.length < ids.length)
        messages.push(
          `${ids.length - valid.length} 件不属于当前${desk ? ' Bot 或项目' : '会话所属项目'}，已跳过`,
        )
      toast.show(
        messages.join('；'),
        valid.length === target.affairIds.length ? 'success' : 'warning',
      )
    },
  },
]
export const ownerAffairContributions: MenuContribution[] = [
  {
    id: 'owner-affair.send',
    targetKinds: ['owner-affair'],
    commandId,
    group: '40-copy',
    order: 10,
    icon: '↗',
  },
]
