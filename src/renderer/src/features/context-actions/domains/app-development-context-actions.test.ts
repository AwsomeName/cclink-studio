import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProductNode } from '@shared/app-development'
import { useAgentStore } from '../../../stores/agent-store'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { useCommandStore } from '../../../stores/command-store'
import { createConversationRuntimeForWorkspace } from '../../agent-conversations/view-model'
import { parseMessageParts, withMessageParts } from '@shared/message-parts'
import { empty, useProduct } from '../../app-development/product-view-state'
import type { AppDevelopmentTarget } from '../app-development-context-surface'
import { resolveContextMenu } from '../resolve-context-menu'
import {
  appDevelopmentCommands as commands,
  appDevelopmentContributions as contributions,
} from './app-development-context-actions'

const ws = { kind: 'local' as const, path: '/test' }
const node: ProductNode = {
  key: 'drawer',
  id: 'drawer',
  kind: 'screen',
  featureId: 'f',
  name: '显示设置抽屉',
  path: 'product/f/screens/drawer.yaml',
  parentKey: 'main',
  parentScreenId: 'main',
  bindable: true,
  roundId: null,
  references: [],
  issues: [],
  description: '',
}
const feature: ProductNode = { ...node, kind: 'feature', key: 'f', id: 'f', path: 'product/f' }
const base: AppDevelopmentTarget = {
  kind: 'app-development',
  workspaceKey: ws.path,
  productId: 'p',
  nodeId: node.id,
  nodeKey: node.key,
  featureId: 'f',
}
const context = (extra: Partial<AppDevelopmentTarget> = {}, inputValue?: string) => ({
  source: 'context-menu' as const,
  target: { ...base, ...extra },
  inputValue,
})
const menu = (detail?: Partial<AppDevelopmentTarget>) =>
  resolveContextMenu({ commands, contributions, context: context(detail) }).items
const run = (id: string, detail?: Partial<AppDevelopmentTarget>, choice?: string) =>
  commands.find((c) => c.id === 'appDevelopment.' + id)!.action(context(detail, choice))
const chat = (path = '/test') =>
  useAgentStore
    .getState()
    .createConversation({ runtime: createConversationRuntimeForWorkspace({ ...ws, path }) })
const current = () =>
  useAgentStore.getState().conversations[useAgentStore.getState().activeConversationId]

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', vi.fn())
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useWorkspaceStore.setState({ activeWorkspaceRef: ws })
  useProduct.setState({
    ...empty,
    checking: false,
    selected: feature,
    snapshot: {
      productId: 'p',
      nodes: [feature, node],
      issues: [],
      status: 'ready',
      complete: true,
    },
    onTreeAction: vi.fn(),
    onSelect: vi.fn(),
    onReveal: vi.fn(),
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  useProduct.setState(empty)
})
it('mounts the clicked nested source without selecting it, including through a read-only reference', async () => {
  const id = chat()
  useAgentStore.getState().setInput('保留当前草稿', id)
  expect(menu().map((i) => i.label)).toEqual([
    '发送到会话',
    '发送到其他会话…',
    '在文件面板定位',
    '在 Finder 中显示',
    '在此下新建节点…',
    '重命名…',
    '移动…',
    '删除…',
  ])
  expect(menu({ reference: 'source' })).toHaveLength(4)
  expect(menu({ reference: 'broken' }).every((i) => !i.enabled)).toBe(true)
  await run('sendCurrent')
  await run('sendCurrent', { reference: 'source' })
  expect(parseMessageParts(current().input).refs).toMatchObject([
    { ref: { type: 'product-node', productNode: { nodeId: 'drawer' } } },
  ])
  await run('locate')
  expect(useProduct.getState().onReveal).toHaveBeenCalledWith(node)
  await run('rename')
  expect(useProduct.getState().treeEdit).toEqual({ action: 'rename', node })
  expect(useProduct.getState().onSelect).not.toHaveBeenCalled()
  expect(useProduct.getState().selected).toBe(feature)
  expect(parseMessageParts(current().input).body).toBe('[引用1: 显示设置抽屉]保留当前草稿')
  expect(current().mountedResources).toEqual([])
})
it('inserts just the control line, preserving attached text and not sending', async () => {
  const id = chat()
  const files = [{ id: 1, text: '日志\n'.repeat(50) }]
  useAgentStore.getState().setInput(withMessageParts({ body: '请看', refs: [], files }), id)
  const detail = {
    item: { type: 'mockup', state: '双屏镜像', variant: 'b' } as const,
    control: '双屏镜像开关',
  }
  expect(menu(detail).map((i) => i.label)).toEqual([
    '发送控件「双屏镜像开关」到会话',
    '发送本页样稿到会话',
    '发送到其他会话…',
  ])
  const messages = current().messages
  await run('sendControl', detail)
  await run('sendControl', detail)
  await run('sendCurrent', detail)
  expect(parseMessageParts(current().input)).toMatchObject({
    body: '[引用1: 显示设置抽屉（双屏镜像态） · 样稿 B]请看\n显示设置抽屉（双屏镜像态）里的「双屏镜像开关」：',
    files,
  })
  expect(parseMessageParts(current().input).refs).toMatchObject([
    { ref: { productNode: { item: detail.item } } },
  ])
  expect(current().messages).toEqual(messages)
})
it('selects only project conversations or creates one using the shared command', async () => {
  const foreign = chat('/other'),
    other = chat(),
    first = chat()
  const entry = { nodeId: 'f', nodeKey: 'f', item: { type: 'case', caseId: 'c' } as const }
  expect(menu(entry)).toHaveLength(2)
  expect(menu(entry)[1].contribution.choices!(context(entry))?.map((c) => c.value)).toEqual([
    'new',
    other,
  ])
  await expect(run('sendOther', entry, foreign)).rejects.toThrow()
  await run('sendOther', entry, other)
  expect(current().id).toBe(other)
  expect(parseMessageParts(current().input).refs[0].ref.productNode?.item).toEqual(entry.item)
  expect(useAgentStore.getState().conversations[first].mountedResources).toEqual([])
  useCommandStore
    .getState()
    .registerCommand({ id: 'agent.newConversation', label: '新建', action: () => chat() })
  try {
    const item = { type: 'issue', caseId: 'c', issueId: 'ISSUE-0001' } as const
    await run('sendOther', { ...entry, item }, 'new')
    expect([foreign, other, first]).not.toContain(current().id)
    expect(parseMessageParts(current().input).refs[0].ref.productNode?.item).toEqual(item)
  } finally {
    useCommandStore.getState().unregisterCommand('agent.newConversation')
  }
})
it('explains unavailable and stale targets and rechecks when invoked', async () => {
  useAgentStore.setState({ activeConversationId: 'missing' })
  expect(menu()[0].disabledReason).toContain('请先打开会话')
  chat('/other')
  expect(menu()[0].disabledReason).toContain('其他项目')
  await expect(run('sendCurrent')).rejects.toThrow('其他项目')
  chat()
  await expect(run('sendCurrent', { productId: 'old' })).rejects.toThrow('失联')
  useWorkspaceStore.setState({
    activeWorkspaceRef: {
      kind: 'remote',
      transport: 'cclink',
      endpointId: 'e',
      workspaceId: 'w',
      path: '/r',
    },
  })
  expect(
    menu()
      .slice(0, 2)
      .every((i) => i.disabledReason?.includes('远程会话')),
  ).toBe(true)
  await expect(run('sendOther', {}, 'new')).rejects.toThrow('远程会话')
  expect(current().mountedResources).toEqual([])
})
