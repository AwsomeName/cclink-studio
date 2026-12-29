import { productNodeRefSchema } from '@shared/app-development'
import { isOwnerConversationId } from '@shared/legacy-owner'
import { useToastStore } from '../../../components/common/Toast'
import { useAgentStore } from '../../../stores/agent-store'
import type { Command } from '../../../stores/command-store'
import { useUIStore } from '../../../stores/ui-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { editPastedTextBody } from '../../agent-conversations/pasted-text'
import { revealAgentChatAndFocus } from '../../agent-conversations/project-conversations'
import { useProduct } from '../../app-development/product-view-state'
import type { TreeEdit } from '../../app-development/ProductTreeActions'
import type { AppDevelopmentTarget } from '../app-development-context-surface'
import { StaleContextTargetError, type CommandContext } from '../context-target'
import type { MenuContribution } from '../menu-contribution-registry'
import {
  currentConversationReason,
  otherConversationChoices,
  REMOTE_REASON,
  selectOtherLocalConversation,
} from './tab-conversation-actions'

const target = (context?: CommandContext) =>
  context?.target?.kind === 'app-development' ? context.target : undefined
function liveNode(t: AppDevelopmentTarget) {
  const { snapshot } = useProduct.getState()
  if (!snapshot || snapshot.productId !== t.productId || snapshot.status === 'error') return
  return snapshot.nodes.find(
    (n) => n.key === t.nodeKey && n.id === t.nodeId && n.featureId === t.featureId,
  )
}

type Operation = 'current' | 'other' | 'locate' | 'edit'
function reason(t: AppDevelopmentTarget | undefined, op: Operation) {
  const workspace = useWorkspaceStore.getState().activeWorkspaceRef
  if (workspace.kind === 'remote') return REMOTE_REASON
  if (workspace.kind !== 'local' || !t || workspace.path !== t.workspaceKey)
    return '请先打开当前本地项目'
  const view = useProduct.getState()
  if (view.checking || view.actionBusy) return '请等待产品目录核对完成'
  if (t.reference === 'broken') return '引用缺失或冲突，请先核对来源'
  const node = liveNode(t)
  if (!node) return '产品对象已失联，请重新选择'
  if (op === 'locate') return
  if (!node.bindable) return '产品对象身份未确认，请先核对目录'
  if (op === 'edit')
    return t.reference || t.item || !view.onTreeAction ? '只读引用，请在来源节点操作' : undefined
  if (op === 'current')
    return (
      currentConversationReason() ||
      (isOwnerConversationId(useAgentStore.getState().activeConversationId)
        ? '请先打开本地项目会话'
        : undefined)
    )
}

function requireTarget(context: CommandContext | undefined, op: Operation) {
  const t = target(context)
  const error = reason(t, op)
  if (error || !t) throw new StaleContextTargetError(error)
  return { t, node: liveNode(t)! }
}
const enabled = (op: Operation) => (ctx: CommandContext) => {
  const why = reason(target(ctx), op)
  return { enabled: !why, reason: why }
}

async function mount(context: CommandContext | undefined, other = false, control = false) {
  if (other) requireTarget(context, 'other')
  const id = other
    ? await selectOtherLocalConversation(context?.inputValue)
    : useAgentStore.getState().activeConversationId
  const { t, node } = requireTarget(context, 'current')
  const store = useAgentStore.getState()
  if (id !== store.activeConversationId) throw new StaleContextTargetError('会话已切换，请重新挂载')
  const { item } = t
  const ref = productNodeRefSchema.safeParse({
    productId: t.productId,
    featureId: node.featureId,
    nodeId: node.id,
    kind: node.kind,
    ...(item ? { item } : {}),
  })
  if (!ref.success) throw new StaleContextTargetError('产品引用无效，请重新选择')
  let label = node.name
  let line = ''
  if (item?.type === 'mockup') {
    const state = item.state || '默认'
    label += '（' + state + '态）'
    if (control && t.control) line = label + '里的「' + t.control + '」：'
    label += ' · 样稿 ' + item.variant.toUpperCase()
  } else if (item?.type === 'issue') {
    label = item.issueId + ' · ' + (t.title || item.caseId)
  } else if (item) label = item.caseId + ' · ' + (t.title || node.name)
  const key = 'product-node:' + JSON.stringify(ref.data)
  store.addMountedResource(
    {
      id: key.length <= 512 ? key : 'product-node:' + crypto.randomUUID(),
      kind: 'product-node',
      lifetime: 'next-message',
      label: label.slice(0, 512),
      detail: 'App 开发 · 跨页保留，本条消息发送后移除',
      ref: { type: 'product-node', productNode: ref.data, workspaceKey: t.workspaceKey },
    },
    id,
  )
  if (line)
    store.setInput(
      editPastedTextBody(
        store.conversations[id].input,
        (body) => body + (body.trim() ? '\n' : '') + line,
      ),
      id,
    )
  useUIStore.getState().setAgentPanelMode('right', 'user')
  revealAgentChatAndFocus({ conversationId: id })
  useToastStore
    .getState()
    .show('已挂到会话「' + (store.conversations[id].title || '新会话') + '」，尚未发送', 'success')
}

const tree = (ctx: CommandContext) => !!target(ctx) && !target(ctx)?.item
const edits: Record<TreeEdit, string> = {
  create: '在此下新建节点…',
  rename: '重命名…',
  move: '移动…',
  delete: '删除…',
}
const commands: Command[] = [
  {
    id: 'appDevelopment.sendControl',
    label: '发送控件到当前会话',
    visible: (ctx) => !!target(ctx)?.control && target(ctx)?.item?.type === 'mockup',
    contextLabel: (ctx) => '发送控件「' + target(ctx)?.control + '」到当前会话',
    enabled: enabled('current'),
    action: (ctx) => mount(ctx, false, true),
  },
  {
    id: 'appDevelopment.sendCurrent',
    label: '发送到当前会话',
    contextLabel: (ctx) =>
      target(ctx)?.item?.type === 'mockup' ? '发送本页样稿到当前会话' : '发送到当前会话',
    enabled: enabled('current'),
    action: (ctx) => mount(ctx),
  },
  {
    id: 'appDevelopment.sendOther',
    label: '发送到其他会话…',
    enabled: enabled('other'),
    action: (ctx) => mount(ctx, true),
  },
  {
    id: 'appDevelopment.locate',
    label: '在文件面板定位',
    visible: tree,
    enabled: enabled('locate'),
    action: (ctx) => {
      const { node } = requireTarget(ctx, 'locate')
      return useProduct.getState().onReveal(node)
    },
  },
  {
    id: 'appDevelopment.finder',
    label: '在 Finder 中显示',
    visible: tree,
    enabled: enabled('locate'),
    action: (ctx) => {
      const { t, node } = requireTarget(ctx, 'locate')
      return window.cclinkStudio.fs.revealPath({
        workspacePath: t.workspaceKey!,
        targetPath: t.workspaceKey + '/' + node.path,
      })
    },
  },
  ...(Object.keys(edits) as TreeEdit[]).map(
    (action): Command => ({
      id: 'appDevelopment.' + action,
      label: edits[action],
      risk: action === 'delete' ? 'destructive' : 'local-write',
      visible: (ctx) => {
        const t = target(ctx)
        return (
          !!t && !t.reference && !t.item && (action !== 'create' || liveNode(t)?.kind !== 'scene')
        )
      },
      enabled: enabled('edit'),
      action: (ctx) => {
        const { node } = requireTarget(ctx, 'edit')
        useProduct.setState({ treeEdit: { node, action } })
      },
    }),
  ),
]
export const appDevelopmentCommands: Command[] = commands.map((c) => ({
  ...c,
  contextOnly: true,
  category: 'App 开发',
}))
export const appDevelopmentContributions: MenuContribution[] = commands.map(({ id }, index) => ({
  id,
  targetKinds: ['app-development'],
  commandId: id,
  group: index < 3 ? '10-conversation' : index < 5 ? '20-locate' : '30-edit',
  order: index * 10,
  ...(id === 'appDevelopment.sendOther' ? { choices: otherConversationChoices } : {}),
}))
